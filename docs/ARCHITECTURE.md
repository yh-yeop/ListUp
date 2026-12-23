# 설계 문서

## 왜 이런 모양인가

목표는 "git 처럼 제안하고 리뷰하고 병합하되, 대상은 코드가 아니라 파일"입니다.
그래서 git 의 개념 중 **쓸모 있는 것만** 가져오고 나머지는 뺐습니다.

| git 개념 | ListUp | 이유 |
| --- | --- | --- |
| commit | snapshot | 그대로 필요. 다만 "그 시점의 전체 파일 목록"으로 단순화 |
| branch | 없음 | 파일 공유에는 장기 분기가 거의 안 생긴다. 개념 하나를 줄임 |
| pull request | proposal(변경 제안) | 핵심. 열람 권한만 있어도 기여할 수 있는 통로 |
| 3-way merge | 하지 않음 | 대상이 대부분 바이너리. 자동 병합이 의미가 없고 위험함 |
| clone / push | 없음 | 서버가 유일한 원본. 모바일에서 로컬 사본을 관리시키지 않음 |

---

## 데이터 모델

```
users ──┬─< repo_members >─┬── repos ──┬─< repo_files >──────────────────── blobs   (지금 상태)
        │                  │           └─< snapshots ──< snapshot_changes >─┘      (바뀐 것만)
        │                  ├── repo_blobs (어느 저장소에 올렸는지) ────────────┘
        │                  ├── invites
        │                  ├── upload_sessions (나눠 올리기 중)
        │                  └── proposals ──< proposal_changes
        ├─────────────────────< proposal_comments
        ├─< password_resets (운영자가 발급한 재설정 코드, 해시만)
        └─< recovery_codes (본인이 미리 만든 복구 코드, 해시만 — 아이디 없이 찾도록 UNIQUE)
```

### 스냅샷 = 바뀐 것만 기록

`repo_files` 가 **지금 상태**(경로 → blob)를 들고, 커밋마다 `snapshots` 행 하나와 **바뀐 경로만**
`snapshot_changes` 에 씁니다. 한 행은 그 경로의 새 값과 이전 값(추가면 이전 값 없음, 삭제면 새 값
없음)을 함께 가집니다. `repos.head_snapshot_id` 가 마지막 스냅샷이고, `snapshots.file_count`·
`total_size` 가 그 시점의 요약입니다.

- **지금 상태 읽기**(목록·내려받기·업로드·제안·병합)는 `repo_files` 한 번입니다.
- **과거 시점 읽기**는 지금 상태에서 시작해 그 시점 **이후의** 변경을 최근 것부터 이전 값으로
  되돌립니다. 과거 보기는 드물고, 되돌리는 양은 그 뒤의 변경 수만큼입니다(`services/snapshots.ts`).
- **커밋 비용은 파일 수와 무관**합니다. 예전에는 커밋마다 저장소 전체 목록을 복사해 행 수가
  파일 수 × 커밋 수였습니다(음악 539곡에 14만 행).
- 폴더 올리기·동기화는 조각 업로드 뒤 `files/commit` 으로 **스냅샷 하나**를 만듭니다.

마이그레이션 v5 가 예전 표(`snapshot_entries`)를 이웃 스냅샷끼리 비교해 변경분으로 옮기고, 한 번
`VACUUM` 합니다. 실제 음악 DB 사본으로 옮긴 뒤 **모든 스냅샷을 되돌려 만든 목록이 예전과 같은지**
대조했습니다.

**마이그레이션을 돌리기 전에** 서버는 DB 사본(`listup.db.before-v<N>.bak`, 가장 최근 것 하나)을 옆에 남기고, 못 남기면
올리지 않고 멈춥니다. 외래키는 끄고 돌리되(켜 두면 표를 다시 만들 때 자식 행이 지워짐) 커밋 전에 `foreign_key_check` 로
어긋난 참조가 늘지 않았는지 봅니다. 더 새로운 서버가 만든 DB(`user_version` 이 더 큼)는 열지 않습니다(`db/index.ts`).

### 콘텐츠 주소 저장소

업로드된 바이트는 SHA-256 해시로 주소가 정해지고 `<blobDir>/ab/cd/<hash>` 에 놓입니다.

- 같은 파일을 여러 저장소가 가지고 있어도 실제 바이트는 하나입니다.
- 같은 파일을 다시 올리면 해시가 같으므로 **새 스냅샷을 만들지 않습니다**(`unchanged: true`).
- 다운로드 응답의 `ETag` 는 blob 해시입니다. 다만 다운로드 URL 은 해시가 아니라 **경로** 기준이라,
  현재 파일을 받는 요청은 `no-cache`(매번 `If-None-Match` 로 확인)이고, `snapshot` 을 지정한 요청과
  제안 파일만 `immutable` 로 캐시합니다.
- 업로드는 임시 파일에 받아 해시를 구하고 `flush` 한 뒤, **DB 행을 쓰는 `IMMEDIATE` 트랜잭션의 마지막에** 최종 경로로
  `rename` 합니다(`services/blobs.ts` `recordBlob`). GC 도 같은 쓰기 잠금 안에서 기록이 없음을 다시 확인하고 지우므로,
  같은 내용을 동시에 올리거나 다른 프로세스에서 `npm run gc` 를 돌려도 "행은 있는데 파일이 없는" 상태가 생기지 않습니다.
  거절된 업로드는 임시 파일만 버리고, 기동 시 오래된 임시 파일을 정리합니다.
- blob 은 전역으로 공유되지만 **어느 저장소에 올렸는지**는 `repo_blobs` 에 남깁니다. 제안에는 그
  저장소에 올렸거나 그 저장소 이력에 있는 blob 만 담을 수 있어, 해시만 알고 있는 사람이 남의
  파일을 제안 경유로 읽을 수 없습니다.

빈 디렉터리는 저장하지 않습니다. 폴더 목록은 조회 시점에 경로 접두사로 만들어 냅니다.

### 전송

- **나눠 올리기** — 8MB 조각을 `tmp/session_<id>` 에 이어 붙이고(보낸 위치가 받은 길이와 다르면 409 로
  받은 길이를 알려 줌), 완료 때 해시를 구해 콘텐츠 주소로 옮깁니다. 세션은 DB 에 있어 서버를 다시 켜도
  이어집니다. 조각을 다시 보낼 때는 받은 길이로 파일을 자른 뒤 붙여, 끊긴 조각의 반쪽이 섞이지 않습니다.
  해시는 조각마다 이어 계산합니다(`BlobStore` 의 메모리 Map). 조각은 해시 복사본에 먹였다가 끝까지 받았을
  때만 바꿔 끼우므로, 끊긴 조각을 같은 위치에서 다시 보내도 이어 계산이 살아 있습니다. 서버를 다시 켜 이어
  계산이 없으면 완료 때 파일 전체를 다시 읽습니다. 완료 결과는 10분 동안 기억해, 응답을 못 받은 앱이 다시
  complete 를 불러도 같은 blob 을 받습니다(같은 사용자·아직 멤버일 때만).
