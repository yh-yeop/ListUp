import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { MAX_FILES_PER_REPO } from '@listup/shared';
import { getRepoRow } from '../src/services/repos.ts';
import { readManifest, writeSnapshot } from '../src/services/snapshots.ts';
import { auth, createHarness, createRepo, signup, uploadBlob, uploadFile, type Harness, type Session } from './helpers.ts';

/** 한도를 이미 넘긴 저장소(주인이 한도를 낮췄거나 꽉 찼을 때)도 치울 수는 있어야 한다. */
describe('한도를 넘긴 저장소 정리', () => {
  let h: Harness;
  let owner: Session;
  let repoId: string;

  beforeEach(async () => {
    h = await createHarness({ maxRepoBytes: 1000 });
    owner = await signup(h.app, '소유자');
    repoId = await createRepo(h.app, owner, '저장소');
    for (const [name, size] of [['a.bin', 400], ['b.bin', 300], ['c.bin', 200]] as const) {
      assert.equal((await uploadFile(h.app, owner, repoId, name, Buffer.alloc(size, name))).statusCode, 201);
    }
  });
  afterEach(async () => {
    await h.close();
  });

  const post = (url: string, payload: Record<string, unknown> = {}) =>
    h.app.inject({ method: 'POST', url, headers: auth(owner), payload });
  const commit = (changes: unknown[]) => post(`/api/repos/${repoId}/files/commit`, { changes });

  it('용량: 지우는 커밋·작은 파일로 바꾸기는 되고, 늘리는 것은 413', async () => {
    h.ctx.config.maxRepoBytes = 100;
    const smaller = await uploadBlob(h.app, owner, repoId, 'a.bin', Buffer.alloc(350, 9));
    const bigger = await uploadBlob(h.app, owner, repoId, 'b.bin', Buffer.alloc(301, 8));

    assert.equal((await commit([{ path: 'c.bin', blobHash: null }])).statusCode, 201);
    assert.equal((await commit([{ path: 'a.bin', blobHash: smaller }])).statusCode, 201);
    assert.equal((await commit([{ path: 'b.bin', blobHash: bigger }])).statusCode, 413);
    assert.equal((await uploadFile(h.app, owner, repoId, 'b.bin', Buffer.alloc(299, 7))).statusCode, 201);
    assert.equal((await uploadFile(h.app, owner, repoId, 'd.bin', Buffer.alloc(1, 7))).statusCode, 413);
  });

  it('용량: 지우는 제안을 만들고 반영할 수 있고, 늘리는 제안은 413', async () => {
    h.ctx.config.maxRepoBytes = 100;
    const created = await post(`/api/repos/${repoId}/proposals`, {
      title: '치우기',
      changes: [{ path: 'b.bin', blobHash: null }],
    });
    assert.equal(created.statusCode, 201, created.body);
    const merged = await post(`/api/proposals/${created.json().proposal.id}/merge`);
    assert.equal(merged.statusCode, 200, merged.body);

    const more = await uploadBlob(h.app, owner, repoId, 'd.bin', Buffer.alloc(1, 5));
    const grow = await post(`/api/repos/${repoId}/proposals`, { title: '늘리기', changes: [{ path: 'd.bin', blobHash: more }] });
    assert.equal(grow.statusCode, 413);
  });

  it('파일 수: 한도를 넘겨 있어도 지우는 커밋과 제자리 교체는 되고, 하나 더하는 것은 409', async () => {
    const { db } = h.ctx;
    const head = getRepoRow(db, repoId)!.head_snapshot_id;
    const manifest = readManifest(db, head);
    const filler = manifest.get('c.bin')!;
    for (let i = manifest.size; i < MAX_FILES_PER_REPO + 5; i += 1) {
      manifest.set(`채움/${i}`, { ...filler, path: `채움/${i}`, size: 0 });
    }
    db.transaction(() =>
      writeSnapshot(db, { repoId, parentId: head, authorId: owner.userId, message: '채움', manifest }),
    )();

    assert.equal((await commit([{ path: 'c.bin', blobHash: null }])).statusCode, 201);
    assert.equal((await uploadFile(h.app, owner, repoId, 'a.bin', 'x')).statusCode, 201);
    const over = await uploadFile(h.app, owner, repoId, 'new.bin', 'x');
    assert.equal(over.statusCode, 409);
    assert.match(over.json().error.message, /최대/);
  });
});
