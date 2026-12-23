/**
 * 참조되지 않는 blob 정리.
 *
 * blob 은 콘텐츠 주소라 여러 저장소·스냅샷이 같은 바이트를 공유한다. 그래서 파일을 지우거나
 * 저장소를 지워도 blob 자체는 그 자리에 남는다. 어디에서도 참조하지 않게 된 것만 골라 지운다.
 *
 * 참조하는 곳 — `repo_files`(지금 목록), `snapshot_changes`(저장소 이력, 앞뒤 값 모두),
 * `proposal_changes`(제안).
 * `repo_blobs` 는 "어느 저장소로 올라왔는지"를 적어 둔 것이라 참조로 치지 않는다.
 *
 * **갓 올라온 것은 건드리지 않는다.** 제안용으로 올린 blob 은 제안을 만들기 전까지 아무 데서도
 * 참조되지 않으므로, 올리는 도중에 지워지지 않도록 `minAgeMs` 만큼 유예를 둔다.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { sweepDeviceLinks } from './device-links.ts';
import type { AppContext } from '../context.ts';

export interface GcResult {
  /** 지운 blob 개수. */
  removed: number;
  /** 회수한 바이트. */
  freedBytes: number;
  /** DB 에 기록이 없는데 디스크에 남아 있던 파일 수 (이전 GC 가 중간에 끊긴 흔적). */
  orphanFiles: number;
  /** 지우려다 실패한 것 (다음 번에 다시 시도한다). */
  failed: number;
  /** 오래 멈춰 치운 나눠 올리기 세션 수. */
  staleUploads: number;
}

interface BlobRow {
  hash: string;
  size: number;
}

/** 어디에서도 참조하지 않는 blob — `b` 는 blobs. */
const UNREFERENCED = `
      NOT EXISTS (SELECT 1 FROM repo_files f WHERE f.blob_hash = b.hash)
  AND NOT EXISTS (SELECT 1 FROM snapshot_changes s WHERE s.blob_hash = b.hash)
  AND NOT EXISTS (SELECT 1 FROM snapshot_changes s WHERE s.prev_blob_hash = b.hash)
  AND NOT EXISTS (SELECT 1 FROM proposal_changes c WHERE c.blob_hash = b.hash)`;

/** 트랜잭션 하나에서 지우는 수. 쓰기 잠금과 이벤트 루프를 오래 잡지 않게 나눈다. */
const BATCH = 50;
/** 큰 파일은 지우는 데도 시간이 걸린다(1GB 에 0.2초쯤) — 한 번에 이만큼까지만. 이보다 큰 파일은 하나씩. */
const BATCH_BYTES = 256 * 1024 * 1024;

