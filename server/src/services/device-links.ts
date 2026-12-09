import { createHash, randomBytes } from 'node:crypto';
import { DEVICE_LINK_TTL_MS, type DeviceLinkIssued, type DeviceLinkStatus } from '@listup/shared';
import type { Db } from '../db/index.ts';
import { newId } from '../lib/ids.ts';

/**
 * 기기 연결 코드 (API_LEVEL 8).
 *
 * 로그인한 기기(PC)가 코드를 만들어 QR 로 보여 주고, 다른 기기(폰)가 그 코드로 같은 계정의 토큰을 받는다 —
 * 폰에서 주소·아이디·비밀번호를 치지 않게. 코드가 곧 로그인이라:
 * - 원문은 만든 응답에만 있고 DB 에는 SHA-256 만 둔다(DB·백업이 새도 코드는 못 쓴다).
 * - 256비트 무작위라 맞힐 수 없고, 수명이 짧고(DEVICE_LINK_TTL_MS), 한 번만 쓴다.
 * - 새로 만들면 앞의 것은 못 쓴다 — 화면에 떠 있는 QR 하나만 살아 있다.
 */

/** 만료된 코드를 이만큼 더 둔다 — 만든 기기가 "만료됨"을 물어볼 시간. 그 뒤에는 GC 가 지운다. */
const EXPIRED_KEEP_MS = 10 * 60 * 1000;

/** 코드 원문의 모양(32바이트 base64url = 43자). 모양이 아니면 해시도 하지 않는다. */
const CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

interface DeviceLinkRow {
  id: string;
  user_id: string;
  expires_at: number;
  used_at: number | null;
}

function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

/** 새 코드를 만든다. 이 사람이 아직 쓰지 않은 앞의 코드는 지운다 — 가장 새 코드만 된다. */
export function issueDeviceLink(db: Db, userId: string, now: number = Date.now()): DeviceLinkIssued {
  const id = newId('dl');
  const code = randomBytes(32).toString('base64url');
  const expiresAt = now + DEVICE_LINK_TTL_MS;
  db.transaction(() => {
    // 쓴 것은 남긴다 — 만든 기기가 "연결됨"을 아직 물어보는 중일 수 있다(GC 가 지운다).
    db.prepare(`DELETE FROM device_links WHERE user_id = ? AND used_at IS NULL`).run(userId);
    db.prepare(
      `INSERT INTO device_links (id, user_id, code_hash, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, NULL, ?)`,
    ).run(id, userId, hashCode(code), expiresAt, now);
  })();
  return { id, code, expiresAt };
}

/** 만든 사람이 묻는 상태. 남의 것·없는 것은 null (라우트가 404 로 숨긴다). */
export function deviceLinkStatus(
  db: Db,
  id: string,
  userId: string,
  now: number = Date.now(),
): DeviceLinkStatus | null {
  const row = db
    .prepare<[string, string], DeviceLinkRow>(
      `SELECT id, user_id, expires_at, used_at FROM device_links WHERE id = ? AND user_id = ?`,
    )
    .get(id, userId);
  if (!row) return null;
  // 쓴 것이 만료보다 먼저다 — 연결된 뒤 시간이 지나도 "연결됨"으로 보여야 한다.
  const status = row.used_at !== null ? 'used' : row.expires_at <= now ? 'expired' : 'pending';
  return { status, expiresAt: row.expires_at };
}

/**
 * 코드를 쓴다. 맞으면 그 사람의 id, 아니면(없음·이미 씀·만료·모양 아님) null — 이유는 구분해 주지 않는다.
 * 검사와 소비가 UPDATE 한 문장이라, 같은 코드를 동시에 두 번 보내도 한쪽만 된다.
 */
export function consumeDeviceLink(db: Db, code: unknown, now: number = Date.now()): string | null {
  if (typeof code !== 'string' || !CODE_PATTERN.test(code)) return null;
  const hash = hashCode(code);
  const result = db
    .prepare(`UPDATE device_links SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?`)
    .run(now, hash, now);
  if (result.changes !== 1) return null;
  return db.prepare<[string], { user_id: string }>(`SELECT user_id FROM device_links WHERE code_hash = ?`).get(hash)!
    .user_id;
}

/** 만료된 지 오래된 코드를 지운다 (GC). 지운 수를 돌려준다. */
export function sweepDeviceLinks(db: Db, now: number = Date.now()): number {
  return db.prepare(`DELETE FROM device_links WHERE expires_at < ?`).run(now - EXPIRED_KEEP_MS).changes;
}
