import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { auth, createHarness, createInvite, createRepo, join, type Harness, type Session } from './helpers.ts';

let h: Harness;
let counter = 0;

const signupWith = (inviteCode?: unknown, username = `person${(counter += 1)}`) =>
  h.app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { username, password: 'password1234', displayName: '사람', ...(inviteCode === undefined ? {} : { inviteCode }) },
  });
/** 서버 주인(첫 계정)과 저장소 하나. */
async function ownerWithRepo(): Promise<{ owner: Session; repoId: string }> {
  const res = await signupWith();
  assert.equal(res.statusCode, 201, res.body);
  const { token, user } = res.json();
  const owner = { token, userId: user.id, displayName: '사람', email: user.email };
  return { owner, repoId: await createRepo(h.app, owner, '저장소') };
}

describe('초대받은 사람만 가입 (LISTUP_SIGNUP=invite)', () => {
  afterEach(async () => {
    await h.close();
  });

  it('첫 계정은 코드 없이, 그다음부터는 쓸 수 있는 코드가 있어야 한다', async () => {
    h = await createHarness({ signup: 'invite' });
    const { owner, repoId } = await ownerWithRepo();

    for (const missing of [undefined, '', '  ', 123]) {
      const res = await signupWith(missing);
      assert.equal(res.statusCode, 403, res.body);
      assert.equal(res.json().error.code, 'forbidden');
      assert.match(res.json().error.message, /초대받은 사람만/);
    }
    // 초대 없이는 이미 있는 아이디인지도 알 수 없다.
    assert.equal((await signupWith(undefined, owner.email)).statusCode, 403);

    const invite = await createInvite(h.app, owner, repoId, { maxUses: 1 });
    const joined = await signupWith(invite.code);
    assert.equal(joined.statusCode, 201, joined.body);
    // 가입하면서 코드를 쓰고 바로 참여한다 — 앱이 이어서 부르는 참여는 이미 멤버라 자리를 더 쓰지 않는다.
    const { token, user } = joined.json();
    const session = { token, userId: user.id, displayName: '사람', email: user.email };
    const again = await join(h.app, session, invite.code);
    assert.equal(again.statusCode, 200);
    assert.equal(JSON.parse(again.body).alreadyMember, true);

    const used = await signupWith(invite.code);
    assert.equal(used.statusCode, 409);
    assert.match(used.json().error.message, /사용 횟수를 모두 쓴/);

    const revoked = await createInvite(h.app, owner, repoId);
    await h.app.inject({ method: 'DELETE', url: `/api/invites/${revoked.id}`, headers: auth(owner) });
    assert.match((await signupWith(revoked.code)).json().error.message, /회수된 초대/);
    assert.equal((await signupWith('AAAAA-22222')).statusCode, 404);
  });

  it('한 번짜리 초대로는 계정이 하나만 만들어진다 — 동시에 넣어도', async () => {
    h = await createHarness({ signup: 'invite' });
    const { owner, repoId } = await ownerWithRepo();
    const invite = await createInvite(h.app, owner, repoId, { maxUses: 1 });
    const codes = (await Promise.all([1, 2, 3, 4].map(() => signupWith(invite.code)))).map((res) => res.statusCode).sort();
    assert.deepEqual(codes, [201, 409, 409, 409]);
    assert.equal((h.ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n, 2);
  });

  it('첫 가입 둘이 겹쳐도 코드 없이 들어오는 것은 하나뿐이다', async () => {
    h = await createHarness({ signup: 'invite' });
    const codes = (await Promise.all([signupWith(), signupWith(), signupWith()])).map((res) => res.statusCode).sort();
    assert.deepEqual(codes, [201, 403, 403]);
  });

  it('없는 코드를 여러 번 넣으면 미리보기와 같은 제한으로 막는다', async () => {
    h = await createHarness({ signup: 'invite', loginFailureLimit: 3 });
    await ownerWithRepo();
    await signupWith('AAAAA-22222');
    await signupWith('AAAAA-33333');
    assert.equal((await h.app.inject({ method: 'GET', url: '/api/invites/AAAAA-44444' })).statusCode, 404);
    assert.equal((await signupWith('AAAAA-55555')).statusCode, 429);
    assert.equal((await h.app.inject({ method: 'GET', url: '/api/invites/AAAAA-66666' })).statusCode, 429);
  });

  it('기본(open)은 예전 그대로 — 코드가 없어도, 엉뚱한 코드를 보내도 가입된다', async () => {
    h = await createHarness();
    await ownerWithRepo();
    assert.equal((await signupWith()).statusCode, 201);
    assert.equal((await signupWith('AAAAA-22222')).statusCode, 201);
  });

  it('health 가 가입 정책을 알려준다', async () => {
    h = await createHarness({ signup: 'invite' });
    const signupOf = async () => (await h.app.inject({ method: 'GET', url: '/api/health' })).json().signup;
    assert.equal(await signupOf(), 'invite');
    await h.close();
    h = await createHarness();
    assert.equal(await signupOf(), 'open');
  });
});

describe('LISTUP_SIGNUP 값', () => {
  const signupFor = (value: string | undefined) => {
    const saved = process.env.LISTUP_SIGNUP;
    if (value === undefined) delete process.env.LISTUP_SIGNUP;
    else process.env.LISTUP_SIGNUP = value;
    try {
      return loadConfig().signup;
    } finally {
      if (saved === undefined) delete process.env.LISTUP_SIGNUP;
      else process.env.LISTUP_SIGNUP = saved;
    }
  };

  it('없으면 open, 모르는 값이면 뜨지 않는다', () => {
    assert.equal(signupFor(undefined), 'open');
    assert.equal(signupFor('open'), 'open');
    assert.equal(signupFor(' Invite '), 'invite');
    assert.throws(() => signupFor('closed'), /open 또는 invite/);
    assert.throws(() => signupFor('invited'), /open 또는 invite/);
  });
});
