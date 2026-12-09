import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { INBOX_REPO_NAME, MAX_INBOX_NOTES, MAX_NOTE_LENGTH, type InboxNote, type RepoSummary } from '@listup/shared';
import { auth, createHarness, createInvite, createRepo, join, signup, uploadFile, type Harness, type Session } from './helpers.ts';

describe('내 파일함 — 사람마다 하나인 개인 저장소', () => {
  let h: Harness;

  before(async () => {
    h = await createHarness();
  });
  after(async () => {
    await h.close();
  });

  const ensure = (session: Session) => h.app.inject({ method: 'POST', url: '/api/inbox', headers: auth(session) });
  const repos = async (session: Session) =>
    ((await h.app.inject({ method: 'GET', url: '/api/repos', headers: auth(session) })).json() as { repos: RepoSummary[] })
      .repos;

  it('로그인해야 한다', async () => {
    assert.equal((await h.app.inject({ method: 'POST', url: '/api/inbox' })).statusCode, 401);
  });

  it('처음에는 만들고(201) 다음부터는 같은 것을 준다(200)', async () => {
    const user = await signup(h.app, '혼자');
    const first = await ensure(user);
    assert.equal(first.statusCode, 201, first.body);
    const repo = (first.json() as { repo: RepoSummary }).repo;
    assert.equal(repo.name, INBOX_REPO_NAME);
    assert.equal(repo.description, '');
    assert.equal(repo.personal, true);
    assert.equal(repo.role, 'owner');
    assert.equal(repo.ownerId, user.userId);
    assert.equal(repo.memberCount, 1);
    assert.equal(repo.fileCount, 0);

    const second = await ensure(user);
    assert.equal(second.statusCode, 200, second.body);
    assert.equal((second.json() as { repo: RepoSummary }).repo.id, repo.id);
    assert.equal((second.json() as { repo: RepoSummary }).repo.personal, true);

    const mine = await repos(user);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].id, repo.id);
    assert.equal(mine[0].personal, true);

    // 보통 저장소처럼 파일을 올릴 수 있다.
    assert.equal((await uploadFile(h.app, user, repo.id, 'memo.txt', 'hello')).statusCode, 201);
    const detail = await h.app.inject({ method: 'GET', url: `/api/repos/${repo.id}`, headers: auth(user) });
    assert.equal((detail.json() as { repo: RepoSummary }).repo.personal, true);
    assert.equal((detail.json() as { repo: RepoSummary }).repo.fileCount, 1);
  });

  it('동시에 불러도 하나만 생긴다', async () => {
    const user = await signup(h.app, '동시');
    const results = await Promise.all(Array.from({ length: 5 }, () => ensure(user)));
    assert.equal(results.filter((r) => r.statusCode === 201).length, 1);
    assert.equal(new Set(results.map((r) => (r.json() as { repo: RepoSummary }).repo.id)).size, 1);
    assert.equal((await repos(user)).length, 1);
  });

  it('사람마다 따로다 — 남의 파일함은 보이지 않는다', async () => {
    const a = await signup(h.app, '가');
    const b = await signup(h.app, '나');
    const repoA = ((await ensure(a)).json() as { repo: RepoSummary }).repo;
    const resB = await ensure(b);
    assert.equal(resB.statusCode, 201);
    const repoB = (resB.json() as { repo: RepoSummary }).repo;
    assert.notEqual(repoA.id, repoB.id);
    assert.equal(repoB.ownerId, b.userId);
    assert.equal((await h.app.inject({ method: 'GET', url: `/api/repos/${repoA.id}`, headers: auth(b) })).statusCode, 404);
  });

  it('보통 저장소에는 personal 이 없다', async () => {
    const user = await signup(h.app, '보통');
    const res = await h.app.inject({ method: 'POST', url: '/api/repos', headers: auth(user), payload: { name: '일반' } });
    assert.equal(res.statusCode, 201);
    assert.ok(!('personal' in (res.json() as { repo: object }).repo));
    await ensure(user);
    const list = await repos(user);
    const normal = list.find((r) => r.name === '일반')!;
    assert.ok(!('personal' in normal));
    assert.equal(list.find((r) => r.name === INBOX_REPO_NAME)!.personal, true);
  });

  it('초대를 만들 수 없다 (400)', async () => {
    const user = await signup(h.app, '초대');
    const repo = ((await ensure(user)).json() as { repo: RepoSummary }).repo;
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/repos/${repo.id}/invites`,
      headers: auth(user),
      payload: {},
    });
    assert.equal(res.statusCode, 400, res.body);
    assert.deepEqual((res.json() as { error: { code: string; message: string } }).error, {
      code: 'bad_request',
      message: '내 파일함에는 다른 사람을 초대할 수 없습니다.',
    });
    const count = h.ctx.db.prepare(`SELECT COUNT(*) AS c FROM invites WHERE repo_id = ?`).get(repo.id) as { c: number };
    assert.equal(count.c, 0);
  });

  it('소유권을 넘길 수 없다 (409) — 보통 저장소는 그대로 된다', async () => {
    const user = await signup(h.app, '주인');
    const other = await signup(h.app, '상대');
    const repo = ((await ensure(user)).json() as { repo: RepoSummary }).repo;
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/repos/${repo.id}/transfer`,
      headers: auth(user),
      payload: { userId: other.userId },
    });
    assert.equal(res.statusCode, 409, res.body);
    assert.deepEqual((res.json() as { error: { code: string; message: string } }).error, {
      code: 'conflict',
      message: '내 파일함은 넘길 수 없습니다.',
    });

    const normal = await createRepo(h.app, user, '넘길 것');
    const invite = await createInvite(h.app, user, normal, { role: 'editor' });
    assert.equal((await join(h.app, other, invite.code)).statusCode, 200);
    const ok = await h.app.inject({
      method: 'POST',
      url: `/api/repos/${normal}/transfer`,
      headers: auth(user),
      payload: { userId: other.userId },
    });
    assert.equal(ok.statusCode, 200, ok.body);
  });

  it('이름을 바꿔도 내 파일함이고, 지우면 다음에 새로 만든다', async () => {
    const user = await signup(h.app, '지움');
    const repo = ((await ensure(user)).json() as { repo: RepoSummary }).repo;

    const renamed = await h.app.inject({
      method: 'PATCH',
      url: `/api/repos/${repo.id}`,
      headers: auth(user),
      payload: { name: '내 것' },
    });
    assert.equal(renamed.statusCode, 200, renamed.body);
    assert.equal((renamed.json() as { repo: RepoSummary }).repo.personal, true);
    const again = (await ensure(user)).json() as { repo: RepoSummary };
    assert.equal(again.repo.id, repo.id);
    assert.equal(again.repo.name, '내 것');

    const removed = await h.app.inject({ method: 'DELETE', url: `/api/repos/${repo.id}`, headers: auth(user) });
    assert.equal(removed.statusCode, 200, removed.body);
    assert.equal((await repos(user)).length, 0);

    const recreated = await ensure(user);
    assert.equal(recreated.statusCode, 201, recreated.body);
    const next = (recreated.json() as { repo: RepoSummary }).repo;
    assert.notEqual(next.id, repo.id);
    assert.equal(next.name, INBOX_REPO_NAME);
    assert.equal(next.personal, true);
  });
});

