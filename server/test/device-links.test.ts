import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { DEVICE_LINK_TTL_MS, type DeviceLinkIssued } from '@listup/shared';
import { collectGarbage } from '../src/services/gc.ts';
import { auth, createHarness, signup, type Harness, type Session } from './helpers.ts';

const FAIL_MESSAGE = '연결 코드가 올바르지 않거나 만료됐습니다. 연결할 기기에서 QR 을 새로 만들어 주세요.';

async function issue(h: Harness, session: Session): Promise<DeviceLinkIssued> {
  const res = await h.app.inject({ method: 'POST', url: '/api/auth/device-links', headers: auth(session) });
  assert.equal(res.statusCode, 201, res.body);
  return res.json() as DeviceLinkIssued;
}

const redeem = (h: Harness, payload: unknown) =>
  h.app.inject({ method: 'POST', url: '/api/auth/device-links/redeem', payload: payload as Record<string, unknown> });
const status = (h: Harness, session: Session, id: string) =>
  h.app.inject({ method: 'GET', url: `/api/auth/device-links/${id}`, headers: auth(session) });
const me = (h: Harness, token: string) =>
  h.app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${token}` } });

function assertRejected(res: { statusCode: number; body: string; json(): unknown }): void {
  assert.equal(res.statusCode, 400, res.body);
  assert.deepEqual((res.json() as { error: { code: string; message: string } }).error, {
    code: 'bad_request',
    message: FAIL_MESSAGE,
  });
}

describe('기기 연결 — 코드로 다른 기기가 같은 계정에 들어온다', () => {
  let h: Harness;

  before(async () => {
    // 기능 시험은 실패가 쌓여도 막히지 않게 넉넉히. 제한은 아래 describe 에서 따로 본다.
    h = await createHarness({ loginFailureLimit: 1000 });
  });
  after(async () => {
    await h.close();
  });

  it('로그인해야 만들 수 있다', async () => {
    const res = await h.app.inject({ method: 'POST', url: '/api/auth/device-links' });
    assert.equal(res.statusCode, 401);
  });

  it('만든 코드로 같은 사람의 토큰을 받는다 — 원문은 응답에만, DB 에는 해시만', async () => {
    const pc = await signup(h.app, '피시');
    const before = Date.now();
    const link = await issue(h, pc);
    assert.match(link.code, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(link.expiresAt >= before + DEVICE_LINK_TTL_MS && link.expiresAt <= Date.now() + DEVICE_LINK_TTL_MS);

    const rows = h.ctx.db.prepare(`SELECT * FROM device_links WHERE user_id = ?`).all(pc.userId) as {
      id: string;
      code_hash: string;
    }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, link.id);
    assert.equal(rows[0].code_hash, createHash('sha256').update(link.code).digest('hex'));
    assert.ok(!JSON.stringify(rows).includes(link.code));

    const res = await redeem(h, { code: link.code });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as { token: string; user: { id: string; email: string; displayName: string } };
    assert.equal(body.user.id, pc.userId);
    assert.equal(body.user.email, pc.email);
    assert.notEqual(body.token, pc.token);

    const who = await me(h, body.token);
    assert.equal(who.statusCode, 200);
    assert.equal((who.json() as { user: { id: string } }).user.id, pc.userId);
  });

  it('한 번만 쓴다 — 두 번째는 같은 문구로 거절', async () => {
    const pc = await signup(h.app, '한번');
    const link = await issue(h, pc);
    assert.equal((await redeem(h, { code: link.code })).statusCode, 200);
    assertRejected(await redeem(h, { code: link.code }));
  });

  it('새로 만들면 앞의 코드는 못 쓴다', async () => {
    const pc = await signup(h.app, '새코드');
    const first = await issue(h, pc);
    const second = await issue(h, pc);
    assert.notEqual(first.code, second.code);
    assertRejected(await redeem(h, { code: first.code }));
    // 앞의 것은 없어졌으므로 상태도 404.
    assert.equal((await status(h, pc, first.id)).statusCode, 404);
    assert.equal((await redeem(h, { code: second.code })).statusCode, 200);
  });

  it('남의 코드를 새로 만들어도 내 코드는 그대로다', async () => {
    const a = await signup(h.app, '가');
    const b = await signup(h.app, '나');
    const linkA = await issue(h, a);
    await issue(h, b);
    const res = await redeem(h, { code: linkA.code });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal((res.json() as { user: { id: string } }).user.id, a.userId);
  });

  it('만료된 코드는 거절하고 상태는 expired', async () => {
    const pc = await signup(h.app, '만료');
    const link = await issue(h, pc);
    h.ctx.db.prepare(`UPDATE device_links SET expires_at = ? WHERE id = ?`).run(Date.now() - 1, link.id);
    assertRejected(await redeem(h, { code: link.code }));
    const res = await status(h, pc, link.id);
    assert.equal(res.statusCode, 200);
    assert.equal((res.json() as { status: string }).status, 'expired');
    // 거절된 시도가 코드를 쓴 것으로 만들지 않는다.
    const row = h.ctx.db.prepare(`SELECT used_at FROM device_links WHERE id = ?`).get(link.id) as { used_at: number | null };
    assert.equal(row.used_at, null);
  });

  it('없는 코드·모양이 아닌 값·빈 본문은 모두 같은 400', async () => {
    assertRejected(await redeem(h, { code: 'A'.repeat(43) }));
    assertRejected(await redeem(h, { code: 'short' }));
    assertRejected(await redeem(h, { code: 12345 }));
    assertRejected(await redeem(h, { code: null }));
    assertRejected(await redeem(h, {}));
  });

  it('상태: pending → used (만료 시각이 지나도 used), 남의 것·없는 것은 404', async () => {
    const pc = await signup(h.app, '상태');
    const other = await signup(h.app, '남');
    const link = await issue(h, pc);

    const pending = await status(h, pc, link.id);
    assert.equal(pending.statusCode, 200);
    assert.deepEqual(pending.json(), { status: 'pending', expiresAt: link.expiresAt });

    const foreign = await status(h, other, link.id);
    assert.equal(foreign.statusCode, 404);
    assert.equal((foreign.json() as { error: { code: string } }).error.code, 'not_found');
    assert.equal((await status(h, pc, 'dl_nope')).statusCode, 404);
    assert.equal((await h.app.inject({ method: 'GET', url: `/api/auth/device-links/${link.id}` })).statusCode, 401);

    assert.equal((await redeem(h, { code: link.code })).statusCode, 200);
    assert.deepEqual((await status(h, pc, link.id)).json(), { status: 'used', expiresAt: link.expiresAt });

    h.ctx.db.prepare(`UPDATE device_links SET expires_at = ? WHERE id = ?`).run(Date.now() - 1, link.id);
    assert.equal(((await status(h, pc, link.id)).json() as { status: string }).status, 'used');
  });

  it('쓴 코드는 새 코드를 만들어도 남는다 — 만든 기기가 "연결됨"을 계속 볼 수 있다', async () => {
    const pc = await signup(h.app, '남김');
    const link = await issue(h, pc);
    assert.equal((await redeem(h, { code: link.code })).statusCode, 200);
    await issue(h, pc);
    assert.equal(((await status(h, pc, link.id)).json() as { status: string }).status, 'used');
  });

  it('코드로 받은 토큰도 「다른 기기 모두 로그아웃」으로 끊긴다', async () => {
    const pc = await signup(h.app, '끊기');
    const link = await issue(h, pc);
    const phone = (await redeem(h, { code: link.code })).json() as { token: string };
    assert.equal((await me(h, phone.token)).statusCode, 200);

    const res = await h.app.inject({ method: 'POST', url: '/api/auth/logout-others', headers: auth(pc) });
    assert.equal(res.statusCode, 200, res.body);
    const next = (res.json() as { token: string }).token;
    assert.equal((await me(h, phone.token)).statusCode, 401);
    assert.equal((await me(h, next)).statusCode, 200);
  });

  it('세대가 올라간 뒤에 쓴 코드는 새 세대의 토큰을 준다', async () => {
    const pc = await signup(h.app, '세대');
    const link = await issue(h, pc);
    const res = await h.app.inject({ method: 'POST', url: '/api/auth/logout-others', headers: auth(pc) });
    assert.equal(res.statusCode, 200);
    const phone = (await redeem(h, { code: link.code })).json() as { token: string };
    assert.equal((await me(h, phone.token)).statusCode, 200);
  });

  it('같은 코드를 동시에 여러 번 보내도 하나만 된다', async () => {
    const pc = await signup(h.app, '동시');
    const link = await issue(h, pc);
    const results = await Promise.all(Array.from({ length: 8 }, () => redeem(h, { code: link.code })));
    const codes = results.map((r) => r.statusCode);
    assert.equal(codes.filter((c) => c === 200).length, 1, JSON.stringify(codes));
    assert.equal(codes.filter((c) => c === 400).length, 7, JSON.stringify(codes));
  });

  it('GC 는 만료된 지 10분이 넘은 코드만 지운다', async () => {
    const pc = await signup(h.app, '청소');
    const old = await issue(h, pc);
    assert.equal((await redeem(h, { code: old.code })).statusCode, 200); // 쓴 것이라 다음 발급에도 남는다
    const recent = await issue(h, pc);
    const now = Date.now();
    h.ctx.db.prepare(`UPDATE device_links SET expires_at = ? WHERE id = ?`).run(now - 11 * 60 * 1000, old.id);
    h.ctx.db.prepare(`UPDATE device_links SET expires_at = ? WHERE id = ?`).run(now - 60 * 1000, recent.id);

    await collectGarbage(h.ctx, 0);
    const left = (h.ctx.db.prepare(`SELECT id FROM device_links WHERE user_id = ?`).all(pc.userId) as { id: string }[]).map(
      (r) => r.id,
    );
    assert.deepEqual(left, [recent.id]);
  });
});

describe('기기 연결 — 코드 대입 제한', () => {
  let h: Harness;

  before(async () => {
    h = await createHarness({ loginFailureLimit: 3 });
  });
  after(async () => {
    await h.close();
  });

  it('틀린 코드를 한도만큼 넣으면 429 — 그 뒤에는 맞는 코드도 막힌다', async () => {
    const pc = await signup(h.app, '제한');
    const link = await issue(h, pc);
    for (let i = 0; i < 3; i += 1) {
      assertRejected(await redeem(h, { code: 'B'.repeat(43) }));
    }
    const blocked = await redeem(h, { code: 'B'.repeat(43) });
    assert.equal(blocked.statusCode, 429, blocked.body);
    assert.equal((blocked.json() as { error: { code: string } }).error.code, 'too_many_requests');

    const good = await redeem(h, { code: link.code });
    assert.equal(good.statusCode, 429);
    // 막힌 시도가 코드를 쓰지 않았다.
    const row = h.ctx.db.prepare(`SELECT used_at FROM device_links WHERE id = ?`).get(link.id) as { used_at: number | null };
    assert.equal(row.used_at, null);
  });
});

describe('기기 연결 — 성공은 실패 횟수를 지운다', () => {
  let h: Harness;

  before(async () => {
    h = await createHarness({ loginFailureLimit: 3 });
  });
  after(async () => {
    await h.close();
  });

  it('틀린 뒤 맞으면 다시 처음부터 센다', async () => {
    const pc = await signup(h.app, '지움');
    for (let round = 0; round < 3; round += 1) {
      assertRejected(await redeem(h, { code: 'C'.repeat(43) }));
      assertRejected(await redeem(h, { code: 'C'.repeat(43) }));
      const link = await issue(h, pc);
      assert.equal((await redeem(h, { code: link.code })).statusCode, 200);
    }
  });
});