- **앱** — 조각을 `XMLHttpRequest` 로 보내 조각 안 진행률까지 합산하고, 연결이 끊기면 5분 동안
  (1·2·4·8·15·15…초 간격) 서버에 받은 길이를 물어 이어 보냅니다(`lib/transfer.ts`). complete 의 응답을 못
  받았거나 `409`(조각을 받는 중)면 그 창 안에서 다시 부르고, 덜 받았다는 `409` 면 조각으로 돌아갑니다.
  5분을 넘기면 그만두되 서버의 세션은 **지우지 않고** 기기에 기억해 둡니다(`lib/upload-sessions.ts`,
  `listup.uploadSessions`, 20시간·200개). 키는 서버 주소·저장소·경로(`relativePath` 없으면 이름, NFC)·크기·
  고친 시각이고, 고친 시각을 모르면 기억하지 않습니다 — 서버는 offset 만 보므로 같은 크기로 고친 파일을 옛
  세션에 이어 붙이면 조용히 틀린 파일이 되기 때문입니다. 같은 파일을 다시 올리면 기억한 세션을 `GET` 으로
  확인해(이름·크기가 같아야) 받은 데서 이어 가고, 그 세션의 첫 요청이 `409`(받은 위치) 아닌 오류면 치우고 새
  세션으로 한 번 더 보냅니다. 세션을 서버에서 치우는(`DELETE`) 것은 사용자가 멈췄거나 다시 해도 안 되는
  실패(4xx·파일을 못 읽음)일 때뿐이고, 끊김·5xx 에는 남깁니다. 여러 파일이면 끊긴 파일 뒤의 나머지는
  「연결이 끊겨 보내지 못했습니다」로 남기고 멈춥니다. PC 앱 파일은 `folders.scan` 이 주는 `mtimeMs` 로
  가르므로, 그것을 주지 않는 1.9 PC 앱에서는 이어 가지 않고 처음부터 보냅니다.
- **커밋도 다시 보냅니다** — 다 올린 뒤의 커밋이 연결 때문에 실패하면 같은 5분 창에서 다시 보냅니다(`lib/pure/commit-upload.ts`).
  같은 내용을 다시 커밋해도 서버는 바꾸지 않습니다. 끝내 못 하면 올린 파일의 해시를 기기에 기억해(`listup.uploadedBlobs`,
  세션과 같은 키·20시간, 5,000개) 같은 파일을 다시 올릴 때 바이트를 보내지 않고 커밋부터 하고, 서버가 그 내용을 이미
  치웠으면(`400`) 그때 다시 올립니다.
- **올리는 사이 바뀐 파일** — 커밋에 `expect`(덮어쓸지 물을 때 본 해시, 없던 파일이면 `null`)를 붙여, 그 사이 다른 사람이
  바꾼 파일을 말없이 덮지 않습니다. `409 details.stale` 이면 덮어쓸지 그 파일만 뺄지 묻고, 내용은 이미 올라가 있어 커밋만
  다시 합니다. 휴지통·버전 되돌리기도 같은 `expect` 를 붙입니다(API_LEVEL 7 미만 서버는 보지 않습니다).
- **올리기 전 검사** — 파일·폴더 이름 겹침(파일 `a` 와 `a/b.txt`), 저장소 파일 수(5,000개)·용량(`maxRepoBytes`)은
  커밋에서야 막히면 다 올린 바이트가 헛것이 되므로, 앱이 바이트를 보내기 전에 서버와 같은 규칙으로 봅니다
  (`lib/pure/upload-check.ts`). 파일 화면은 저장소 전체 목록(`recursive=1`)을, 내 폴더와 비교는 이미 받은 그
  폴더 아래 목록과 저장소 요약을 씁니다. 걸리면 아무것도 올리지 않고 알립니다. 전체 목록이 없는 서버(1.2 까지)면
  겹침만, `maxRepoBytes` 를 주지 않는 서버(API_LEVEL 6 미만)면 용량만 건너뜁니다 — 최종 판정은 늘 서버가 합니다.
- **내려받기** — 앱은 짧게 사는 다운로드 링크를 받아 브라우저(웹)·다운로드 작업(네이티브)에 넘깁니다.
  파일 전체를 메모리에 올리지 않고, 이어받기(`Range`)도 됩니다. 폴더는 같은 링크로 zip 을 흘려보냅니다
  (`yazl`, 압축 없이 담기, 미리 계산한 `Content-Length`, ZIP64).
- **응답 압축** — 서버가 API 의 JSON 과 웹 번들 정적 파일(js·html·css·ttf)을 gzip 으로 보냅니다
  (`server/src/lib/compress.ts`, `node:zlib` 만 — Tailscale Funnel·LAN 직접 접속·PC 앱 서버는 대신 압축해 주는
  것이 없습니다). `Accept-Encoding: gzip` 이 있는 200 응답이고 1KB 이상일 때만 하며, 파일 내려받기(raw·링크·zip)와
  `Range`·HEAD·304 는 건드리지 않습니다 — 내려받기는 `Content-Length`·ETag·이어받기를 원본 바이트로 약속합니다.
  CORS 사전 요청은 10분 기억시킵니다(`Access-Control-Max-Age: 600`).

---

## 권한

`viewer < editor < owner` 3단계이고, 판정은 `shared/index.ts` 의 `hasRole` 한 곳에서 합니다.
서버 라우트는 전부 `requireAccess(db, repoId, userId, 최소권한)` 을 거칩니다.

두 가지 규칙이 보안상 중요합니다.

1. **멤버가 아니면 404.** 403 을 주면 저장소 ID 를 넣어 보며 "존재하는 저장소"를 알아낼 수
   있습니다. 그래서 권한이 아예 없을 때는 존재 자체를 숨깁니다.
2. **열람 권한도 제안은 올릴 수 있다.** 이게 이 서비스의 기여 통로입니다. 대신 제안은
   `proposal_changes` 에만 쌓이고 `snapshots` 에는 손대지 않습니다.

멤버 아이디(필드 이름 `email`)는 소유자에게만 보여 줍니다.

---

## 변경 제안과 병합

### 제안을 만들 때

1. 클라이언트가 파일을 `POST /repos/:id/blobs` 로 먼저 올립니다 → `blobs` 행만 생기고
   저장소 내용은 그대로입니다.
2. `POST /repos/:id/proposals` 에 `{path, blobHash}` 목록을 보냅니다.
   `blobHash: null` 은 삭제 제안입니다.
3. 서버가 **현재 head 를 기준으로 op 를 스스로 판정합니다.** 클라이언트가 보낸 op 는 믿지 않습니다.
   - 그 경로에 파일이 있으면 `update`, 없으면 `add`
   - 내용이 기존과 같으면 거부 (`내용이 그대로입니다`)
   - 없는 파일 삭제 제안도 거부
4. 이때의 head 를 `base_snapshot_id` 로 기록합니다. 나중에 충돌 판정의 기준이 됩니다.

### 충돌 판정

```
제안한 각 경로에 대해:
    base 의 해시 == head 의 해시  →  안전 (그 사이 아무도 안 건드림)
    head 의 해시 == 제안 해시     →  안전 (이미 같은 내용이 반영됨)
    그 외                         →  충돌
```

바꾸지 않은 파일이 head 에서 바뀐 것은 충돌이 아닙니다. **제안이 건드리는 경로만** 봅니다.

충돌이 있으면 `409` 와 함께 어떤 경로가 문제인지 돌려주고, 앱은 그 목록을 화면에 띄웁니다.
자동으로 합치지 않는 것은 의도한 것입니다 — 사진이나 문서 파일을 줄 단위로 합칠 수는 없고,
조용히 한쪽을 버리는 것보다 사람이 보고 정하는 편이 안전합니다.

### 병합

병합은 하나의 트랜잭션 안에서 head 를 **다시 읽고** 충돌을 다시 확인한 뒤 진행합니다.
두 명이 동시에 같은 제안을 병합하려 해도 한쪽만 성공합니다.

병합 결과는 새 스냅샷이므로, 병합 뒤에도 이전 상태를 그대로 볼 수 있습니다.

---

## 초대 코드

