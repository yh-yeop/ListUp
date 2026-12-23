# API

기본 주소는 `http://localhost:4000` 이고 모든 경로는 `/api` 로 시작합니다.

## 인증

로그인·가입 응답의 `token` 을 이후 요청에 붙입니다.

```
Authorization: Bearer <token>
```

토큰은 서버에 상태를 두지 않는 HMAC 서명 토큰입니다. 만료(기본 30일)되거나 서명이 맞지 않으면
`401` 이 오고, 앱은 이를 받으면 자동으로 로그아웃합니다.

## 오류 형식

```json
{ "error": { "code": "conflict", "message": "사람이 읽을 수 있는 설명", "details": { } } }
```

| code | HTTP | 언제 |
| --- | --- | --- |
| `bad_request` | 400 | 입력이 잘못됨. 본문 형식이 맞지 않으면 code 는 같고 HTTP 만 다릅니다 — multipart 자리에 다른 형식이면 `406`, 받지 않는 `Content-Type` 이면 `415` |
| `unauthorized` | 401 | 토큰 없음/만료, `/auth/login` 의 아이디·비밀번호 틀림 |
| `forbidden` | 403 | 멤버지만 권한이 모자람, 초대받은 사람만 가입하는 서버에 초대 코드 없이 가입 |
| `not_found` | 404 | 없거나, **멤버가 아니라 숨긴 경우** |
| `conflict` | 409 | 병합 충돌, 초대 소진, 중복 가입, 파일/폴더 이름 충돌, 나눠 올리기 위치 어긋남 등 |
| `payload_too_large` | 413 | 파일 하나 크기·저장소 총량·하루 업로드 한도 초과, 서버 디스크가 참(받고도 200MB 가 안 남으면 받기 전에), JSON 본문 1MB(`files/commit` 은 약 9MB)·조각 16MB 초과 |
| `too_many_requests` | 429 | 로그인·재설정 코드·기기 연결 코드·초대 코드 실패가 잦음. `details.retryAfterSeconds` 뒤에 다시 |
| `internal` | 500 | 서버 오류. `requestId`(무작위 10자 16진수, 서버 로그의 `reqId`)가 `error` 와 나란히(본문 맨 바깥에) 오므로 로그와 대조할 수 있습니다. 요청 헤더로 보낸 id 는 쓰지 않습니다 |

병합 충돌·경로 충돌일 때는 `details.conflicts` 에 문제가 된 경로 목록이 들어갑니다.

## 응답 모양

성공하면 `200`, 아래 표에 (201) 이라고 적은 것만 `201` 입니다(파일 내려받기의 `206`·`304` 는 *다운로드* 절). 값은 늘 이름을 붙여 감쌉니다 — 저장소 하나는 `{repo}`,
목록은 `{repos}` 처럼. 표의 `→ {…}` 가 본문 맨 바깥이고, 안쪽 필드의 타입은 `shared/index.ts` 에 있습니다
(`{repo}` 는 `RepoSummary`, `{proposal}` 은 `ProposalDetail`, `{upload}` 는 `UploadSession` …). 시각은 모두 ms 단위 숫자입니다.

---

## 서버 상태

| 메서드 | 경로 | 설명 |
| --- | --- | --- |
| GET | `/health` | 로그인 없이. `{ok, time, maxUploadBytes, maxRepoBytes, apiVersion, apiLevel, version, serverName, instanceId, signup}` |

```json
{ "ok": true, "time": 1789355589634, "maxUploadBytes": 2147483648, "maxRepoBytes": 10737418240, "apiVersion": 1, "apiLevel": 9, "version": "1.13.0", "serverName": "우리집 음악서버", "instanceId": "3f9c1a7b2e4d5f60", "signup": "open" }
```

- **`apiVersion`** — API 호환 버전(`shared` 의 `API_VERSION`). 서버와 앱이 서로 알아듣지 못하게
  바뀔 때만 올립니다. 설치형 클라이언트는 서버와 따로 업데이트되므로, 들어가기 전에 이 값을 자기
  값과 견주고 다르면 들어가지 않습니다. **이 필드가 없는 서버(1.0.0)는 `1` 로 봅니다.**
- **`apiLevel`** — 기능 수준(`API_LEVEL`). 호환을 깨지 않고 기능을 더할 때 올립니다(옛 앱은 무시).
  앱은 자기가 쓰는 기능이 있는 수준(`REQUIRED_SERVER_API_LEVEL`) 미만 서버에는 "서버가 오래됨"으로
  들어가지 않습니다. 2 = 1.2.0 (나눠 올리기·여러 파일 커밋·다운로드 링크·zip·Range·재설정),
  3 = 1.5.0 (파일 버전·휴지통 — 수준 2 서버에서는 앱이 그 화면에서만 "서버 업데이트 필요"를 보인다),
  4 = 1.8.0 (제안 목록 나눠 받기 `limit`·`before` — 수준 3 서버는 이 값을 무시하고 전부 주므로 앱은 그대로 쓴다),
  5 = 1.8.0 (로그아웃·다른 기기 모두 로그아웃, 내 제안·제안의 `decidedAt`/`decidedBy`·닫을 때 `reason`, 저장소 활동 기록,
  로그인 없는 초대 미리보기 —
  수준 4 이하 서버에서는 앱이 그 버튼·화면을 숨기고, 로그아웃은 기기에서만 지운다),
  6 = 1.10.0 (health 의 `maxRepoBytes`, 나눠 올리기 complete 멱등 — 같은 사용자가 10분 안에 다시 부르면 같은 blob,
  조각별 해시 이어 계산 — 수준 5 이하 서버에서는 앱이 용량 사전 검사만 건너뛴다),
  7 = 1.11.0 (복구 코드 `/auth/recovery-codes`·코드만으로 `/auth/reset`, 여러 파일 커밋의 `expect` — 수준 6 이하
  서버에서는 앱이 복구 코드 카드에 "서버 업데이트 필요"를 보이고, `expect` 는 무시된다),
  8 = 1.12.0 (기기 연결 `/auth/device-links`, 내 파일함 `POST /inbox`·저장소의 `personal`·메모 `/inbox/notes`,
  health 의 `instanceId` — 수준 7 이하 서버에서는 앱이 기기 연결·내 파일함·메모를 숨기고 주소 자동 전환을 하지 않는다),
  9 = 1.13.0 (health 의 `signup` 과 가입의 `inviteCode`, 이어 붙인 이모지가 든 파일 이름 — 수준 8 이하 서버는 누구나 가입을 받는다).
  **필드가 없는 서버(1.1.0 까지)는 `1`** 입니다.
