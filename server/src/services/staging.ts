import type { Config } from '../config.ts';
import type { Db } from '../db/index.ts';
import { tooLarge, type ApiError } from '../lib/errors.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 이 사용자가 최근 24시간 동안 올린 총량 — 하루 업로드 한도(LISTUP_MAX_STAGING_MB_PER_DAY)가 보는 값.
 * 끝내지 않은 나눠 올리기에 쌓인 바이트도 센다. 끝낸 것만 세면 세션을 여러 개 열어 두고 채우는 것으로 디스크를
 * 한도 없이 쓸 수 있다. 하루 넘게 멈춘 세션은
 * 빼 준다 — GC 를 꺼 둔 서버에서 버린 세션 하나 때문에 영영 못 올리지 않게. `exceptSession` 은 지금 끝내는 세션(그 크기는 부른 쪽이 따로 더한다).
 */
export function stagedBytes(db: Db, userId: string, now: number, exceptSession = ''): number {
  const done = db
    .prepare<[string, number], { total: number }>(
      `SELECT COALESCE(SUM(b.size), 0) AS total
         FROM repo_blobs rb JOIN blobs b ON b.hash = rb.hash
        WHERE rb.uploaded_by = ? AND rb.created_at > ?`,
    )
    .get(userId, now - DAY_MS)!.total;
  const open = db
    .prepare<[string, string, number], { total: number }>(
      `SELECT COALESCE(SUM(received), 0) AS total FROM upload_sessions WHERE user_id = ? AND id <> ? AND updated_at > ?`,
    )
    .get(userId, exceptSession, now - DAY_MS)!.total;
  return done + open;
}

export function stagingQuotaError(config: Config): ApiError {
  return tooLarge(`하루 업로드 한도(${Math.floor(config.maxStagingBytesPerDay / 1024 / 1024)}MB)를 넘었습니다.`);
}