- 10자, `23456789ABCDEFGHJKMNPQRSTUVWXYZ` 알파벳 — `0/O`, `1/I/L` 처럼 헷갈리는 글자를 뺐습니다.
  전화로 불러 주거나 손으로 옮겨 적을 수 있어야 하기 때문입니다.
- 난수는 `crypto.randomBytes` 로 만들고, 모듈로 편향을 없애려 알파벳 크기의 배수를 넘는 바이트는 버립니다.
- 입력은 `parseInviteCode` 로 정규화합니다. 소문자·하이픈·공백을 넣어도 됩니다.
- 제한: 권한(viewer/editor), 만료 시각, 최대 사용 횟수, 회수.
  **소유자 권한은 초대로 줄 수 없습니다.**

### 동시성

마지막 한 자리를 여러 명이 동시에 쓰려는 경우를 막기 위해, 사용 횟수 증가를 조건부 UPDATE
한 문장으로 처리합니다.

```sql
UPDATE invites SET use_count = use_count + 1
 WHERE id = ? AND revoked_at IS NULL
   AND (expires_at IS NULL OR expires_at > ?)
   AND (max_uses IS NULL OR use_count < max_uses)
```

`changes === 0` 이면 이미 소진된 것이므로 참여를 거부합니다.

### 이미 멤버인 경우

**참여 가능 여부보다 멤버 여부를 먼저 봅니다.** 링크를 두 번 누른 사람이 다른 사람 자리를
빼앗으면 안 되기 때문입니다. 이미 멤버면 사용 횟수를 건드리지 않고 저장소 정보만 돌려줍니다.
(이 순서를 반대로 짰다가 테스트에서 잡힌 부분입니다.)

---

## 보안에서 신경 쓴 것

| 위협 | 대응 |
| --- | --- |
| 경로 탈출 (`../../etc/passwd`) | `normalizePath` 가 `.`/`..`/제어문자를 거부. 게다가 저장은 해시 경로라 사용자 경로가 파일 시스템에 닿지 않음 |
| 업로드 파일로 XSS | Content-Type 을 업로더 말이 아니라 **확장자 화이트리스트**로 결정. `nosniff` 헤더. SVG·HTML 은 inline 금지 |
| 비밀번호 | scrypt(N=16384, 비동기) + 랜덤 솔트, 파라미터를 해시 문자열에 함께 저장 |
| 토큰 위조 | HMAC-SHA256 서명, `timingSafeEqual` 비교 |
| 약하거나 깨진 서명 키 | `LISTUP_AUTH_SECRET` 은 32자 이상(빈 값 거부, `config.ts`). `npm run serve`·PC 앱은 데이터 폴더의 `auth-secret.txt` 를 `server/src/lib/secret.ts` `ensureAuthSecret` 하나로 — 없으면 randomBytes(32) hex 를 원자적으로(0600) 만들고, 있는데 64자 16진수가 아니면 새로 만들지 않고 멈춘다(새 키는 전원 로그아웃) |
| 비밀번호 대입 | 로그인 실패를 아이디·IP 기준으로 세어 한도를 넘으면 일정 시간 차단 (`lib/rate-limit.ts`) |
| 유출된 토큰 | 사용자마다 토큰 세대(`users.token_epoch`)를 두고 토큰에 실어, 비밀번호를 바꾸거나 "다른 기기 모두 로그아웃"을 하면 세대를 올려 이전 토큰을 한 번에 끊는다 |
| 비밀번호를 잊은 사람이 운영자 없이 못 들어옴 | 본인이 미리 만든 복구 코드(16자, ≈79비트, 한 번씩)로 `/auth/reset`. 해시만 저장, 만들 때 현재 비밀번호 재확인, 틀린 시도는 로그인 제한과 같이 셈, 성공하면 토큰 세대 올림. 남의 아이디 + 내 코드는 거절하고 코드도 쓰지 않는다 |
| 로그아웃 뒤에도 살아 있는 토큰 | 토큰을 저장하지 않으므로 앱이 지우기만 하면 복사본이 만료(기본 30일)까지 통했다. `/auth/logout` 이 그 토큰의 SHA-256 을 만료 시각까지 `revoked_tokens` 에 적고 인증 훅이 거른다. 만료가 지나면 GC 가 지운다 |
| 몰래 들어온 멤버 | 멤버 참여·내보내기·역할 변경·소유권 이전, 초대 발급·회수를 `repo_events` 에 같은 트랜잭션으로 남기고 소유자에게 보인다(`services/events.ts`) |
| 계정 존재 여부 노출 | 로그인 실패 메시지를 하나로 통일하고, 없는 계정도 더미 해시를 검증해 응답 시간을 맞춤 |
| 저장소 존재 여부 노출 | 비멤버에게 404 |
| 파일명에 개행/따옴표 | `Content-Disposition` 에 ASCII 대체명 + RFC 5987 `filename*` 동시 사용 |
| 대용량 업로드 | 스트리밍 중 바이트를 세다 한도를 넘으면 즉시 끊고 임시 파일 삭제. multipart 가 조용히 잘라낸 스트림(`truncated`)도 413 |
| 디스크 고갈 | 저장소 총량(`LISTUP_MAX_REPO_MB`)과 사용자별 하루 제안용 업로드(`LISTUP_MAX_STAGING_MB_PER_DAY`) 한도 · 받고도 200MB 가 안 남으면 올리기를 거절(`BlobStore.assertRoom`) — 끝까지 채우면 DB 도 못 써 지우기까지 멈춘다 |
| 남의 저장소 blob 참조 | 제안에는 그 저장소에 올렸거나 이력에 있는 blob 만 (`repo_blobs`) |
| 추방된 사람의 초대 | 발급자가 editor 이상 멤버가 아니면 초대 무효, 추방·강등 시 회수 |
| 다운로드 링크 유출 | 사용자·저장소·경로 하나에 묶인 HMAC 서명(`dl:` 접두사로 로그인 토큰과 섞이지 않음), 10분 만료, 받을 때 멤버십·토큰 세대를 다시 확인. 요청 로그에서는 `?t=` 를 가린다(`start.ts` `maskUrl`, 초대 코드도) |
| 오류 번호 흉내·겹침 | 요청 id(로그의 `reqId` = 500 의 `requestId`)는 서버가 무작위 10자 16진수로 매기고(`app.ts` `newRequestId`) 요청 헤더로 온 id 는 쓰지 않는다 — 재시작해도 server.log 에서 번호가 겹치지 않는다 |
| 비밀번호 재설정 남용 | 코드는 서버 운영자만 발급(CLI), 해시만 저장, 30분·한 번, 새 코드가 이전 코드를 끝냄, 실패는 로그인 제한과 같이 셈 |
| 올리다 만 파일로 디스크 채우기 | 세션 크기를 먼저 한도로 보고, 오래 멈춘 세션은 GC 가 지움. 한 사람에 열린 세션 200개까지. 편집 권한 없는 사람은 하루 한도 — 끝내지 않은 세션에 쌓인 것도 셈(`services/staging.ts`) |

---

## 앱 구조

