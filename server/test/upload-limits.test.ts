import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { auth, createHarness, createInvite, createRepo, join, signup, type Harness, type Session } from './helpers.ts';

const HOUR = 60 * 60 * 1000;

describe('끝내지 않은 나눠 올리기의 한도', () => {
  let h: Harness;
  let owner: Session;
  let viewer: Session;
  let repoId: string;

  beforeEach(async () => {
    h = await createHarness({ maxStagingBytesPerDay: 1000 });
    owner = await signup(h.app, '소유자');
    viewer = await signup(h.app, '열람자');
    repoId = await createRepo(h.app, owner, '저장소');
    await join(h.app, viewer, (await createInvite(h.app, owner, repoId, { role: 'viewer' })).code);
  });
  afterEach(async () => {
    await h.close();
  });

  const start = (session: Session, size: number) =>
    h.app.inject({
      method: 'POST',
      url: `/api/repos/${repoId}/uploads`,
      headers: auth(session),
      payload: { name: 'a.bin', size },
    });
  const open = async (session: Session, size: number) => {
    const res = await start(session, size);
    assert.equal(res.statusCode, 201, res.body);
    return res.json().upload.id as string;
  };
  const put = (session: Session, id: string, offset: number, size: number) =>
    h.app.inject({
      method: 'PUT',
      url: `/api/uploads/${id}?offset=${offset}`,
      headers: { ...auth(session), 'content-type': 'application/octet-stream' },
      payload: Buffer.alloc(size, id),
    });
  const complete = (session: Session, id: string) =>
    h.app.inject({ method: 'POST', url: `/api/uploads/${id}/complete`, headers: auth(session) });

  it('열람자는 세션을 여러 개 열어도 하루 한도보다 많이 쌓지 못한다', async () => {
    const [a, b] = [await open(viewer, 800), await open(viewer, 800)];
    assert.equal((await put(viewer, a, 0, 600)).statusCode, 200);
    // 이미 600 이 쌓였으니 조각 하나를 더 받으면 넘는다.
    const over = await put(viewer, b, 0, 500);
    assert.equal(over.statusCode, 413);
    assert.match(over.json().error.message, /하루 업로드 한도/);
    assert.equal((await start(viewer, 500)).statusCode, 413, '새 세션도 쌓인 만큼 뺀 나머지로 본다');
    // 자기 세션에 쌓인 바이트를 두 번 세지 않는다 — 한도 안의 파일은 끝까지 간다.
    assert.equal((await put(viewer, a, 600, 200)).statusCode, 200);
    assert.equal((await complete(viewer, a)).statusCode, 201);
  });

  it('여러 세션에 조각을 한꺼번에 보내도 넘지 않는다', async () => {
    const ids = [await open(viewer, 800), await open(viewer, 800), await open(viewer, 800)];
    const codes = (await Promise.all(ids.map((id) => put(viewer, id, 0, 800)))).map((res) => res.statusCode).sort();
    assert.deepEqual(codes, [200, 413, 413]);
  });

  it('하루 넘게 멈춘 세션은 세지 않는다 — GC 를 꺼 둔 서버에서 영영 못 올리지 않게', async () => {
    const old = await open(viewer, 900);
    assert.equal((await put(viewer, old, 0, 800)).statusCode, 200);
    assert.equal((await start(viewer, 500)).statusCode, 413);
    h.ctx.db.prepare(`UPDATE upload_sessions SET updated_at = ? WHERE id = ?`).run(Date.now() - 25 * HOUR, old);
    assert.equal((await start(viewer, 500)).statusCode, 201);
  });

  it('편집자는 세지 않는다', async () => {
    const id = await open(owner, 5000);
    assert.equal((await put(owner, id, 0, 5000)).statusCode, 200);
    assert.equal((await complete(owner, id)).statusCode, 201);
  });

  it('열린 세션이 200개면, 한 시간 넘게 쉰 것 중 가장 오래된 것을 치우고 없으면 409', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 200; i += 1) ids.push(await open(owner, 1));
    const full = await start(owner, 1);
    assert.equal(full.statusCode, 409);
    assert.match(full.json().error.message, /최대 200개/);
    // 다른 사람과는 따로 센다.
    await open(viewer, 1);

    const rest = h.ctx.db.prepare(`UPDATE upload_sessions SET updated_at = updated_at - ? WHERE id = ?`);
    rest.run(2 * HOUR, ids[7]);
    rest.run(3 * HOUR, ids[50]);
    await open(owner, 1);
    const left = (id: string) => h.ctx.db.prepare(`SELECT 1 FROM upload_sessions WHERE id = ?`).get(id) !== undefined;
    assert.equal(left(ids[50]), false);
    assert.equal(left(ids[7]), true);
    assert.equal(fs.existsSync(path.join(h.ctx.config.blobDir, 'tmp', `session_${ids[50]}`)), false);
  });
});
