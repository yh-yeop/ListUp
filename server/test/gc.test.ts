import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { batches, collectGarbage, dropUnreferenced, unlinkUnrecorded } from '../src/services/gc.ts';
import {
  auth,
  createHarness,
  createRepo,
  signup,
  uploadBlob,
  uploadFile,
  type Harness,
} from './helpers.ts';

let h: Harness;
afterEach(async () => {
  await h.close();
});

/** blob 을 오래된 것으로 만든다 — GC 유예 시간을 기다리지 않고 검사하려고. */
function ageBlobs(harness: Harness, ms: number): void {
  harness.ctx.db.prepare(`UPDATE blobs SET created_at = created_at - ?`).run(ms);
}

const HOUR = 60 * 60 * 1000;

describe('참조되지 않는 blob 정리', () => {
  it('제안에 담기지 않은 업로드는 지우고, 저장소 파일은 남긴다', async () => {
    h = await createHarness();
    const user = await signup(h.app, '사용자');
    const repoId = await createRepo(h.app, user, '저장소');

    await uploadFile(h.app, user, repoId, 'keep.txt', '남을 파일');
    const strayHash = await uploadBlob(h.app, user, repoId, 'stray.txt', '버려질 업로드');

    const keepHash = (
      h.ctx.db
        .prepare<[], { blob_hash: string }>(`SELECT blob_hash FROM repo_files LIMIT 1`)
        .get()!
    ).blob_hash;

    assert.ok(await h.ctx.blobs.has(strayHash));
    ageBlobs(h, 25 * HOUR);

    const result = await collectGarbage(h.ctx, 24 * HOUR);
    assert.equal(result.removed, 1);
    assert.equal(result.failed, 0);
    assert.ok(result.freedBytes > 0);

    // 참조 없는 것만 사라진다.
    assert.equal(await h.ctx.blobs.has(strayHash), false);
    assert.ok(await h.ctx.blobs.has(keepHash));
    const rows = h.ctx.db.prepare<[], { c: number }>(`SELECT COUNT(*) AS c FROM blobs`).get()!;
    assert.equal(rows.c, 1);
  });

  it('유예보다 오래된 미참조 blob 을 다시 올리면 GC 가 남긴다', async () => {
    h = await createHarness();
    const user = await signup(h.app, '사용자');
    const repoId = await createRepo(h.app, user, '저장소');

    const first = await uploadBlob(h.app, user, repoId, 'again.txt', '다시 올릴 내용');
    ageBlobs(h, 25 * HOUR);
    // 같은 내용을 다시 올리면 blobs.created_at 이 새로 찍혀 유예가 다시 시작한다.
    const second = await uploadBlob(h.app, user, repoId, 'again.txt', '다시 올릴 내용');
    assert.equal(second, first);

    const result = await collectGarbage(h.ctx, 24 * HOUR);
    assert.equal(result.removed, 0);
    assert.ok(await h.ctx.blobs.has(first));
  });

  it('기록을 지우고 파일을 지우기 전에 같은 내용이 다시 올라오면 그 파일은 남긴다', async () => {
    h = await createHarness();
    const user = await signup(h.app, '사용자');
    const repoId = await createRepo(h.app, user, '저장소');
    const again = await uploadBlob(h.app, user, repoId, 's.txt', '하나');
    const gone = await uploadBlob(h.app, user, repoId, 's.txt', '둘');
    ageBlobs(h, 25 * HOUR);

    const rows = [again, gone].map((hash) => ({ hash, size: 1 }));
    const dropped = dropUnreferenced(h.ctx, rows, Date.now() - 24 * HOUR);
    assert.equal(dropped.length, 2);
    assert.equal((await uploadFile(h.app, user, repoId, '다시.txt', '하나')).statusCode, 201);
    assert.deepEqual(unlinkUnrecorded(h.ctx, dropped), { removed: [{ hash: gone, size: 1 }], failed: 0 });

    assert.equal(await h.ctx.blobs.has(gone), false);
    const read = await h.app.inject({
      method: 'GET',
      url: `/api/repos/${repoId}/raw?path=${encodeURIComponent('다시.txt')}`,
      headers: auth(user),
    });
    assert.equal(read.body, '하나');
  });

  it('고른 뒤에 저장소에 담긴 blob 은 기록을 지우지 않는다', async () => {
    h = await createHarness();
    const user = await signup(h.app, '사용자');
    const repoId = await createRepo(h.app, user, '저장소');
    const hash = await uploadBlob(h.app, user, repoId, 's.txt', '하나');
    ageBlobs(h, 25 * HOUR);
    const committed = await h.app.inject({
      method: 'POST',
      url: `/api/repos/${repoId}/files/commit`,
      headers: auth(user),
      payload: { changes: [{ path: 's.txt', blobHash: hash }] },
    });
    assert.equal(committed.statusCode, 201);
    assert.deepEqual(dropUnreferenced(h.ctx, [{ hash, size: 1 }], Date.now() - 24 * HOUR), []);
    assert.ok(await h.ctx.blobs.has(hash));
  });

  it('제안에 담긴 blob 은 지우지 않는다', async () => {
    h = await createHarness();
    const user = await signup(h.app, '사용자');
    const repoId = await createRepo(h.app, user, '저장소');
    await uploadFile(h.app, user, repoId, 'note.txt', '원본');

    const hash = await uploadBlob(h.app, user, repoId, 'note.txt', '고친 내용');
    const created = await h.app.inject({
      method: 'POST',
      url: `/api/repos/${repoId}/proposals`,
      headers: auth(user),
      payload: { title: 'fix', changes: [{ path: 'note.txt', blobHash: hash }] },
    });
    assert.equal(created.statusCode, 201);

    ageBlobs(h, 25 * HOUR);
    const result = await collectGarbage(h.ctx, 24 * HOUR);

    assert.equal(result.removed, 0);
    assert.ok(await h.ctx.blobs.has(hash));
  });

  it('유예 시간 안에 올라온 것은 건드리지 않는다', async () => {
    h = await createHarness();
    const user = await signup(h.app, '사용자');
    const repoId = await createRepo(h.app, user, '저장소');
    const hash = await uploadBlob(h.app, user, repoId, 'fresh.txt', '방금 올린 것');

    const result = await collectGarbage(h.ctx, 24 * HOUR);
    assert.equal(result.removed, 0);
    assert.ok(await h.ctx.blobs.has(hash));
  });

  it('저장소를 지우면 그 파일도 회수 대상이 된다', async () => {
    h = await createHarness();
    const user = await signup(h.app, '사용자');
    const repoId = await createRepo(h.app, user, '지울 저장소');
    await uploadFile(h.app, user, repoId, 'gone.txt', '저장소와 함께 사라질 내용');
    const hash = (
      h.ctx.db
        .prepare<[], { blob_hash: string }>(`SELECT blob_hash FROM repo_files LIMIT 1`)
        .get()!
    ).blob_hash;

    const deleted = await h.app.inject({
      method: 'DELETE',
      url: `/api/repos/${repoId}`,
      headers: auth(user),
    });
    assert.equal(deleted.statusCode, 200);

    ageBlobs(h, 25 * HOUR);
    const result = await collectGarbage(h.ctx, 24 * HOUR);
    assert.equal(result.removed, 1);
    assert.equal(await h.ctx.blobs.has(hash), false);
  });

  it('DB 에 없는 고아 파일도 줍는다', async () => {
    h = await createHarness();
    const user = await signup(h.app, '사용자');
    const repoId = await createRepo(h.app, user, '저장소');
    await uploadFile(h.app, user, repoId, 'keep.txt', '남을 파일');

    // 이전 GC 가 파일을 지우기 전에 끊긴 상황: 파일만 있고 blobs 행이 없다.
    const orphanHash = 'a'.repeat(64);
    const orphanPath = h.ctx.blobs.pathFor(orphanHash);
    fs.mkdirSync(path.dirname(orphanPath), { recursive: true });
    fs.writeFileSync(orphanPath, '고아');
    const old = Date.now() - 48 * HOUR;
    fs.utimesSync(orphanPath, old / 1000, old / 1000);

    const result = await collectGarbage(h.ctx, 24 * HOUR);
    assert.equal(result.orphanFiles, 1);
    assert.equal(fs.existsSync(orphanPath), false);

    // 정상 파일은 그대로다.
    const kept = h.ctx.db
      .prepare<[], { blob_hash: string }>(`SELECT blob_hash FROM repo_files LIMIT 1`)
      .get()!;
    assert.ok(await h.ctx.blobs.has(kept.blob_hash));
  });

  it('지우기를 개수와 크기로 나눈다 — 큰 파일은 하나씩', () => {
    const row = (size: number) => ({ hash: String(size), size });
    const sizes = (rows: number[]) => [...batches(rows.map(row), 3, 100)].map((batch) => batch.map((b) => b.size));
    assert.deepEqual(sizes([1, 2, 3, 4]), [[1, 2, 3], [4]]);
    assert.deepEqual(sizes([60, 60, 500, 10, 10]), [[60], [60], [500], [10, 10]]);
    assert.deepEqual(sizes([]), []);
  });
});