```
app/
├─ app/                       expo-router 라우트
│  ├─ _layout.tsx             AuthProvider + Stack, 서버를 바꾸면 스택을 비우고 index 로
│  ├─ index.tsx               저장된 토큰 확인 후 분기
│  ├─ servers / server        서버 목록 · 서버 추가/수정 폼
│  ├─ host                    PC 앱: 이 PC 에서 연 서버 관리
│  ├─ login / signup / reset-password / join / settings / repos
│  ├─ forgot-id               아이디를 잊었을 때 — 복구 코드·같은 저장소 멤버·운영자 세 길
│  ├─ help / troubleshoot     사용법(낱말 풀이·처음 순서·문제별 길) · 연결 문제 해결(이유별 확인 목록) — 로그인과 무관하게 열림
│  ├─ telemetry               실행 기록 — 켜기/끄기·내보내기·삭제·디버그(테스트 에러·강제 종료 흉내). 로그인 전후 모두
│  ├─ my-proposals            내 제안 — 저장소를 가로질러, 반영·닫힘·남의 의견을 새 소식으로
│  ├─ repo/[repoId]/          index(파일) · proposals · new-proposal · members · invites · history · activity(소유자) · preview(그림·글 미리 보기 — 제안에 담긴 파일도)
│  └─ proposal/[proposalId]   제안 상세 · 리뷰 · 병합
└─ src/
   ├─ api/client.ts           타입이 붙은 API 래퍼, 401 시 자동 로그아웃
   ├─ state/auth.tsx          세션 복구·로그인·서버 전환
   ├─ state/servers.ts        서버 목록 저장(AsyncStorage)과 예전 키 이전
   ├─ lib/server-list.ts      서버 목록을 스택 맨 아래로 열기
   ├─ lib/files.ts            플랫폼별 파일·폴더 선택, 링크로 내려받기
   ├─ lib/save-folder.ts      안드로이드에서 받은 파일을 둘 폴더(한 번 고르고 기억)
   ├─ lib/transfer.ts         나눠 올리기(진행률·이어 보내기·끊기면 5분 다시 시도)와 여러 파일 커밋
   ├─ lib/upload-sessions.ts  끊긴 올리기 세션을 기기에 기억(AsyncStorage listup.uploadSessions) — 다시 올리면 이어 감
   ├─ lib/transfer-store.ts   진행 중인 전송(진행률·멈추기)을 화면 밖에 — runTransfer, 저장소당 올리기 하나, 서버 전환·로그아웃·401 때 그만둠, 값 하나만 구독하는 훅
   ├─ lib/invite-link.ts      초대 링크 만들기, 로그인 뒤까지 들고 가는 초대 코드
   ├─ lib/dialogs.ts          웹/네이티브 확인 대화상자
   ├─ lib/desktop.ts          PC 앱이 창에 넣어 준 window.listupDesktop 읽기
   ├─ lib/local-folder.ts     내 폴더 고르기·훑기·그 폴더에 받기 (PC 앱 / 안드로이드 SAF / 브라우저)
   ├─ lib/folder-compare.ts   저장소 폴더(recursive 목록)와 내 폴더를 이름으로 견주기
   ├─ lib/credentials.ts      서버마다 로그인 정보 저장 — expo-secure-store / PC 앱 safeStorage, 서버가 주는 웹엔 두지 않음
   ├─ lib/updates.ts          설치형 클라이언트 업데이트 확인(GitHub 최신 릴리즈와 견주기), 소스 코드 링크(SOURCE_URL)
   ├─ lib/apk-update.ts       안드로이드 앱 안 업데이트 — 새 APK 를 받아 시스템 설치 화면 띄우기
   ├─ lib/restore.ts          되돌리기 — 이력의 내용(blobHash)으로 편집자는 커밋, 열람자는 제안
   ├─ lib/search.ts           저장소 안 파일 이름 검색(낱말 모두 포함, 대소문자·NFC 무시, 파일 이름 일치 먼저), 저장소 찾기 다시 내보내기
   ├─ lib/bottom-cover.ts     진행 중인 전송 카드가 가리는 높이 — TransferHost 가 적고 Screen 이 그만큼 아래를 비움
   ├─ lib/toast.ts            화면 밖에 두는 토스트 상태(notify 가 넣고 ToastHost 가 그림)
   ├─ lib/file-sort.ts        파일 목록 정렬 기준을 기기에 기억(AsyncStorage listup.fileSort) — 순수 정렬은 pure/file-sort
   ├─ lib/invite-prefs.ts     초대 만들기에서 마지막으로 만든 권한 · 기간 · 횟수를 기기에 기억(AsyncStorage listup.invitePrefs, 서버 · 저장소 공통) — 읽기 전에는 만들기를 잠금
   ├─ lib/shortcuts.ts        웹·PC 앱 키보드 단축키 훅 — 보이는 화면만 keydown 을 받고, 처리한 키만 기본 동작을 막음
   ├─ lib/file-drop.ts        웹·PC 앱 끌어다 놓기·붙여넣기 훅 — 보이는 화면만 파일 끌기를 받아 UploadSource 로 모음(폴더는 재귀로). 네이티브에서는 아무 일도 안 함
   ├─ lib/account-notice.ts   로그인·가입·재설정 결과를 다음 화면에 넘기는 안내 한 건(찾은 아이디, 끊긴 이유, 복구 코드 권유)
   ├─ lib/connection-error.ts 서버에 닿지 못한 오류 문장 — ErrorNotice 가 알아보고 「연결 문제 해결」 버튼을 붙임
   ├─ lib/useAsync.ts         화면 데이터 불러오기 훅 — 늦게 온 이전 요청 결과는 버림, 당겨서 새로고침(연결 문제로 실패하면 목록을 지키고 토스트)
   ├─ lib/telemetry.ts        실행 기록(동의한 기기만, 로컬 파일만) — 1초 fps·메모리 샘플, 30초 임시 기록, 종료 때 CSV 한 행, 에러 세기. 저장소는 PC 앱 IPC / 안드로이드 문서 폴더 / 브라우저 localStorage
   ├─ lib/useMorePages.ts     '더 보기' 로 이어 받는 목록(이력·버전·제안·활동) — 첫 페이지를 새로 받아도 펼쳐 둔 만큼을 지킴(판정은 pure/more-pages)
   ├─ lib/useResumeRefresh.ts 앱·탭이 다시 앞으로 오면 보이는 화면의 목록을 조용히 새로 받기(30초에 한 번까지, 판정은 pure/resume-refresh)
   ├─ lib/inbox-seen.ts       내 파일함을 이 기기가 마지막으로 본 시각 · 이 기기가 올린 파일을 기억(AsyncStorage listup.inboxSeen, 서버 · 사용자 · 저장소별) — 판정은 pure/inbox-seen
   ├─ lib/landing.ts          들어가자마자 열 곳(기기 연결·공유 뒤 내 파일함) — 스택을 비우고 첫 화면으로 갈 때 잠깐 들고 간다
   ├─ lib/share-inbox.ts      안드로이드 「공유」로 받은 파일을 캐시에 복사해 올리기 원본으로, 내 파일함 화면이 꺼내 가게 잠깐 둠 (app/share.tsx · plugins/with-share-target.js)
   ├─ lib/lan-discovery.ts    같은 와이파이의 서버 찾기 — 이 기기의 공유기 안 주소(폰 expo-network · PC 앱 host lanUrls)가 속한 /24 를 서버 기본 포트로 health 확인. 웹은 하지 않음 ← servers
   ├─ lib/pure/               플랫폼 import 가 없는 순수 로직. 원래 파일이 다시 내보내고, app/test 가 node 로 검사
   │  ├─ versions.ts          버전 비교(compareVersions) ← updates
   │  ├─ transfer-plan.ts     이미 올라간 파일 건너뛰기 판정 ← transfer
   │  ├─ upload-sessions.ts   끊긴 세션 기억 키(서버·저장소·경로·크기·고친 시각, 시각 모르면 없음)·20시간/200개 정리, 커밋 못 한 파일의 해시 기억 ← upload-sessions
   │  ├─ transfer-report.ts   전송 단계 이름·멈출 수 있는지, 올린 결과·커밋 실패 토스트 문구 ← TransferProgress·repo/[repoId]/index·compare
   │  ├─ preview.ts           미리 볼 수 있는 파일인지(형식·크기), 앞뒤 파일, 글자 방식(UTF-8·EUC-KR) 읽기 ← repo/[repoId]/preview·index·SearchResults
   │  ├─ upload-check.ts      올리기 전 검사 — 파일·폴더 이름 겹침, 파일 수·용량 한도(서버 services/snapshots.ts · services/limits.ts 와 같은 규칙) ← repo/[repoId]/index·compare
   │  ├─ fit-message.ts       커밋 설명·제안 제목을 서버 한도(200·120자)에 — 가운데를 줄여 파일 이름을 남김, 제안 설명에 온전한 경로 ← api/client·restore
   │  ├─ proposal-parts.ts    제안 하나에 담는 수(200개)를 넘으면 「(1/3)」로 나누기, 도중에 막히면 만든 것·남은 수 ← restore·repo/[repoId]/compare·new-proposal
   │  ├─ chunk-reader.ts      올릴 파일의 조각 읽기 — 그 사이 바뀌거나 옮겨진 파일을 연결 끊김과 가름(FileUnreadable) ← transfer
   │  ├─ upload-queue.ts      여러 파일의 차례 — 2MB 까지는 셋을 함께, 큰 파일은 혼자. 멈춤·끊김·권한 없음 때 나머지 처리, 줄지 않는 진행률 ← transfer
   │  ├─ commit-upload.ts     다 올린 파일의 커밋 — 끊기면 다시, 그 사이 남이 바꾼 파일(409 stale)은 덮어쓸지 뺄지, 응답을 잃은 자기 커밋을 남의 변경과 가름 ← transfer
   │  ├─ download-report.ts   여러 파일 차례로 받기(취소하면 그만, 실패는 세고 계속)와 결과 문구 — 웹은 「시작했습니다」까지만 ← files·repo/[repoId]/index
   │  ├─ file-size.ts         기기 파일의 크기 정하기 — 모르거나 0 이라고 하면 재고 한 바이트 읽어 봄, 그래도 모르면 올리지 않음 ← files·local-folder·share-inbox
   │  ├─ per-server.ts        서버에서 받은 값을 물어본 주소와 함께 기억 — 늦게 온 옛 서버의 답이 새 서버의 한도가 되지 않게 ← api/client
   │  ├─ save-tree.ts         받은 파일을 둘 폴더의 이름 장부 — 받기 한 번에 폴더마다 목록 한 번, 겹치면 「이름 (1)」 ← save-folder·local-folder
   │  ├─ compare-core.ts      폴더 대조(올릴 때 서버가 쓰는 이름 모양으로 — NFC·앞뒤 공백) ← folder-compare
   │  ├─ server-store.ts      서버 목록 읽기·정리, 예전 저장 키 이전 규칙(storeFromLegacy), 탭 여럿일 때 저장된 목록에 변경만 얹기(applyToStored) ← state/servers
   │  ├─ repo-search.ts       저장소 찾기(이름 일치 먼저, 5개부터 칸을 보임) ← search
   │  ├─ file-search.ts       저장소 파일 찾기(이름 일치 먼저, 그 안은 경로순 — ko Collator 하나를 재사용, 접은 경로는 목록마다 한 번) ← search
   │  ├─ telemetry.ts         실행 기록 — 기기 분류·OS 이름·실행 통계(로딩 5초·백그라운드 제외)·CSV 줄·남은 임시 기록 판정(crashed) ← telemetry
   │  ├─ events.ts            활동 기록 한 줄을 문장으로(모르는 종류는 "알 수 없는 활동") ← repo/[repoId]/activity
   │  ├─ bulk-move.ts         여러 파일 옮기기를 커밋 하나로(새 경로=같은 blobHash + 옛 경로 삭제), 옮길 폴더 이름 겹침이면 안 옮김, 방금 한 커밋 되돌리기(blobHash↔expect) ← repo/[repoId]/index
   │  ├─ file-sort.ts         이름(ko Collator)·크기·최근 정렬, 같은 값은 이름순, 폴더는 크기·이름만 ← file-sort
   │  ├─ invite-prefs.ts      초대 선택지(권한 · 기간 · 횟수)와 기억한 값 읽기 — 지금 선택지에 없는 값 · 빠진 키는 그 항목만 기본값(열람 · 7일 · 무제한) ← invite-prefs
   │  ├─ shortcuts.ts         키 → 동작(글 쓰는 칸에서는 Esc 만, Ctrl·⌘ 은 건드리지 않음), 도움말의 단축키 목록 ← shortcuts
   │  ├─ drop-plan.ts         놓인 것 가르기(낱개 파일 / 폴더 하나 / 빈 것 / 섞임), 파일 끌기 판별, 붙여넣은 그림 이름 ← file-drop
   │  ├─ refresh-failure.ts   새로고침이 실패했을 때 받아 둔 목록을 지킬지(연결 문제·5xx 는 지킴, 403·404 는 오류로) ← useAsync
   │  ├─ troubleshoot.ts      닿지 않은 이유·주소 모양(이 기기·공유기 안·빠른 터널·https 의 http)별 확인 목록 ← troubleshoot
   │  ├─ palette.ts           라이트/다크 색 — 시험이 글자 4.5:1 · 입력칸 테두리 3:1 을 잼 ← theme
   │  ├─ resume-refresh.ts    다시 앞으로 왔을 때 새로 받을지(30초) ← useResumeRefresh
   │  ├─ repropose.ts         충돌한 제안을 지금 저장소 기준으로 다시 낼 내용 — 이미 된 것은 빼고, 덮어쓰거나 지울 남의 새 내용을 셈 ← proposal/[proposalId]
   │  ├─ storage-use.ts       저장소 용량 한 줄(쓴 양 / 한도, 90% 부터 경고) ← components/StorageUse
   │  ├─ invite-input.ts      초대 코드 또는 링크(메시지째 붙여넣은 것도)에서 코드 꺼내기, 가입 화면에 초대 칸을 보일지 ← signup
   │  ├─ list-window.ts       긴 목록을 200줄씩 — 폴더 먼저, 찾아온 파일이 든 묶음까지는 바로 펼침 ← repo/[repoId]/index·new-proposal·compare
   │  ├─ pending-link.ts      로그인 전에 들어온 저장소·제안 주소를 서버와 함께 들고 가 로그인 뒤 한 번 열기 — 앱 안의 그 두 경로만 받음 ← _layout·index
   │  ├─ more-pages.ts        첫 페이지를 새로 받은 뒤 이어 받은 페이지를 그대로 둘지·같은 수만큼 다시 받을지·버릴지 ← useMorePages
   │  ├─ confirm-text.ts      되돌리기 어려운 일을 묻는 말 — 남은 초대·파일·멤버 수를 세어 적음 ← repo/[repoId]/members·index·proposal
   │  ├─ request-retry.ts     조회(GET) 자동 재시도 판정 — 연결 실패·502/503/504·Cloudflare 52x 만(올리기의 재시도 창도 같은 판정), 두 번(400ms·1.2초)까지, 시간 초과·바꾸는 요청은 안 함 ← api/client
   │  ├─ staged-changes.ts    제안에 담은 변경 합치기 — 같은 경로(normalizePath 기준)를 다시 담으면 그 자리에서 교체, 경로가 같은 줄·이미 담긴 경로 찾기 ← repo/[repoId]/new-proposal
   │  ├─ transfer-throttle.ts 전송 진행 보고 솎기 — 보낸 바이트만 달라진 보고는 100ms 에 한 번, 단계·파일이 넘어가면 바로 ← transfer-store
   │  ├─ inbox-seen.ts        내 파일함의 「새로 옴」 판정 — 본 뒤에 바뀐 파일 · 메모만, 이 기기가 올린 것(경로 + blobHash)은 빼고, 처음 보는 기기는 그때부터 셈. 주소 하나짜리 메모 알아보기 ← inbox-seen·InboxNotes
   │  ├─ device-link.ts       기기 연결 링크(QR 내용 `/link?code=…&alt=…`, 앱 링크 `listup://link?…`) 만들기·읽기, 다른 기기에 건넬 주소 고르기 ← link·link-device
   │  ├─ server-address.ts    서버 하나의 주소 여러 개(공유기 안·터널) — 확인 결과로 붙을 주소 고르기(식별값이 같은 서버만, 공유기 안 주소 우선) ← state/servers·state/auth
   │  ├─ lan-discovery.ts     훑을 주소 목록(사설 대역만·자기 자신 빼고·가까운 번호부터), 찾은 것 중 기억한 서버 빼기(주소·식별값) ← lib/lan-discovery·servers
   │  ├─ share-intent.ts      공유로 들어온 화면 인자(items JSON·text) 읽기 — content:// 만, 이름 정리·겹침 번호 ← share
   │  └─ server-url.ts        일부만 적은 서버 주소(192.168.0.10, 이름만)를 확인해 볼 후보로(serverUrlCandidates), 앞에서부터 처음 닿은 후보 고르기(firstReachable) ← state/servers
   ├─ components/             공용 UI + 저장소 탭 네비게이션 + 제안 상태 배지
   │  ├─ FileRows.tsx         파일 화면의 줄(폴더·파일·고르기)과 ⋯ 메뉴 — 누르는 자리와 오른쪽 버튼을 나란히(버튼 안의 버튼이 없게)
   │  ├─ PreviewBody.tsx      그림·글 미리 보기의 내용(주소에서 받아 그림) — 저장소 파일과 제안에 담긴 파일이 같이 씀 ← repo/[repoId]/preview
   │  ├─ RecoveryCodesCard.tsx 내 정보의 복구 코드 — 남은 수, 비밀번호 확인 후 새로 만들기, 원문은 한 번만
   │  ├─ AccountNoticeCard.tsx 저장소 목록 맨 위 계정 안내(찾은 아이디·남은 코드, 가입 직후 복구 코드 권유)
   │  ├─ InviteSummary.tsx    초대 미리보기(어떤 저장소·권한) — 참여·로그인·가입 화면이 같이 씀, 로그인 전 미리보기 훅
   │  ├─ TransferHost.tsx     진행 중인 전송 카드(하나만, 나머지는 「외 N개」) — 루트에서 화면 아래에 띄우고 토스트를 그 위에 쌓음
   │  ├─ TelemetryConsent.tsx 첫 실행 동의 창(무엇을 왜 기록하는지) — 동의할 때만 수집, 거부해도 그대로 쓴다
   │  ├─ InboxNotes.tsx       내 파일함 위의 글 · 링크 — 한 줄 보내기, 최근 메모(다섯 개만 펼침) 복사 · 열기 · 지우기, 옛 서버(404)에서는 숨김
   │  ├─ CrashScreen.tsx      화면을 그리다 난 오류 — 흰 화면 대신 안내와 「다시 열기」(_layout 의 ErrorBoundary)
   │  ├─ HeaderHome.tsx       돌아갈 화면이 없을 때 머리글의 첫 화면·저장소 버튼(_layout)
   │  └─ QrCode.tsx           초대 링크 QR(qrcode-generator 로 칸을 계산해 View 로 그림)
   └─ theme.ts                간격·글자 크기·누르는 칸, 라이트/다크 고르기(색은 lib/pure/palette)