describe('내 파일함 메모', () => {
  let h: Harness;

  before(async () => {
    h = await createHarness();
  });
  after(async () => {
    await h.close();
  });

  const list = async (session: Session) =>
    ((await h.app.inject({ method: 'GET', url: '/api/inbox/notes', headers: auth(session) })).json() as { notes: InboxNote[] })
      .notes;
  const add = (session: Session, payload: unknown) =>
    h.app.inject({
      method: 'POST',
      url: '/api/inbox/notes',
      headers: auth(session),
      payload: payload as Record<string, unknown>,
    });
  const remove = (session: Session, id: string) =>
    h.app.inject({ method: 'DELETE', url: `/api/inbox/notes/${id}`, headers: auth(session) });

  it('로그인해야 한다', async () => {
    assert.equal((await h.app.inject({ method: 'GET', url: '/api/inbox/notes' })).statusCode, 401);
    assert.equal(
      (await h.app.inject({ method: 'POST', url: '/api/inbox/notes', payload: { body: 'x' } })).statusCode,
      401,
    );
    assert.equal((await h.app.inject({ method: 'DELETE', url: '/api/inbox/notes/note_x' })).statusCode, 401);
  });

  it('쓰고, 최근 것부터 보고, 지운다 — 파일함을 만들지 않아도 된다', async () => {
    const user = await signup(h.app, '메모');
    assert.deepEqual(await list(user), []);

    const first = await add(user, { body: '  https://example.com/a  ' });
    assert.equal(first.statusCode, 201, first.body);
    const note1 = (first.json() as { note: InboxNote }).note;
    assert.equal(note1.body, 'https://example.com/a');
    assert.equal(typeof note1.createdAt, 'number');
    assert.deepEqual(Object.keys(note1).sort(), ['body', 'createdAt', 'id']);

    const note2 = ((await add(user, { body: '둘째\n줄바꿈' })).json() as { note: InboxNote }).note;
    assert.equal(note2.body, '둘째\n줄바꿈');
    assert.deepEqual(
      (await list(user)).map((n) => n.id),
      [note2.id, note1.id],
    );

    const removed = await remove(user, note1.id);
    assert.equal(removed.statusCode, 200);
    assert.deepEqual(removed.json(), { ok: true });
    assert.deepEqual(await list(user), [note2]);
    assert.equal((await remove(user, note1.id)).statusCode, 404);
  });

  it('본인만 본다 — 남의 메모는 목록에 없고 지울 수도 없다', async () => {
    const a = await signup(h.app, '가');
    const b = await signup(h.app, '나');
    const note = ((await add(a, { body: '비밀' })).json() as { note: InboxNote }).note;
    assert.deepEqual(await list(b), []);
    const res = await remove(b, note.id);
    assert.equal(res.statusCode, 404);
    assert.equal((res.json() as { error: { code: string } }).error.code, 'not_found');
    assert.equal((await list(a)).length, 1);
  });

  it('길이: 빈 것·공백만·너무 긴 것·글이 아닌 것은 400, 딱 한도는 된다', async () => {
    const user = await signup(h.app, '길이');
    for (const payload of [{}, { body: '' }, { body: '   \n ' }, { body: 123 }, { body: 'x'.repeat(MAX_NOTE_LENGTH + 1) }]) {
      const res = await add(user, payload);
      assert.equal(res.statusCode, 400, JSON.stringify(payload).slice(0, 40));
      assert.equal((res.json() as { error: { code: string } }).error.code, 'bad_request');
    }
    assert.equal((await add(user, { body: 'x'.repeat(MAX_NOTE_LENGTH) })).statusCode, 201);
    assert.equal((await list(user)).length, 1);
  });

  it('MAX_INBOX_NOTES 를 넘으면 오래된 것부터 지운다 — 남의 것은 건드리지 않는다', async () => {
    const user = await signup(h.app, '넘침');
    const other = await signup(h.app, '옆');
    const insert = h.ctx.db.prepare(`INSERT INTO inbox_notes (id, user_id, body, created_at) VALUES (?, ?, ?, ?)`);
    const base = Date.now() - 1_000_000;
    h.ctx.db.transaction(() => {
      for (let i = 0; i < MAX_INBOX_NOTES; i += 1) {
        insert.run(`note_old${String(i).padStart(4, '0')}`, user.userId, `old ${i}`, base + i);
      }
      insert.run('note_other', other.userId, '옆 사람 것', base - 10);
    })();
    assert.equal((await list(user)).length, MAX_INBOX_NOTES);

    const fresh = ((await add(user, { body: '새 것' })).json() as { note: InboxNote }).note;
    const notes = await list(user);
    assert.equal(notes.length, MAX_INBOX_NOTES);
    assert.equal(notes[0].id, fresh.id);
    assert.ok(!notes.some((n) => n.id === 'note_old0000'), '가장 오래된 것이 지워져야 한다');
    assert.equal(notes[notes.length - 1].id, 'note_old0001');
    const total = h.ctx.db.prepare(`SELECT COUNT(*) AS c FROM inbox_notes WHERE user_id = ?`).get(user.userId) as { c: number };
    assert.equal(total.c, MAX_INBOX_NOTES);
    assert.equal((await list(other)).length, 1);
  });
});

describe('health 의 instanceId', () => {
  it('16자 16진수이고 요청마다 같다 — 인증 비밀이 다르면 다르다', async () => {
    const h = await createHarness();
    const other = await createHarness({ authSecret: 'another-test-secret-not-for-production' });
    try {
      const get = async (harness: Harness) =>
        ((await harness.app.inject({ method: 'GET', url: '/api/health' })).json() as { instanceId?: string; apiLevel: number });
      const first = await get(h);
      const second = await get(h);
      assert.match(first.instanceId ?? '', /^[0-9a-f]{16}$/);
      assert.equal(first.instanceId, second.instanceId);
      assert.ok(first.apiLevel >= 8);
      assert.notEqual((await get(other)).instanceId, first.instanceId);
      // 비밀 자체가 드러나지 않는다.
      assert.ok(!h.ctx.config.authSecret.includes(first.instanceId!));
    } finally {
      await h.close();
      await other.close();
    }
  });
});