- `version` — 서버 버전(`server/package.json`). 사람에게 보여주는 용도이고 호환 판단에는 쓰지 않습니다.
- `maxUploadBytes` — 파일 하나의 업로드 한도. 앱이 올리기 전에 검사합니다.
- `maxRepoBytes` — 저장소 하나의 용량 한도(`LISTUP_MAX_REPO_MB`). 앱이 올리기 전에 넘칠지 봅니다.
  `apiLevel` 6 미만 서버에는 없고, 그때 앱은 이 검사만 건너뜁니다(넘치면 서버가 커밋 때 `413`).
- `serverName` — 서버 주인이 붙인 이름(`LISTUP_SERVER_NAME`, PC 앱은 관리 화면의 *서버 이름*). 정하지
  않았으면 `null`. 앱은 서버를 더할 때(연결 확인·초대 링크) 비어 있는 이름 칸에 넣습니다. 1.3.0 까지의
  서버에는 이 필드가 없습니다. 기능이 아니라 표시용이라 `apiLevel` 은 그대로입니다.
- `instanceId` — 이 서버를 가리키는 16자 16진수. 주소가 달라도(공유기 안 주소·터널 주소) 같은 서버면 같고,
  재시작·업데이트에도 그대로입니다. 인증 비밀(`LISTUP_AUTH_SECRET`)에서 한 방향(HMAC-SHA-256)으로 만들어 비밀이
  아니며, 인증 비밀을 바꾸면 함께 바뀝니다. 앱은 한 서버의 주소를 여럿 기억했다가 바꿔 붙기 전에 이 값을 견줍니다 —
  같은 주소에 다른 서버가 있을 때 토큰을 보내지 않게. `apiLevel` 8 미만 서버에는 없고, 그때 앱은 주소를 바꿔 붙지 않습니다.
