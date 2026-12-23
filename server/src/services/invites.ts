import type { Role } from '@listup/shared';
import { hasRole, parseInviteCode } from '@listup/shared';
import type { Config } from '../config.ts';
import type { Db } from '../db/index.ts';
import { ApiError, badRequest, conflict, notFound, tooManyRequests } from '../lib/errors.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { recordEvent } from './events.ts';

export interface InviteRow {
  id: string;
  repo_id: string;
  code: string;
  role: Exclude<Role, 'owner'>;
  created_by: string;
  created_at: number;
  expires_at: number | null;
  max_uses: number | null;
  use_count: number;
  revoked_at: number | null;
}

/** 초대 행 + 발급자의 현재 역할. 발급자가 추방·강등됐으면 초대는 더 이상 쓸 수 없다. */
export type InviteView = InviteRow & { creator_role: Role | null };

export const INVITE_VIEW_SELECT = `
  SELECT i.*, m.role AS creator_role
    FROM invites i
    LEFT JOIN repo_members m ON m.repo_id = i.repo_id AND m.user_id = i.created_by`;

export function creatorCanInvite(row: InviteView): boolean {
  return hasRole(row.creator_role, 'editor');
}

/** 코드 문자열을 검증하고 초대를 찾는다. 사용 가능 여부는 보지 않는다. */
export function lookupInvite(db: Db, rawCode: string): InviteView {
  const code = parseInviteCode(rawCode);
  if (!code) throw badRequest('초대 코드 형식이 올바르지 않습니다.');

  const row = db.prepare<[string], InviteView>(`${INVITE_VIEW_SELECT} WHERE i.code = ?`).get(code);
  if (!row) throw notFound('초대 코드를 찾을 수 없습니다.');
  return row;
}

/** 지금 이 코드로 새로 참여(또는 초대받은 사람만 받는 서버에 가입)할 수 있는지. 이미 멤버인 경우에는 부르지 않는다. */
export function assertUsable(row: InviteView): void {
  const now = Date.now();
  if (row.revoked_at !== null) throw conflict('회수된 초대 코드입니다.');
  // 추방·강등 시 초대를 회수하지만, 그 전에 만들어진 데이터나 다른 경로를 대비해 사용 시점에도 확인한다.
  if (!creatorCanInvite(row)) throw conflict('초대를 만든 사람이 더 이상 초대 권한이 없습니다.');
  if (row.expires_at !== null && row.expires_at <= now) throw conflict('만료된 초대 코드입니다.');
  if (row.max_uses !== null && row.use_count >= row.max_uses) {
    throw conflict('사용 횟수를 모두 쓴 초대 코드입니다.');
  }
}

/**
 * 초대를 한 번 쓰고 그 저장소의 멤버로 넣는다. `assertUsable` 뒤에, 트랜잭션 안에서 부른다 — 참여와, 초대받은 사람만 받는
 * 서버의 가입이 같이 쓴다.
 */
export function joinWithInvite(db: Db, row: InviteRow, userId: string, now: number = Date.now()): void {
  // 동시에 여러 명이 마지막 한 자리를 쓰는 경우를 막기 위해
  // use_count 조건을 UPDATE 문 자체에 넣는다.
  const result = db
    .prepare(
      `UPDATE invites SET use_count = use_count + 1
        WHERE id = ?
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > ?)
          AND (max_uses IS NULL OR use_count < max_uses)`,
    )
    .run(row.id, now);
  if (result.changes === 0) throw conflict('사용할 수 없는 초대 코드입니다.');

  db.prepare(`INSERT INTO repo_members (repo_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)`).run(
    row.repo_id,
    userId,
    row.role,
    now,
  );
  recordEvent(db, row.repo_id, { kind: 'member_joined', actorId: userId, role: row.role, inviteId: row.id }, now);
}

/**
 * 밖에서 받은 초대 코드 찾기 + 대입 제한. 미리보기·참여·가입이 **하나를 같이** 쓴다 — 따로 세면 한쪽이 막혀도 다른
 * 쪽으로 계속 넣어 볼 수 있다. 미리보기와 가입은 로그인 없이도 열리므로, 없는 코드를 여러 번 넣는 IP 는 로그인
 * 제한과 같은 한도로 막는다. (10자·31글자라 무작위로 맞힐 수는 없지만, 코드로 열리는 문을 아무 제한 없이 두지 않는다)
 */
export class InviteCodes {
  private readonly limiter: RateLimiter;

  constructor(
    private readonly db: Db,
    config: Config,
  ) {
    this.limiter = new RateLimiter({
      limit: config.loginFailureLimit,
      windowMs: config.loginFailureWindowMs,
      blockMs: config.loginBlockMs,
    });
  }

  lookup(req: { ip: string }, rawCode: string): InviteView {
    const key = `ip:${req.ip || 'unknown'}`;
    const verdict = this.limiter.check(key);
    if (!verdict.allowed) {
      throw tooManyRequests(`초대 코드를 너무 많이 틀렸습니다. ${verdict.retryAfterSeconds}초 뒤에 다시 시도해 주세요.`, {
        retryAfterSeconds: verdict.retryAfterSeconds,
      });
    }
    try {
      return lookupInvite(this.db, rawCode);
    } catch (err) {
      if (err instanceof ApiError && err.statusCode === 404) this.limiter.fail(key);
      throw err;
    }
  }
}