/** 개수·바이트 한도로 나눈다. */
export function* batches(rows: BlobRow[], maxCount = BATCH, maxBytes = BATCH_BYTES): Generator<BlobRow[]> {
  let batch: BlobRow[] = [];
  let bytes = 0;
  for (const row of rows) {
    if (batch.length > 0 && (batch.length >= maxCount || bytes + row.size > maxBytes)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(row);
    bytes += row.size;
  }
  if (batch.length > 0) yield batch;
}

/**
 * 한 번 정리한다. 서버가 돌고 있는 중에(다른 프로세스에서도) 불러도 된다 — 지우기 직전에 쓰기 잠금 안에서
 * 다시 확인하고, 올리는 쪽도 같은 잠금 안에서 파일을 놓는다(services/blobs.ts).
 */
export async function collectGarbage(ctx: AppContext, minAgeMs: number): Promise<GcResult> {
  const { db } = ctx;
  const cutoff = Date.now() - minAgeMs;
  const result: GcResult = { removed: 0, freedBytes: 0, orphanFiles: 0, failed: 0, staleUploads: 0 };
  result.staleUploads = await sweepUploadSessions(ctx, cutoff);
  // 로그아웃한 토큰은 그 토큰이 만료되면 적어 둘 이유가 없다.
  db.prepare(`DELETE FROM revoked_tokens WHERE expires_at <= ?`).run(Date.now());
  // 기기 연결 코드는 2분이면 만료된다 — 만든 기기가 결과를 물어볼 시간(10분)만 두고 지운다.
  sweepDeviceLinks(db);

  const candidates = db
    .prepare<[number], BlobRow>(`SELECT b.hash, b.size FROM blobs b WHERE b.created_at < ? AND ${UNREFERENCED}`)
    .all(cutoff);

  for (const batch of batches(candidates)) {
    // DB 를 먼저 정리한다. 파일을 먼저 지우면 그 사이 실패했을 때 "행은 있는데 파일이 없는"
    // 상태가 되어 다운로드가 깨진다. 반대 순서라면 최악이라도 고아 파일이 남고, 아래 2단계가 줍는다.
    const dropped = dropUnreferenced(ctx, batch, cutoff);
    await setImmediate();
    const { removed, failed } = unlinkUnrecorded(ctx, dropped);
    result.failed += failed;
    for (const row of removed) {
      result.removed += 1;
      result.freedBytes += row.size;
    }
    await setImmediate();
  }

  result.orphanFiles = await sweepOrphanFiles(ctx, cutoff);
  return result;
}

/** 아직도 참조가 없고 오래된 것만 기록을 지우고, 지운 것을 돌려준다. 고른 뒤에 다시 올라왔거나 제안·커밋에 담겼을 수 있다. */
export function dropUnreferenced({ db }: AppContext, rows: BlobRow[], cutoff: number): BlobRow[] {
  const still = db.prepare<[string, number], { ok: number }>(
    `SELECT 1 AS ok FROM blobs b WHERE b.hash = ? AND b.created_at < ? AND ${UNREFERENCED}`,
  );
  const dropRefs = db.prepare(`DELETE FROM repo_blobs WHERE hash = ?`);
  const dropBlob = db.prepare(`DELETE FROM blobs WHERE hash = ?`);
  return db
    .transaction(() =>
      rows.filter((row) => {
        if (!still.get(row.hash, cutoff)) return false;
        dropRefs.run(row.hash);
        dropBlob.run(row.hash);
        return true;
      }),
    )
    .immediate();
}

/** 기록이 없는 blob 의 파일을 지운다. 기록을 지운 사이 같은 내용이 다시 올라왔으면(행이 되살아났으면) 남긴다. */
export function unlinkUnrecorded<T extends { hash: string }>(
  { db, blobs }: AppContext,
  rows: T[],
): { removed: T[]; failed: number } {
  if (rows.length === 0) return { removed: [], failed: 0 };
  const recorded = db.prepare<[string], { ok: number }>(`SELECT 1 AS ok FROM blobs WHERE hash = ?`);
  return db
    .transaction(() => {
      let failed = 0;
      const removed = rows.filter((row) => {
        if (recorded.get(row.hash)) return false;
        try {
          blobs.removeSync(row.hash);
          return true;
        } catch {
          // 기록은 이미 없으므로 고아 파일 정리가 다음 번에 줍는다.
          failed += 1;
          return false;
        }
      });
      return { removed, failed };
    })
    .immediate();
}

/**
 * 오래 멈춘 나눠 올리기 세션을 치운다 — 앱이 올리다 말고 사라진 경우. 유예 시간(cutoff) 동안 조각이
 * 한 번도 오지 않은 세션과, 기록 없이 남은 세션 파일(저장소가 지워져 기록만 사라진 경우)을 지운다.
 */
async function sweepUploadSessions(ctx: AppContext, cutoff: number): Promise<number> {
  const stale = ctx.db
    .prepare<[number], { id: string }>(`SELECT id FROM upload_sessions WHERE updated_at < ?`)
    .all(cutoff);
  // 고른 뒤에 조각이 다시 오기 시작했을 수 있으므로 시각을 한 번 더 본다.
  const drop = ctx.db.prepare(`DELETE FROM upload_sessions WHERE id = ? AND updated_at < ?`);
  let removed = 0;
  for (const { id } of stale) {
    if (drop.run(id, cutoff).changes === 0) continue;
    await ctx.blobs.removeSession(id);
    removed += 1;
  }
  const live = ctx.db.prepare<[string], { ok: number }>(`SELECT 1 AS ok FROM upload_sessions WHERE id = ?`);
  const tmp = path.join(ctx.config.blobDir, 'tmp');
  for (const entry of await readDirSafe(tmp)) {
    if (!entry.isFile() || !entry.name.startsWith('session_')) continue;
    const id = entry.name.slice('session_'.length);
    if (live.get(id)) continue;
    try {
      if ((await fsp.stat(path.join(tmp, entry.name))).mtimeMs >= cutoff) continue;
      // removeSession 으로 지워 BlobStore 가 이 세션에 들고 있던 이어 계산 해시도 같이 놓게 한다.
      await ctx.blobs.removeSession(id);
    } catch {
      // 방금 완료돼 옮겨 갔을 수 있다.
    }
  }
  return removed;
}

/**
 * DB 에 없는 blob 파일을 지운다. GC 가 파일 삭제 도중 끊겼거나, 파일을 놓은 뒤 커밋이 실패한
 * 경우에 남는다. 임시 파일(`tmp/`)은 BlobStore 가 따로 정리한다.
 * 폴더가 6만 개까지 늘 수 있으므로 하나씩 비동기로 훑는다 — 그동안 요청을 받을 수 있게.
 */
async function sweepOrphanFiles(ctx: AppContext, cutoff: number): Promise<number> {
  const root = ctx.config.blobDir;
  const recorded = ctx.db.prepare<[string], { ok: number }>(`SELECT 1 AS ok FROM blobs WHERE hash = ?`);

  let removed = 0;
  for (const first of await readDirSafe(root)) {
    if (first.name === 'tmp' || !first.isDirectory()) continue;
    for (const second of await readDirSafe(path.join(root, first.name))) {
      if (!second.isDirectory()) continue;
      const dir = path.join(root, first.name, second.name);
      const orphans = (await readDirSafe(dir)).filter((entry) => entry.isFile() && !recorded.get(entry.name));
      if (orphans.length === 0) continue;
      // 훑는 사이 그 내용이 올라왔을 수 있다 — 지우는 순간에 쓰기 잠금 안에서 다시 본다.
      // 큰 고아 파일이 이어져도 요청이 끼어들 틈을 준다.
      await setImmediate();
      removed += ctx.db
        .transaction(() => {
          let count = 0;
          for (const { name } of orphans) {
            if (recorded.get(name)) continue;
            const filePath = path.join(dir, name);
            try {
              if (fs.statSync(filePath).mtimeMs >= cutoff) continue;
              fs.rmSync(filePath, { force: true });
              count += 1;
            } catch {
              // 다른 GC 가 방금 지웠을 수 있다 — 다음 번에 다시 본다.
            }
          }
          return count;
        })
        .immediate();
    }
  }
  return removed;
}

async function readDirSafe(dir: string): Promise<fs.Dirent[]> {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * 주기적으로 GC 를 돈다. 멈추는 함수를 돌려준다.
 * 간격이나 유예 시간이 0 이면 아무것도 하지 않는다 (테스트·수동 운영).
 */
export function scheduleGc(
  ctx: AppContext,
  log: (result: GcResult) => void,
  onError: (err: unknown) => void,
): () => void {
  const { gcIntervalMs, gcMinAgeMs } = ctx.config;
  if (gcIntervalMs <= 0 || gcMinAgeMs <= 0) return () => {};

  const timer = setInterval(() => {
    collectGarbage(ctx, gcMinAgeMs).then(log, onError);
  }, gcIntervalMs);
  // GC 때문에 프로세스가 살아 있을 이유는 없다.
  timer.unref?.();
  return () => clearInterval(timer);
}