```

### 플랫폼 차이를 흡수하는 곳

파일 선택과 저장은 웹과 네이티브가 다릅니다. 그 차이를 `src/lib/files.ts` 한 곳에 모았습니다.

| | 웹 | 네이티브 |
| --- | --- | --- |
| 조각 읽기 | `File.slice` | `FileHandle.readBytes` |
| 폴더 선택 | `webkitdirectory` (상대 경로 유지) | Android `Directory.pickDirectoryAsync` 를 훑기 |
| 저장 | 다운로드 링크를 `<a>` 로 — 브라우저가 디스크로 받음 | 다운로드 작업으로 받은 뒤 안드로이드는 처음 고른 저장 폴더(SAF)에, iOS 는 공유 시트 |

로그인 토큰은 헤더로만 보내므로, 브라우저·OS 에 넘기는 주소는 짧게 사는 다운로드 링크입니다.

### 초대 링크

`https://<서버>/join?code=…` 하나로 서버 주소와 코드를 함께 건넵니다(메신저가 `listup://` 는 링크로
안 만드는 경우가 많아서). 참여 화면은 로그인 없이 열리고, 코드는 모듈 상태에 들고 있다가 로그인·가입
뒤 참여 화면으로 돌아와 미리보기 → 참여를 이어 갑니다. 웹 화면의 "설치한 앱에서 열기"는
`listup://join?server=&code=` 이고, 앱은 목록에 없는 서버면 묻고 연결을 확인한 뒤 더합니다.
지금 서버 주소가 공유기 안 주소면 링크를 복사할 때 같은 네트워크에서만 열린다고 알립니다.

