import type { AppContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type { StagedBlob, StoredBlob } from '../lib/storage.ts';

/**
 * 받은 파일을 기록과 **한 번에** 확정한다. `record` 가 검사와 행 쓰기를 하고, 마지막에 파일을 자리에 놓는다.
 *
 * 왜 IMMEDIATE 인가: 파일을 놓는 것과 지우는 것(services/gc.ts)이 모두 SQLite 의 쓰기 잠금 안에서 일어나야, 같은 내용을
 * 동시에 올리는 요청·돌고 있는 GC·다른 프로세스의 `npm run gc` 와 어떻게 겹쳐도 "행은 있는데 파일이 없는" 상태가 안 생긴다.
 * 거절되면 파일은 자리에 놓인 적이 없으므로 지울 것도 없다 — 임시 파일은 부른 쪽이 `discard` 한다.
 */
export function recordBlob<T>({ db, blobs }: AppContext, staged: StagedBlob, record: () => T): T {
  try {
    return db
      .transaction(() => {
        const result = record();
        blobs.place(staged);
        return result;
      })
      .immediate();
  } catch (err) {
    blobs.unplace(staged);
    throw err;
  }
}

/**
 * blob 과 "이 저장소에 올렸다"는 기록. 이미 있던 blob 이면 created_at 을 새로 찍어 GC 유예를 다시 시작한다.
 * (repo_blobs 는 하루 업로드 한도 계산에 쓰므로 처음 올린 시각 그대로)
 */
export function insertBlobRows(
  db: Db,
  blob: StoredBlob,
  { repoId, userId, mimeType, now }: { repoId: string; userId: string; mimeType: string; now: number },
): void {
  db.prepare(
    `INSERT INTO blobs (hash, size, mime_type, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(hash) DO UPDATE SET created_at = excluded.created_at`,
  ).run(blob.hash, blob.size, mimeType, now);
  db.prepare(`INSERT OR IGNORE INTO repo_blobs (repo_id, hash, uploaded_by, created_at) VALUES (?, ?, ?, ?)`).run(
    repoId,
    blob.hash,
    userId,
    now,
  );
}