- `signup` — 새 계정을 만들 수 있는 사람(`LISTUP_SIGNUP`). `open` 은 누구나, `invite` 는 쓸 수 있는 초대 코드를 가진
  사람만([가입](#인증)). `apiLevel` 9 미만 서버에는 없고 누구나입니다.

---

## 인증

| 메서드 | 경로 | 설명 |
| --- | --- | --- |
| POST | `/auth/signup` | `{email, password, displayName, inviteCode?}` → `{token, user}` (201). `email` 은 **로그인 아이디**, `inviteCode` 는 초대받은 사람만 받는 서버에서(아래) |
| POST | `/auth/login` | `{email, password}` → `{token, user}` |
| GET | `/auth/me` | 현재 사용자 → `{user}` |
| PATCH | `/auth/me` | `{displayName}` (80자까지) → `{user}` |
| POST | `/auth/password` | `{currentPassword, newPassword}` → `{ok, token}` — 새 `token` 으로 갈아 끼운다(아래) |
| POST | `/auth/reset` | `{email, code, newPassword}` → `{token, user, recoveryCodesLeft?}` — 로그인 없이. 복구 코드면 `email` 없이도(**수준 7**) |
| GET | `/auth/recovery-codes` | 내 복구 코드 상태 `{remaining, total, createdAt}` — 원문은 주지 않는다. **수준 7** |
| POST | `/auth/recovery-codes` | `{currentPassword}` → `{codes, createdAt}` (201). 새 묶음 10개, 이전 것은 모두 무효. **수준 7** |
| POST | `/auth/logout` | 이 요청에 쓴 토큰을 끊는다 → `{ok}`. **수준 5** |
| POST | `/auth/logout-others` | 다른 기기 모두 로그아웃 → `{token}`(이 기기가 이어 쓸 새 토큰). **수준 5** |
| POST | `/auth/device-links` | 기기 연결 코드를 만든다 → `{id, code, expiresAt}` (201). **수준 8** |
| GET | `/auth/device-links/:id` | 만든 사람만 — `{status, expiresAt}`, `status` 는 `pending`·`used`·`expired`. 남의 것·없는 것은 404. **수준 8** |
| POST | `/auth/device-links/redeem` | `{code}` → `{token, user}` — 로그인 없이. **수준 8** |

### 로그아웃

토큰은 서버에 저장하지 않으므로(서명만 확인한다), 예전에는 앱이 토큰을 지우는 것이 로그아웃의 전부였고
복사된 토큰은 만료(`LISTUP_TOKEN_TTL_DAYS`, 기본 30일)까지 쓸 수 있었습니다.

- `/auth/logout` 은 그 토큰의 SHA-256 을 토큰이 만료될 때까지 적어 두고(`revoked_tokens`) 이후 요청을 401 로 받습니다.
  만료가 지난 기록은 GC 가 지웁니다. 이미 내준 다운로드 링크(10분)는 그대로입니다.
- `/auth/logout-others` 는 비밀번호 변경과 같이 **토큰 세대**를 올립니다. 이 사용자의 다른 토큰과 다운로드 링크가
  모두 끊기고, 응답의 새 토큰으로 이 기기만 이어 갑니다. 비밀번호를 저장해 둔 기기는 그 비밀번호로 다시
  로그인하므로, 기기를 잃어버렸다면 비밀번호를 바꿔야 합니다.

### 초대받은 사람만 가입 (`LISTUP_SIGNUP=invite`, **수준 9**)

`/health` 의 `signup` 이 `invite` 면 가입에 지금 쓸 수 있는 초대 코드(`inviteCode`)가 필요합니다. `open` 이면 이 필드는 무시됩니다.

- 없으면 `403`, 없는 코드 `404`, 회수·만료·소진된 코드 `409` — 문구는 초대 미리보기와 같습니다. 틀린 코드도
  미리보기·참여와 **같은 제한**으로 셉니다(`429`).
- 가입하면서 코드를 **한 번 쓰고 그 저장소에 바로 참여합니다.** 한 번짜리 초대로는 계정 하나만 만들어집니다. 그 뒤 앱이
  `/invites/:code/join` 을 불러도 `alreadyMember: true` 일 뿐 한 번 더 쓰이지 않습니다.
- 서버에 계정이 하나도 없으면 코드 없이 됩니다(서버 주인의 첫 계정).

### 로그인 아이디 (필드 이름은 `email`)

계정은 서버마다 따로이고 메일을 보낸 적이 없어, `email` 은 1.6.0 부터 **로그인 아이디**로 다룹니다. 필드
이름은 1.5 까지의 앱이 그 이름으로 보내므로 그대로이고, 새 앱은 같은 값을 `username` 으로 보내도 됩니다
(둘 다 있으면 `username`). 응답의 `user.email` 도 아이디입니다.

- 가입: 3~64자, 글자·숫자로 시작하고 글자·숫자와 `. _ - @ +` 만. 예전처럼 이메일 모양(254자까지)도 받습니다.
- 정리: 앞뒤 공백 제거, 유니코드 NFC, 소문자 — `Hong` 과 `hong` 은 같은 아이디입니다. 이메일로 가입한 예전
  계정은 정리해도 같은 값이라 그대로 로그인됩니다.

비밀번호는 8~200자. 이미 있는 아이디로 가입하면 `409`. 로그인 실패(`401`) 메시지는 아이디 존재 여부와 무관하게 동일하고, 응답 시간도
같게 맞춥니다. `/auth/password` 에서 현재 비밀번호가 틀리면 `401` 이 아니라 **`400`** 입니다 —
`401` 은 "토큰이 무효"라는 뜻이라 앱이 로그아웃해 버리기 때문입니다.

- **로그인 실패는 횟수를 셉니다.** 같은 아이디 기준과 같은 IP 기준을 따로 세고, 한도를 넘으면
  `429` 로 잠시 막습니다(막힌 동안은 올바른 비밀번호도 막힙니다). 성공하면 기록이 지워집니다.
  `/auth/password`·`/auth/recovery-codes` 의 현재 비밀번호 확인과 `/auth/reset` 의 코드도 같은 기록으로 셉니다(훔친 토큰으로
  비밀번호를 맞혀 보지 못하게). 시도는 확인 **전에** 세므로 한꺼번에 보낸 요청도 한도를 넘어 확인되지 않습니다.
- **`/auth/password` 는 성공 시 새 `token` 을 함께 줍니다.** 비밀번호를 바꾸면 그 사용자의
  기존 토큰이 **모두** 무효가 되므로(다른 기기 로그아웃), 요청을 보낸 기기는 이 새 토큰으로
  갈아 끼워야 합니다.

### 비밀번호 재설정 (`/auth/reset`)

재설정 코드는 **서버를 돌리는 사람이** 발급합니다 — 저장소 소유자가 남의 계정을 풀 수 있으면 안 되고,
이메일을 보낼 수단이 없는 자가호스팅 도구라서입니다.

```bash
npm run reset-password -- hong     # 아이디. 서버가 켜져 있어도 됩니다
npm run reset-password -- --find 홍  # 아이디를 잊은 사람 — 이름·아이디 일부로 찾기(최대 20개)
```

- 코드는 초대 코드와 같은 모양(`ABCDE-12345`)이고 **30분 동안 한 번** 씁니다. 새로 발급하면 그 사람의
  이전 코드는 못 씁니다. DB(`password_resets`)에는 해시만 둡니다.
- 성공하면 비밀번호를 바꾸고 토큰 세대를 올려 **다른 기기의 로그인을 모두 끊고**, 이 요청에는 새
  `token` 을 줍니다(바로 로그인).
- 틀린 코드·없는 계정·만료는 모두 같은 `400` 입니다. 실패는 로그인과 **같은 제한**으로 세어 `429` 로 막습니다.

### 복구 코드 (`/auth/recovery-codes`, 수준 7)

운영자와 연락이 안 되면 비밀번호를 잊은 사람이 들어올 길이 없어, **본인이 미리** 만들어 두는 코드를 더했습니다.

- 「내 정보」에서 현재 비밀번호를 다시 넣고 만듭니다(`POST`). 한 번에 10개, 모양은 `ABCD-EFGH-JKMN-PQRS`(초대 코드 알파벳
  16자, 약 79비트 — 만료가 없어 운영자 코드보다 깁니다). 원문은 이 응답에만 있고 DB(`recovery_codes`)에는 SHA-256 만 둡니다.
  다시 만들면 이전 묶음은 모두 지웁니다. 비밀번호가 틀리면 `400`(`401` 이 아님)이고, 로그인과 같은 제한으로 셉니다 —
  훔친 토큰으로 비밀번호를 맞혀 보는 창구가 되지 않게.
- `/auth/reset` 의 `code` 에 복구 코드를 넣으면 됩니다(하이픈·공백·소문자 무관). 코드가 한 사람을 가리키므로 **`email` 없이도**
  되고(아이디 찾기 — 응답의 `user.email` 이 아이디), `email` 을 함께 주면 그 사람의 코드일 때만 됩니다(남의 코드면 `400`, 코드는
  쓰이지 않음). 각 코드는 한 번만, 성공하면 운영자 코드와 같이 토큰 세대를 올리고 응답에 남은 수(`recoveryCodesLeft`)를 줍니다.
- 운영자 코드(10자)를 `email` 없이 보내면 `400` "아이디와 함께" — 모양 검사라 실패로 세지 않습니다.

### 기기 연결 (`/auth/device-links`, 수준 8)

로그인한 기기(PC)가 코드를 만들어 QR 로 보여 주고, 다른 기기(폰)가 그 코드로 **같은 계정의 토큰**을 받습니다 —
폰에서 주소·아이디·비밀번호를 치지 않습니다.

- `POST /auth/device-links` — 코드는 32바이트 무작위(base64url 43자)이고 **2분**(`DEVICE_LINK_TTL_MS`) 동안 **한 번** 씁니다.
  원문은 이 응답에만 있고 DB(`device_links`)에는 SHA-256 만 둡니다. 새로 만들면 그 사람의 아직 쓰지 않은 앞의 코드는
  지워집니다(화면에 떠 있는 QR 하나만 산다). 비밀번호는 다시 묻지 않습니다.
- `GET /auth/device-links/:id` — 만든 기기가 "다른 기기가 연결했는지" 묻습니다. 쓴 코드는 만료 시각이 지나도 `used` 입니다.
  만든 사람이 아니면 `404`. 만료 10분 뒤에는 GC 가 지우므로 그 뒤에도 `404` 입니다.
- `POST /auth/device-links/redeem` — 응답은 로그인과 같습니다. 토큰은 그 사람의 **지금 토큰 세대**로 발급하므로
  「다른 기기 모두 로그아웃」·비밀번호 변경으로 끊깁니다. 같은 코드를 동시에 여러 번 보내도 하나만 됩니다.
- 없는 코드·이미 쓴 코드·만료·모양이 아닌 값은 모두 같은 `400`(`bad_request`) 입니다 — `401` 은 앱이 세션 만료로
  해석하기 때문입니다. 시도는 로그인과 **같은 제한**으로 IP 마다 세어 `429` 로 막고, 성공하면 기록이 지워집니다.

---

## 저장소

| 메서드 | 경로 | 최소 권한 | 설명 |
| --- | --- | --- | --- |
| GET | `/repos` | — | 내가 참여 중인 저장소 목록, 최근에 바뀐 것부터 → `{repos}` |
| POST | `/repos` | — | `{name, description?}`(80자·500자까지) → `{repo}` (201). 만든 사람이 owner |
| GET | `/repos/:repoId` | viewer | 요약(파일 수, 용량, 멤버 수, 열린 제안 수, 내 역할) → `{repo}` |
| PATCH | `/repos/:repoId` | owner | `{name?, description?}` → `{repo}` |
| DELETE | `/repos/:repoId` | owner | 저장소 삭제 → `{ok}` |
| GET | `/repos/:repoId/members` | viewer | 멤버 목록 → `{members}` (아이디는 owner 에게만 — 필드 이름 `email`, 다른 사람에게는 `null`) |
| PATCH | `/repos/:repoId/members/:userId` | owner | `{role}` — `viewer` 또는 `editor` → `{members}`(바뀐 뒤 전체 목록). 소유자의 역할은 못 바꾼다(`400`) |
| DELETE | `/repos/:repoId/members/:userId` | 본인 또는 owner | 내보내기/나가기 → `{ok}`. owner 는 나갈 수 없음(`409`) |
| POST | `/repos/:repoId/transfer` | owner | `{userId}` — 넘긴 사람은 editor 로 남음 → `{repo}` |
| GET | `/repos/:repoId/history` | viewer | 스냅샷 목록. 응답 `{snapshots, next}` — `next` 가 있으면 `?before=&beforeId=` 로 이어서 요청 (`limit` 기본 30·최대 100). 둘 중 하나만 주거나 `before` 를 숫자로 읽을 수 없으면 400 |
| GET | `/repos/:repoId/files/versions?path=&limit=` | viewer | 파일 하나를 바꾼 시점들, 최근 것부터. `{versions:[{snapshotId, createdAt, author, message, op, blobHash, size}], next}` — 커서와 `limit` 은 history 와 같다(하나만 주면 400). `op` 는 `added`·`updated`·`deleted` — 제안의 `op`(`add`·`update`·`delete`)와 다르다. 없는 경로면 빈 목록. **1.5.0+** |
| GET | `/repos/:repoId/events?limit=&before=` | owner | 활동 기록(아래). **수준 5** |
| GET | `/repos/:repoId/trash` | viewer | 휴지통 — 지워서 지금 없는 파일, 최근 것부터 500개. `{entries:[{path, name, snapshotId, beforeSnapshotId, message, deletedAt, deletedBy, blobHash, size, mimeType}]}`. 이름 바꾸기·옮기기, 다시 생긴 경로는 빠지고 같은 경로는 마지막 삭제만. **1.5.0+** |

- 멤버가 나가거나, 내보내거나 viewer 로 강등하면 **그 사람이 만든 초대는 함께 회수**됩니다.
- 저장소 요약의 `personal: true` 는 **내 파일함**이라는 뜻입니다(아래, 수준 8). 보통 저장소에는 이 필드가 없습니다.

### 내 파일함과 메모 (`/inbox`, 수준 8)

사람마다 하나인 개인 저장소와 짧은 글 — PC 와 폰 사이로 파일·글·링크를 "나에게 보내는" 곳입니다.

| 메서드 | 경로 | 설명 |
| --- | --- | --- |
| POST | `/inbox` | 내 파일함을 돌려준다 `{repo}` — 없으면 만들고 `201`, 있으면 `200`. 여러 번 불러도 하나 |
| GET | `/inbox/notes` | 내 메모 `{notes:[{id, body, createdAt}]}`, 최근 것부터 |
| POST | `/inbox/notes` | `{body}` → `{note}` (201). 앞뒤 공백을 뗀 1~4000자 |
| DELETE | `/inbox/notes/:noteId` | `{ok}`. 내 메모가 아니면 404 |

- 내 파일함은 보통 저장소와 같습니다 — `/repos` 목록에 나오고(`personal: true`), 파일·이력·휴지통·제안 API 를 그대로 씁니다.
  이름은 `내 파일함`(`INBOX_REPO_NAME`), 만든 사람이 owner 입니다.
- **서버가 막는 것**: 초대 만들기(`POST /repos/:repoId/invites` → `400`), 소유권 넘기기(`POST /repos/:repoId/transfer` → `409`).
  이름 바꾸기와 삭제는 됩니다 — 지운 뒤 `POST /inbox` 를 부르면 빈 파일함을 새로 만듭니다(id 가 바뀜).
- 메모는 본인만 봅니다(파일함과 따로라 파일함을 지워도 남습니다). 한 사람에 200개(`MAX_INBOX_NOTES`)까지이고,
  넘치면 오래된 것부터 지웁니다. 빈 글·4000자(`MAX_NOTE_LENGTH`) 초과는 `400`.

### 활동 기록 (`events`)

파일 변경은 변경 이력(스냅샷)에 있으므로, 여기에는 멤버·초대 변화만 남습니다. 소유자만 봅니다(편집자 403, 비멤버 404).
`{events: [{seq, kind, actor, target, role, createdAt}], next: {before} | null}` — 최근 것부터, `limit` 기본 30·최대 100,
`before` 는 이전 페이지 마지막의 `seq`.

| kind | actor | target | role |
| --- | --- | --- | --- |
| `repo_created` | 만든 사람 | — | — |
| `member_joined` | 참여한 사람 | — | 받은 역할 |
| `member_left` | 나간 사람 | — | — |
| `member_removed` | 내보낸 소유자 | 내보내진 사람 | — |
| `role_changed` | 소유자 | 바뀐 사람 | 새 역할 |
| `owner_transferred` | 넘긴 사람 | 받은 사람 | — |
| `invite_created` | 만든 사람 | — | 초대 역할 |
| `invite_revoked` | 회수한 사람 | — | 초대 역할 |

추방·강등에 딸려 자동으로 회수된 초대는 따로 남기지 않습니다. 앱은 모르는 `kind` 를 "알 수 없는 활동"으로 보입니다.
수준 5 이전에 있던 일은 기록이 없습니다.

---

## 파일

| 메서드 | 경로 | 최소 권한 | 설명 |
| --- | --- | --- | --- |
| GET | `/repos/:repoId/files?path=&snapshot=&recursive=` | viewer | 폴더 목록 → `{tree: {path, snapshotId, dirs, files}}`. `snapshot` 을 주면 과거 시점, `recursive=1` 이면 하위 폴더 파일까지 모두 `tree.files` 에(`tree.dirs` 는 비고 `tree.recursive: true`). 없는 폴더는 `404` 가 아니라 빈 목록. 약한 `ETag` 가 붙고 `If-None-Match` 가 맞으면 본문 없는 `304`(아래 *다운로드* 의 캐시) |
| POST | `/repos/:repoId/files?path=` | editor | multipart 업로드 = 직접 커밋 → `{file, snapshotId, unchanged}` (201, 아래). `path` 를 빼면 올린 파일 이름으로 |
| POST | `/repos/:repoId/files/commit` | editor | `{changes:[{path, blobHash\|null, expect?}], message?}` — 여러 파일을 스냅샷 하나로 (201, 아래). `blobHash` 는 이 저장소에 올렸거나 **이력에 있던** 내용이면 된다 — 되돌리기는 버전·휴지통의 `blobHash` 로 다시 올리지 않고 커밋한다(제안도 같다) |
| DELETE | `/repos/:repoId/files?path=` | editor | 파일 또는 폴더 삭제 → `{removed: [경로…], snapshotId}`. 없으면 `404` |
| POST | `/repos/:repoId/files/move` | editor | `{from, to}` — 파일·폴더 이동/이름 변경 → `{moved: 개수, snapshotId}`. 옮길 자리에 파일이 있으면 `409`, 폴더를 자기 아래로 옮기면 `400`, 원본이 없으면 `404` |
| GET | `/repos/:repoId/raw?path=&snapshot=&inline=1` | viewer | 파일 내려받기 (`Range` 지원) |
| POST | `/repos/:repoId/download-link` | viewer | `{path, snapshot?, archive?}` → `{url, expiresAt}` — 로그인 헤더 없이 받는 짧은 링크 |
| GET | `/dl?t=` | (링크) | 링크로 파일 또는 폴더 zip 받기 |
| POST | `/repos/:repoId/blobs` | viewer | 제안용 파일 업로드 → `{blob: {hash, size, mimeType, name}}` (201) |

### 경로 규칙

- 앞뒤 `/` 와 중복 `/` 는 정리하고, 백슬래시는 `/` 로 받습니다. `.`/`..` 세그먼트, 제어문자,
  제로폭·양방향 제어 같은 유니코드 format 문자는 거부합니다.
- **유니코드 NFC 로 정규화**합니다. macOS 가 만드는 자소 분리(NFD) 한글 파일명도 같은 경로로
  취급됩니다.
- **같은 이름의 파일과 폴더는 공존할 수 없습니다.** `a` 가 파일인데 `a/b.txt` 를 올리거나, `a/` 폴더가
  있는데 파일 `a` 를 올리면 `409` 에 `details.conflicts` 로 부딪힌 경로를 알려줍니다.

### 업로드

경로는 multipart 파트 순서에 의존하지 않도록 **쿼리스트링**으로 받습니다.

```bash
curl -X POST "http://localhost:4000/api/repos/$REPO/files?path=문서/계획.txt" \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@계획.txt"
```

응답:

```json
{
  "file": { "path": "문서/계획.txt", "size": 128, "mimeType": "text/plain", "...": "" },
  "snapshotId": "snap_...",
  "unchanged": false
}
```

`file` 은 `{path, name, blobHash, size, mimeType, updatedAt}` 입니다. 내용이 기존과 완전히 같으면 새 스냅샷을 만들지 않고
`unchanged: true` 를 돌려줍니다(이때도 `201`).

- 한도(`LISTUP_MAX_UPLOAD_MB`)를 넘는 파일은 `413` 이고 **아무것도 커밋되지 않습니다.**
- 저장소 총량이 `LISTUP_MAX_REPO_MB` 를 넘게 되면 `413` 입니다. 총량은 지금 있는 파일의 합이고 이력·휴지통은 세지 않습니다.
  이미 넘겨 있어도(한도를 낮췄거나 꽉 찼을 때) **전보다 늘지 않는** 변경 — 지우기, 더 작은 파일로 바꾸기 — 은 됩니다.
  파일 수 한도(5,000개)와 커밋·제안·병합도 같은 규칙입니다.
- 업로드가 진행되는 동안 다른 커밋이 생겨도 그 커밋 위에 올라갑니다 (덮어쓰지 않음).

### 나눠 올리기 (큰 파일, 끊겨도 이어서)

한 요청 본문이 프록시 한도(Cloudflare 100MB)를 넘지 않게 **8MB 조각**으로 보냅니다. 앱과 `npm run sync` 는 늘 이 길을 씁니다.

| 메서드 | 경로 | 설명 |
| --- | --- | --- |
| POST | `/repos/:repoId/uploads` | `{name, size}` → `{upload: {id, repoId, name, size, received, chunkSize}}` (201). 최소 viewer |
| PUT | `/uploads/:uploadId?offset=N` | `Content-Type: application/octet-stream` 조각 → `{upload}` |
| GET | `/uploads/:uploadId` | 어디까지 받았는지 (`received`) → `{upload}` |
| POST | `/uploads/:uploadId/complete` | `{blob: {hash, size, mimeType, name}}` (201). 다 받기 전이거나 조각을 받는 중이면 `409` |
| DELETE | `/uploads/:uploadId` | 취소 → `{ok}`. 조각을 받는 중이면 `409` |

- `offset` 이 서버가 받은 길이와 다르면 `409` 에 `details.received` — 그 위치부터 다시 보내면 됩니다.
  받다가 끊긴 조각은 **통째로 버립니다** — `received` 는 그대로이므로 그 조각을 처음부터 다시 보냅니다.
- 조각은 한 세션에 한 번에 하나씩입니다. 겹치면 `409`, 빈 조각은 `400`, 16MB 나 남은 크기를 넘으면 `413` 입니다.
  받는 중에 **30초 동안 한 바이트도 안 오면** 서버가 그 요청을 끊고 세션을 놓습니다 — 폰이 와이파이에서 LTE 로 넘어가
  옛 연결이 열린 채로 남아도 곧 다시 보낼 수 있게. (`/files`·`/blobs` 의 multipart 도 같은 시간 뒤 끊습니다)
- 세션은 만든 사람만 쓰고, 그 저장소 멤버가 아니게 되면 `404` 입니다. 서버를 다시 켜도 이어지고,
  오래 멈춘 세션은 정리 작업(GC)이 지웁니다.
- 크기 한도는 세션을 만들 때 `size` 로 먼저 봅니다. **편집 권한이 없는 사람**(제안용)은 하루 업로드
  한도도 만들 때·조각마다·완료할 때 봅니다. 끝내지 않은 세션에 쌓인 바이트도 하루 합계에 들어갑니다.
- 열린 세션은 한 사람에 **200개**까지입니다. 꽉 차면 한 시간 넘게 쉰 것 중 가장 오래된 것을 치우고 새로 만들고,
  그런 것이 없으면 `409` 입니다.
- **complete 는 다시 불러도 됩니다.** 끝낸 뒤 10분 동안은 같은 사용자가 다시 부르면 같은 `{blob}` 을
  `201` 로 줍니다(응답을 못 받고 다시 물은 경우). 다른 사용자는 `404`, 그사이 저장소에서 빠졌으면 `404`.
  10분이 지나면 세션이 없어 `404` 입니다(`apiLevel` 6 미만 서버는 끝낸 즉시 `404`).
- 해시는 조각을 받으면서 이어 계산하므로 complete 가 큰 파일을 처음부터 다시 읽지 않습니다. 서버를 다시
  켠 뒤처럼 이어 계산이 없으면 그때만 전체를 읽습니다(결과는 같고 시간만 더 걸림).
- 서버는 `offset` 만 맞춰 보고 **내용이 같은 파일인지는 모릅니다.** 이어 보낼 세션은 클라이언트가 고릅니다.
  앱은 연결이 5분 넘게 끊겨 그만둘 때 세션을 지우지 않고 **20시간** 기억해 두었다가, 같은 서버·저장소에
  **경로·크기·고친 시각이 모두 같은** 파일을 다시 올리면 `GET` 으로 이름·크기를 확인한 뒤 `received` 부터
  이어 보냅니다(고친 시각을 모르는 파일은 늘 새 세션). 그 세션의 첫 요청이 `409`(받은 위치) 아닌 오류면
  `DELETE` 하고 새 세션을 만듭니다. `DELETE` 는 사용자가 멈췄거나 4xx 로 실패했을 때만 보냅니다.
- 완료한 blob 은 아직 저장소에 들어간 것이 아닙니다. `files/commit` 이나 변경 제안에 `blobHash` 로 담습니다.

### 여러 파일 커밋 (`files/commit`)

```json
POST /api/repos/:repoId/files/commit
{ "changes": [ { "path": "사진/1.jpg", "blobHash": "a1b2…" }, { "path": "옛날.txt", "blobHash": null } ], "message": "폴더 올리기" }
```

- 한 번에 반영하고 **스냅샷 하나**를 만듭니다. `blobHash: null` 은 삭제(없는 파일이면 `400`). 필드를 아예 빼면 `400` 입니다.
- `message` 는 200자까지. 없으면 서버가 "여러 파일 — 추가 3 · 삭제 1" 처럼 만듭니다.
- 이 저장소에 올렸거나 이력에 있는 blob 만 담을 수 있습니다. 이름 충돌 `409`, 한도 `413`/`409`.
- 본문 한도는 다른 JSON 요청(1MB)보다 큽니다(변경 5000개 × 긴 경로가 들어가는 크기, 약 9MB) — 폴더 지우기·되돌리기가 파일 수천 개를
  커밋 하나로 보냅니다. 옛 서버(1MB)에서 넘으면 `413` `payload_too_large` 이고, 앱의 폴더·파일 지우기는 그때 `DELETE` 로 지웁니다(되돌리기 없음).
- `expect`(선택, apiLevel 7): 그 경로의 지금 내용이 이 해시일 때만, `null` 이면 그 경로에 파일이 없을 때만 반영합니다.
  하나라도 어긋나면 아무것도 반영하지 않고 `409` 에 `details.stale`(어긋난 경로). 앱의 여러 개 옮기기·지우기가 옛 목록으로
  만든 커밋이 그 사이 올라온 새 버전을 되돌리거나 옮길 자리의 파일을 덮어쓰지 않게 씁니다. 옛 서버는 이 필드를 무시합니다.
- 응답 `{snapshotId, unchanged, added, updated, deleted}`. 스냅샷을 만들었으면 `201`, 바뀐 것이 없으면 `200` 에 `unchanged: true`.

### 폴더 삭제

`path` 가 폴더면 그 아래 전부가 지워지고, 지워진 경로 목록이 응답에 들어옵니다.
실제 파일 바이트는 다른 스냅샷이 참조할 수 있으므로 남습니다.

### 다운로드

`Content-Type` 은 업로더가 보낸 값이 아니라 **확장자 화이트리스트**로 정합니다.
`inline=1` 은 이미지·오디오·비디오·PDF·평문에만 적용되고, 그 외(HTML·SVG 포함)는 항상
`attachment` 로 내려갑니다.

캐시: 응답에 항상 `ETag: "<blobHash>"` 가 붙습니다. `snapshot` 없이 현재 파일을 받으면
`Cache-Control: private, no-cache` 라 브라우저가 매번 `If-None-Match` 로 확인하고(내용이 같으면
`304`), `snapshot` 을 지정하면 그 시점의 내용은 바뀌지 않으므로 `immutable` 로 오래 캐시합니다.
폴더 목록(`/files`)도 `private, no-cache` 와 약한 `ETag`(스냅샷·폴더·`recursive` 로 정해짐)를 줘, 커밋이 없었으면
서버가 목록을 만들지 않고 `304` 로 답합니다. 제안 파일(`/proposals/:id/raw`)도 `immutable` 입니다. 폴더 zip 에는 `ETag` 가 없고 `no-store` 입니다.

**이어받기.** `Accept-Ranges: bytes` 이고 단일 구간 `Range` 를 주면 `206`, 범위를 벗어나면 `416` 입니다.
`If-Range` 에 ETag 를 주면 그 사이 파일이 바뀐 경우 전체(`200`)를 줍니다.

### 다운로드 링크와 폴더 zip

`POST /repos/:repoId/download-link` 가 주는 `url`(`/api/dl?t=…`)은 **로그인 헤더 없이** 받을 수 있어,
브라우저·OS 의 다운로드 기능이 디스크로 바로 받고 이어받습니다.

- 링크는 **그 사용자·그 저장소·그 경로(·시점) 하나**에 묶이고 **10분** 뒤 만료됩니다. 받을 때 멤버인지
  다시 확인하고, 비밀번호를 바꿔 토큰 세대가 오르면 쓸 수 없습니다. 만료·위조는 `404`.
- `archive: true` 면 `path` 는 폴더(`""` 는 저장소 전체)이고 링크는 **zip** 을 흘려보냅니다. 압축하지 않고
  담으며(대부분 이미 압축된 파일이라), 크기를 미리 계산해 `Content-Length` 를 주고, 4GB 가 넘으면 ZIP64 입니다.
  zip 은 `Range` 를 받지 않아 끊기면 처음부터 다시 받습니다. 폴더에 파일이 없으면 링크를 만들 때 `404` 입니다.


### 제안용 업로드 (`/blobs`)

올린 파일은 **그 저장소에 올린 것으로 기록**되며, 제안에는 이 저장소에 올렸거나 이 저장소의
이력에 있는 blob 만 담을 수 있습니다. 사용자별로 하루(`LISTUP_MAX_STAGING_MB_PER_DAY`)를 넘으면
`413` 입니다. `/blobs` 는 편집자에게도 이 한도를 봅니다. 하루 합계에는 그 사람이 최근 24시간 동안 **어느 저장소에든**
새로 올린 것이 모두 들어갑니다 — 편집자로 직접 올린 것과 내 파일함에 올린 것, 끝내지 않은 나눠 올리기에 쌓인 것도.

---

## 초대

| 메서드 | 경로 | 최소 권한 | 설명 |
| --- | --- | --- | --- |
| POST | `/repos/:repoId/invites` | editor | `{role?, expiresInDays?, maxUses?}` → `{invite}` (201) |
| GET | `/repos/:repoId/invites` | editor | 발급 목록 → `{invites}` |
| DELETE | `/invites/:inviteId` | 발급자(지금도 editor 이상) 또는 owner | 회수 → `{ok}` |
| GET | `/invites/:code` | — (수준 5 부터 로그인 없이도) | 참여 전 미리보기 → `{invite}` |
| POST | `/invites/:code/join` | 로그인 | 참여 → `{repo, alreadyMember}` |

- `role` 은 `viewer`(기본) 또는 `editor`. **`owner` 는 줄 수 없습니다.**
- 내 파일함(`personal`)에는 초대를 만들 수 없습니다(`400`).
- 코드는 소문자·하이픈·공백을 섞어 보내도 됩니다 (`abcde-12345` → `ABCDE12345`).
- 미리보기는 저장소 이름·설명·소유자·멤버 수·파일 수, 받을 역할(`role`)과 `currentRole`(이미 멤버면 그 역할, 로그인하지 않았으면 `null`)을 줍니다.
  수준 5 부터는 로그인하지 않아도 보여 줍니다 — 초대 링크를 연 사람이 어떤 저장소인지 보고 가입하게. 수준 4 이하 서버는 401.
- 회수·만료·소진된 코드는 미리보기와 참여 모두 `409` 입니다. 이미 멤버인 사람에게는 그래도 보여 줍니다.
- 없는 코드(404)를 미리보기·참여에 여러 번 넣은 IP 는 로그인 제한과 같은 한도(`LISTUP_LOGIN_*`)로 잠시 `429` 입니다.
- 이미 멤버인 사람이 다시 참여를 호출하면 `alreadyMember: true` 를 돌려주고 **사용 횟수를
  소모하지 않습니다.**
- 초대를 만든 사람이 더 이상 그 저장소의 editor 이상 멤버가 아니면 그 초대는 쓸 수 없습니다
  (`409`). 목록의 `active` 도 `false` 입니다.

---

## 변경 제안

| 메서드 | 경로 | 최소 권한 | 설명 |
| --- | --- | --- | --- |
| GET | `/repos/:repoId/proposals?status=&limit=&before=` | viewer | 목록, 번호 큰 것부터 (아래) |
| POST | `/repos/:repoId/proposals` | **viewer** | 제안 만들기 → `{proposal}` (201) |
| GET | `/proposals/mine?limit=` | — | 내가 올린 제안, 저장소를 가로질러(아래). **수준 5** |
| GET | `/proposals/:proposalId` | viewer | 상세 + 충돌 여부 → `{proposal}`. 작성자가 열면 "새 소식"이 풀린다 |
| PATCH | `/proposals/:proposalId` | 작성자 | `{title?, description?}` → `{proposal}`. `open` 상태에서만(아니면 `409`) |
| GET | `/proposals/:proposalId/raw?path=&inline=1` | viewer | 제안에 담긴 파일 내려받기 (`Range` 지원) |
| POST | `/proposals/:proposalId/comments` | viewer | `{body}` → `{comments}` (201) — 새 의견 하나가 아니라 전체 목록 |
| POST | `/proposals/:proposalId/merge` | **editor** | 저장소에 반영 → `{proposal, snapshotId}` |
| POST | `/proposals/:proposalId/close` | 작성자 또는 editor | 닫기 → `{proposal}`. `{reason?}` 을 주면 같은 사람의 의견으로 남는다(2000자, **수준 5**). 이미 닫힌 제안이면 그대로 돌려주고(이유는 남기지 않음), 반영된 제안이면 `409` |
| POST | `/proposals/:proposalId/reopen` | 작성자 또는 editor | 다시 열기 → `{proposal}`. 닫힌 제안만(아니면 `409`) |

### 제안 목록

`{proposals: Proposal[], next: {before} | null}`. `status` 는 `open`/`merged`/`closed` 중 하나(없으면 전부).

- `limit` (최대 100) 을 주면 그만큼만 주고, 더 있을 수 있으면 `next` 에 다음 요청의 `before`(이번 마지막
  제안 번호)를 담습니다. `before=N` 은 번호가 N 보다 작은 것부터입니다. 번호는 저장소마다 1 부터 늘기만 하므로
  사이에 새 제안이 생겨도 페이지가 밀리지 않습니다.
- **`limit` 이 없으면 전부**와 `next: null` — 1.7 까지의 앱이 이렇게 부릅니다. 1.8 앱은 `limit=30` 으로 부르고,
  `apiLevel` 3 이하 서버는 `limit` 을 무시하고 전부 주며 `next` 가 없습니다(앱은 없음을 `null` 로 봅니다).
- `before` 가 숫자가 아니거나 `status` 가 셋 중 하나가 아니면 400.

### 내 제안 (`/proposals/mine`)

`{proposals: MyProposal[]}` — 지금 멤버인 저장소에서 내가 올린 제안, 최근에 바뀐 것부터(`limit` 기본 50·최대 100).
`MyProposal` 은 `Proposal` 에 `repoName` 과 `unseen` 을 더한 것입니다. `unseen` 은 내가 마지막으로 상세를 연 뒤
반영·닫혔거나 **남이** 의견을 달았으면 `true` 이고, 작성자가 `GET /proposals/:id` 를 부르면 풀립니다.

수준 5 부터 모든 `Proposal` 에 `decidedAt`(반영·닫힌 시각, 열린 제안은 `null`)과 `decidedBy`(결정한 사람)가 붙습니다.
다시 열면 둘 다 `null` 로 돌아갑니다. 수준 5 이전에 결정된 제안은 `decidedBy` 가 `null` 입니다.

### 제안 만들기

```json
POST /api/repos/:repoId/proposals
{
  "title": "3월 회의록 오타 수정",
  "description": "마지막 문단을 다듬었습니다.",
  "changes": [
    { "path": "문서/회의록.md", "blobHash": "a1b2…" },
    { "path": "문서/구버전.md", "blobHash": null }
  ]
}
```

- `blobHash` 는 먼저 올려 받은 값입니다 — 나눠 올리기의 complete 나 `POST /repos/:repoId/blobs`. 이 저장소 이력에 있던 내용이면
  다시 올리지 않아도 됩니다.
- `title` 은 120자, `description` 은 2000자까지입니다.
- `blobHash: null` 은 삭제 제안입니다. **필드를 빼도 삭제로 봅니다**(`files/commit` 은 `400`).
- **`op`(추가/수정/삭제)는 보내지 않습니다.** 서버가 현재 저장소 상태를 보고 판정합니다.
- 거부되는 경우: 없는 파일 삭제, 내용이 기존과 동일, 같은 경로 중복, 올리지 않은 blob 참조,
  **다른 저장소에 올린 blob 참조**, 제안 안에서 파일·폴더 이름이 겹침(여기까지 400), 저장소에 있는 것과 이름 충돌(409), 저장소 총량·파일 수 한도(413/409).

### 상세 응답에서 볼 것

```json
{
  "proposal": {
    "status": "open",
    "mergeable": false,
    "conflicts": ["문서/회의록.md"],
    "baseSnapshotId": "snap_...",
    "changes": [
      { "path": "…", "op": "update", "blobHash": "…", "size": 2048, "mimeType": "…", "baseBlobHash": "…", "baseSize": 1990 }
    ],
    "comments": []
  }
}
```

`baseBlobHash`/`baseSize` 는 제안 당시의 원본이므로, 리뷰 화면에서 "현재본"과 "제안본"을
나란히 내려받아 비교할 수 있습니다. 해시로 바로 받는 경로는 없습니다 — 원본은 `GET /repos/:repoId/raw?path=…&snapshot=<baseSnapshotId>`,
제안본은 `GET /proposals/:proposalId/raw?path=…` 입니다.

### 병합

```
POST /api/proposals/:proposalId/merge
```

성공하면 새 스냅샷이 만들어지고 제안은 `merged` 가 됩니다. 병합 시점에도 파일/폴더 이름 충돌,
저장소당 파일 수, 저장소 총량을 다시 검사합니다.
제안 이후 같은 파일이 저장소에서 바뀌었다면:

```json
409 { "error": { "code": "conflict", "message": "…", "details": { "conflicts": ["문서/회의록.md"] } } }
```

---

## 제한값

| 항목 | 값 |
| --- | --- |
| 파일 하나 최대 크기 | 2GB (`LISTUP_MAX_UPLOAD_MB`). multipart 업로드는 프록시 한도(Cloudflare 100MB)에도 걸립니다 |
| 나눠 올리기 조각 | 8MB (서버는 16MB 까지 받음) |
| 한 번의 여러 파일 커밋 | 5,000 |
| 다운로드 링크 수명 | 10분 |
| 재설정 코드 수명 | 30분, 한 번 |
| 저장소 총량 | 10GB (`LISTUP_MAX_REPO_MB`) |
| 사용자별 하루 제안용 업로드 | 1GB (`LISTUP_MAX_STAGING_MB_PER_DAY`) |
| 저장소당 파일 수 | 5,000 |
| 한 제안의 변경 수 | 200 |
| 경로 길이 / 깊이 | 512자 / 24단계, 이름 하나는 255자 |
| 이름 (사용자·저장소) / 저장소 설명 | 80자 / 500자 |
| 제안 제목 / 설명 | 120자 / 2,000자 |
| 커밋 설명 (`message`) | 200자 |
| 비밀번호 | 8~200자 |
| JSON 본문 | 1MB (`files/commit` 은 약 9MB) |
| 초대 만료 | 최대 365일 |
| 초대 사용 횟수 | 최대 10,000 |
| 댓글 길이 | 2,000자 |
| 메모 | 4,000자, 한 사람에 200개 |