### 서버 주소 결정

기본 주소는 이 순서로 정합니다.

1. `EXPO_PUBLIC_LISTUP_API_URL`
2. `app.json` 의 `extra.listupApiUrl`
3. 개발 중이면 Expo 개발 서버의 호스트에서 유추 (실기기에서 `localhost` 는 기기 자신이므로)

### 서버 목록

계정은 서버마다 따로입니다(서버끼리는 서로 모름). 그래서 앱이 서버를 여러 개 기억하고, 서버마다
받은 토큰을 따로 들고 있다가 고른 서버의 토큰으로 갈아 끼웁니다. 정체성을 서버 사이에 통합하지
않기로 한 이유는 [TODO.md](../TODO.md) 의 *서버마다 계정* 절에 있습니다.

- **저장** — AsyncStorage 키 `listup.servers` 하나에 `{activeId, servers: [{id, url, label,
  token, user, lastUsedAt}]}`. 예전 키(`listup.apiUrl`·`listup.token`·`listup.user`)는 첫 실행에
  옮기고, 새 키 저장이 성공한 뒤에만 지웁니다.
- **서버 모드 / 클라이언트 모드** — 앱을 서버가 줬거나(같은 오리진 웹) 개발 중이면 서버 모드,
  설치형(릴리스 네이티브, `EXPO_PUBLIC_LISTUP_CLIENT=1` 웹 빌드)이면 클라이언트 모드입니다
  (`client.ts` 의 `IS_CLIENT_BUILD`). 설치형은 서버가 꺼져 있어도 켜지고, 고른 서버가 없을 수 있습니다.
  **따로 올린 웹 클라이언트**(GitHub Pages `/ListUp/`, `scripts/build-webclient.mjs` — 하위 경로는 `app/app.config.js` 가
  `EXPO_PUBLIC_LISTUP_BASE_URL` 로 `experiments.baseUrl` 에 얹는다)도 클라이언트 모드 웹입니다. https 페이지라 http 서버는
  브라우저가 막으므로 그 후보는 확인하지 않고 이유를 보여 주며(`servers.ts` `blockedHere`), 업데이트 확인은 하지 않습니다(배포가 곧 업데이트).
- **기본 서버** — 서버 모드에만 있고 지울 수 없습니다. 주소를 저장하지 않고 위의 기본 주소를 매번
  따라갑니다. 개발 중 PC 의 LAN IP 가 바뀌어도, 같은 오리진 웹 빌드("이 사이트")여도 그대로 맞습니다.
- **로그인 전 첫 화면** — 서버 모드는 로그인 화면(앱을 열 때 서버가 여럿이면 목록부터), 클라이언트
  모드는 늘 서버 목록입니다. 로그아웃·세션 만료 뒤에도 목록으로 돌아갑니다.
- **로그인 정보 저장** — 서버마다 아이디·비밀번호를 기기에 저장해, 토큰이 만료·폐기되면 저장된
  계정으로 다시 로그인합니다(`lib/credentials.ts`). OS 가 암호화해 주는 곳에만 둡니다 — 네이티브는
  `expo-secure-store`, PC 앱은 창의 `window.listupDesktop.credentials`. 서버가 주는 웹에는 두지
  않습니다(브라우저 저장소는 평문). 직접 로그아웃한 서버에는 자동 로그인하지 않고, 자동 로그인이
  비밀번호 오류로 실패하면 저장된 비밀번호를 지웁니다(서버의 로그인 실패 제한에 걸리지 않게).
  서버 주소를 고치면 비밀번호를 지웁니다(다른 서버로 보내지 않게).
- **업데이트 알림** — 설치형 클라이언트는 앱을 열 때 GitHub 의 최신 릴리즈와 자기 버전(`app.json`)을
  견줘 새 버전이면 한 번 알려 주고, 앱이 서버보다 오래돼 들어갈 수 없으면 릴리즈 페이지를 엽니다
  (`lib/updates.ts`). 릴리즈는 `npm run release:publish` 로만 올려 태그·버전·파일이 어긋나지 않게 합니다.
- **버전 확인** — 설치형 클라이언트는 서버와 따로 업데이트되므로, 서버에 들어가기 전(서버 추가의
  연결 확인, 서버 전환)에 `/api/health` 의 `apiVersion` 을 앱의 `API_VERSION` 과 견주고 다르면
  들어가지 않습니다. 호환을 깨지 않는 기능 추가는 `apiLevel` 로 알리고, 앱이 쓰는 기능이 없는 서버
  (`REQUIRED_SERVER_API_LEVEL` 미만)도 "서버가 오래됨"입니다 — `apiVersion` 을 올리면 같은 값만 받는 옛
  앱이 멀쩡한 새 서버에서 막히기 때문에 둘을 나눴습니다. 목록을 열면 서버마다 연결을 확인해 "연결됨 / 닿지 않음 / 서버가 오래됨 /
  앱 업데이트 필요" 로 보여줍니다 — 눌러 보기 전에 알 수 있게.
- **주소와 토큰은 짝** — `client.ts` 의 `setApiTarget(url, token)` 하나로만 바꿉니다. 따로 바꾸면
  그 사이에 나간 요청이 한 서버의 토큰을 다른 서버로 보냅니다. 401 도 "그 요청에 쓴 서버와
  토큰"이 지금과 같을 때만 그 서버의 세션을 지웁니다.
- **서버 전환 = 앱을 다시 여는 것** — 연결을 먼저 확인하고(닿지 않으면 아무것도 바꾸지 않음),
  로딩 화면을 띄운 채 토큰을 서버에 확인한 뒤, `_layout` 이 스택을 비우고 index 로 보냅니다.
  확인 전에는 기억해 둔 사용자를 띄우지 않습니다.
- **목록은 늘 스택 맨 아래에서 연다** — 목록을 여는 순간 지금 서버의 화면을 모두 닫습니다. 전환
  뒤에 이전 서버의 화면(그 서버의 저장소 id 를 든 화면)을 걷어내려 하면, 로그인 상태가 바뀌며
  보호 라우트가 화면을 걷어내는 것과 타이밍에 따라 엇갈렸기 때문입니다.


### PC 앱

`desktop/` (Electron). 창은 클라이언트 모드 웹 빌드를, 서버는 같은 서버 코드를 앱 안에서 돌립니다.

```
desktop/src/
├─ main.ts          창·트레이·app:// 스킴·IPC. 서버가 돌면 창을 닫아도 트레이에 남는다
├─ preload.ts       window.listupDesktop (계약: shared 의 DesktopBridge)
├─ protocol.ts      IPC 채널 이름(main ↔ 창)과 main ↔ 서버 프로세스 메시지 타입
├─ host.ts          이 PC 서버 — utilityProcess 관리, 상태·로그(logs/server.log 에도, 1MB 회전), 재설정 코드·백업 요청
├─ host-policy.ts   서버를 저절로 켤지의 판단 — 순수 함수 (설정을 못 읽었으면 켜지 않는다, 멈추면 10분에 세 번까지 다시)
├─ server-entry.ts  utilityProcess 안에서 startServer (server/src/start.ts) + main 의 요청 처리
├─ backup.ts        백업 — blob 을 비동기로(크기가 다르면 다시, .part 로 쓴 뒤 이름 바꾸기) DB 사본 앞뒤로 두 번 담고, 빠진 파일을 센다
├─ deep-link.ts     초대 링크(listup://join) → 앱 안의 경로
├─ tunnel.ts        공개 주소 — Tailscale Funnel(--bg) / Cloudflare 빠른 터널
├─ folders.ts       내 폴더와 비교 — 대화상자로 고른 폴더 안만 훑기·조각 읽기·받아 쓰기
├─ folder-paths.ts  그 폴더 안의 경로로 풀기 — 밖으로 나가는 것과 Windows 에서 못 쓰는 이름 거절(순수 함수)
├─ settings.ts      포트·공개 방식·자동 켜기·데이터 폴더 (앱 데이터 폴더의 settings.json)
├─ credentials.ts   로그인 정보 — safeStorage(DPAPI)로 암호화
├─ telemetry.ts     실행 기록 파일(userData 의 telemetry*.csv·pending — 이름 셋만 허용, 비동기·파일마다 차례로), 종료 직전 동기 저장, 사양·메모리(모든 프로세스 합), 내보내기
├─ updater.ts       자동 업데이트(electron-updater) — 받아 두었다가 다시 시작·끝낼 때 설치, sha512 확인
└─ atomic-write.ts  settings·credentials 저장(임시 파일 → fsync → 이름 바꾸기), 깨진 파일을 .corrupt-<시각> 으로 격리(읽지 못했을 뿐이면 덮지 않고 오류)
```

- **`app://listup`** — 창의 주소가 늘 같아 서버 목록(localStorage)이 남습니다. 보안 컨텍스트가 아니게
  등록해(`secure: false`) 공유기 안의 http 서버에도 요청이 갑니다(https 페이지면 mixed content 로 막힘).
  서버는 요청 origin 을 그대로 돌려주므로(CORS `origin: true`) `LISTUP_CORS_ORIGIN` 을 좁혔다면 이 주소를 넣어야 합니다.
- **서버는 utilityProcess** — Electron 안의 Node 로 돌아 Node 를 따로 설치하지 않아도 됩니다. better-sqlite3 13 이
  N-API 라 같은 바이너리가 Node·Electron 양쪽에서 돕니다. 설정은 명령줄 서버와 같은 `LISTUP_*` 환경변수로 넘깁니다.
- **묶기** (`scripts/desktop.mjs`) — main·preload 는 esbuild 로 CJS 하나씩, 서버는 우리 코드(server·shared)만 ESM
  하나로 묶고 npm 의존성은 밖에 둡니다. 설치본에서는 창 쪽이 app.asar, 서버와 그 의존성·서버 모드 웹은 resources 에
  들어갑니다(electron-builder 가 extraResources 에서도 node_modules 를 걸러 afterPack 에서 넣습니다). 서버의 의존성은 루트
  package-lock 에서 필요한 것만 뽑은 lock(`scripts/lock-subset.mjs`)으로 `npm ci` 해, 간접 의존성까지 테스트한 버전 그대로
  담습니다. 서버 묶음(`npm run release`)에도 같은 방법으로 만든 lock 을 넣습니다.
- **초대 링크** — 앱이 떠 있을 때 `listup://join` 을 누르면 창을 다시 불러오지 않고 경로만 보내(`onNavigate`) 앱이 옮겨
  갑니다 — 다시 불러오면 올리던 파일이 끊깁니다. 앱이 아직 듣고 있지 않으면(뜨는 중) 예전처럼 그 주소로 엽니다.
- **"이 PC" 항목** — 들어가기는 서버 목록에 `http://localhost:<포트>` 를 `이 PC` 로 더해 곧장 붙습니다. 초대 링크는
  localhost 대신 공개 주소(없으면 공유기 안 주소)로 만듭니다 — localhost 는 받는 사람의 기기를 가리키므로.
- **내 폴더** — 창은 절대 경로로 파일을 열 수 없어 main 이 훑고 읽고 씁니다(올리기는 `UploadSource` 의 `desktop`
  종류로 조각을 main 에서 읽음). main 은 이번 실행에 대화상자로 고른 폴더 안만 다루고 그 밖의 경로는 거절합니다.
  받는 파일은 `.listup-part` 로 쓴 뒤 이름을 바꿔, 끊겨도 반쯤 받은 파일이 진짜 이름으로 남지 않습니다. Windows 에서는
  인터넷에서 받은 파일이라는 표시(Zone.Identifier)를 달고, Windows 에서 쓸 수 없는 이름은 쓰지 않고 알립니다.
- **터널 뒤 IP** — 터널은 같은 PC 에서 붙어 모든 요청이 127.0.0.1 로 보입니다. 서버는 기본으로 루프백 프록시의
  `X-Forwarded-For` 를 믿어(`LISTUP_TRUST_PROXY=loopback`) 로그인 실패 제한이 사람마다 따로 셉니다.

### MCP 서버

`mcp/` 는 AI(MCP 클라이언트)가 띄우는 stdio 서버입니다. 서버 코드에 손대지 않고 HTTP API 를 그대로 부르는 또 하나의
클라이언트라, 앱과 같은 권한 판정을 받습니다.

```
mcp/
├─ bin/listup-mcp.mjs  진입점 — tsx 를 tsx/esm/api 로 직접 등록하고 src/main.ts 를 부른다 (npm run 을 거치지 않게)
├─ src/main.ts         env 읽기 → /api/health 로 apiVersion·apiLevel 확인 → 로그인 확인 → stdio 연결. 사람에게 남기는 말은 stderr
├─ src/config.ts       LISTUP_URL · LISTUP_TOKEN 또는 LISTUP_USERNAME/LISTUP_PASSWORD · LISTUP_MCP_ROOTS, 붙을 수 있는 서버인지(checkServer)
├─ src/client.ts       HTTP 클라이언트 — 토큰을 붙이고 401 이면 비밀번호로 한 번 다시 로그인, 나눠 올리기(/uploads)
├─ src/tools.ts        도구 등록 — 읽기(readOnlyHint)·내려받기·변경 제안·의견·직접 편집·제안 처리(destructiveHint). 서버 오류 문장을 도구 오류로 그대로
├─ src/local.ts        이 PC 의 파일 — 다룰 수 있는 경로 판정(LocalAccess), overwrite 없이는 덮지 않음, 임시 파일에 받아 이름 바꾸기
├─ test/local.test.ts  경로 판정·저장
└─ test/mcp.test.ts    createHarness 서버를 포트로 열고 InMemoryTransport 로 도구를 하나씩, bin 은 stdio 로
```

- **권한은 계정의 역할로** — MCP 서버는 역할을 미리 막지 않습니다. AI 전용 계정을 열람자로 초대하면 읽기·제안·의견만
  되고, 그 밖의 것은 서버가 403/404 로 거절합니다(보안 검증에서 서버 쪽 판정 확인, TODO 완료 절 *v1.8.0*).
  편집(커밋·이동·삭제)과 반영은 편집자, 닫기는 작성자나 편집자가 할 수 있고, 관리 도구는 아직 없습니다.
- **이 PC 의 파일은 한 곳에서 가린다** — `localPath` 를 받는 도구(변경 제안·커밋·내려받기 둘)는 모두 `LocalAccess.resolve` 를
  거칩니다. 어느 경로를 쓸지는 AI 가 정하는데 AI 는 저장소에 든 남의 글도 읽으므로, 링크를 푼 경로가 `LISTUP_MCP_ROOTS`
  안인지(없으면 홈의 숨김 폴더·앱 데이터·ListUp 데이터 폴더·네트워크 경로가 아닌지) 보고, 푼 경로로 엽니다.
- **zod 는 SDK 와 같은 인스턴스** — `@modelcontextprotocol/sdk` 는 루트에 깔린 zod 로 스키마를 JSON Schema 로 바꿉니다.
  `mcp` 가 다른 버전의 zod 를 따로 가지면 인자 검증은 되지만 설명·최소/최대 같은 제약이 `tools/list` 에서 빠져, AI 가
  인자 설명을 못 봅니다. 그래서 `mcp/package.json` 의 zod 는 루트 버전에 맞추고(`zod/v4` 로 가져온다), 테스트가 설명이
  남는지 봅니다.
- **읽기 크기** — `read_file` 은 Range 로 앞부분만(기본 200KB) 받아 AI 맥락을 한 파일이 다 먹지 않게 합니다. 서버의
  Content-Type 은 확장자 화이트리스트라 형식 대신 내용(UTF-8 로 풀리는지, NUL 이 없는지)으로 텍스트를 가립니다.
- **변경 제안** — 각 변경은 글·이 PC 파일·이력의 `blobHash`·삭제 중 하나이고, 모두 검사한 뒤에야 올리기 시작합니다
  (잘못된 항목 때문에 하루 제안용 업로드 한도만 쓰지 않게). 올리다 실패하면 그 세션을 취소합니다.
- **직접 편집** — `commit_changes` 는 변경 제안과 같은 길로 내용을 올린 뒤 `files/commit` 으로 스냅샷 하나를 만듭니다.
  `expectBlobHash` 는 서버의 `expect` 이고, 이를 조용히 무시하는 수준 7 미만 서버에는 보내지 않고 오류로 알립니다.
  `delete_path` 는 서버가 파일과 폴더를 가리지 않고 지우므로 폴더인지 먼저 보고 `recursive` 를 요구합니다. `move_path` 는
  폴더 안의 새 경로를 미리 만들어 보고, 함께 옮길 파일끼리 자리가 겹치거나(1.12.0 까지의 서버는 한쪽을 덮어씀) 경로
  한도를 넘으면 보내지 않습니다.
---

## 남은 일

남은 작업과 우선순위는 [TODO.md](../TODO.md) 에서 관리합니다. 설계상 열어 둔 확장 지점만
여기에 적어 둡니다.

- **스토리지 백엔드 교체** — `BlobStore` 는 `writeStream` / `createReadStream` / `has` /
  `remove` 만 노출합니다. S3 호환 저장소로 바꾸려면 이 클래스만 갈아 끼우면 되고,
  스냅샷·제안 쪽 코드는 손대지 않아도 됩니다.
- **과거 시점 읽기** — 지금 상태에서 되돌려 만듭니다. 이력이 아주 길어져 오래된 시점 보기가
  느려지면 몇 커밋마다 전체 목록을 체크포인트로 두면 되고, 손댈 곳은 `services/snapshots.ts` 뿐입니다.
