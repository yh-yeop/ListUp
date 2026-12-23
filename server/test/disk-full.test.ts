import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { BlobStore } from '../src/lib/storage.ts';
import { auth, createHarness, createRepo, multipart, signup, uploadFile, type Harness, type Session } from './helpers.ts';

describe('서버 디스크가 찼을 때', () => {
  let h: Harness;
  let user: Session;
  let repoId: string;

  beforeEach(async () => {
    h = await createHarness();
    user = await signup(h.app, '사용자');
    repoId = await createRepo(h.app, user, '저장소');
  });
  afterEach(async () => {
    await h.close();
  });

  const start = (size: number) =>
    h.app.inject({
      method: 'POST',
      url: `/api/repos/${repoId}/uploads`,
      headers: auth(user),
      payload: { name: 'a.bin', size },
    });
  const assertDiskFull = (res: { statusCode: number; json(): { error: { code: string; message: string } } }) => {
    assert.equal(res.statusCode, 413);
    assert.equal(res.json().error.code, 'payload_too_large');
    assert.match(res.json().error.message, /저장 공간이 부족합니다/);
  };

  it('받으면 여유가 안 남는 올리기는 받기 전에 거절한다', async (t) => {
    // 남은 공간 202MB = 남겨 둘 여유 200MB + 2MB.
    t.mock.method(fsp, 'statfs', async () => ({ bavail: 202, bsize: 1024 * 1024 }));
    assert.equal((await start(1000)).statusCode, 201);
    assertDiskFull(await start(4 * 1024 * 1024));

    h.ctx.blobs.freeSpaceReserve = 202 * 1024 * 1024;
    assertDiskFull(await uploadFile(h.app, user, repoId, 'a.txt', 'x'));
    const part = multipart('a.txt', 'x');
    assertDiskFull(
      await h.app.inject({
        method: 'POST',
        url: `/api/repos/${repoId}/blobs`,
        headers: { ...auth(user), ...part.headers },
        payload: part.body,
      }),
    );
  });

  it('여유를 알 수 없으면 막지 않는다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'listup-statfs-'));
    try {
      fs.writeFileSync(path.join(dir, 'file'), '');
      const store = new BlobStore(path.join(dir, 'file'));
      store.freeSpaceReserve = Number.MAX_SAFE_INTEGER;
      await store.assertRoom(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('쓰다가 차도(파일·DB) 500 이 아니라 같은 안내로 답하고, complete 는 다시 부를 수 있다', async () => {
    const full = (code: string) => () => {
      throw Object.assign(new Error('no space'), { code });
    };
    const id = (await start(0)).json().upload.id;
    const complete = () => h.app.inject({ method: 'POST', url: `/api/uploads/${id}/complete`, headers: auth(user) });
    const original = h.ctx.blobs.completeSession;
    for (const code of ['ENOSPC', 'SQLITE_FULL']) {
      h.ctx.blobs.completeSession = full(code);
      assertDiskFull(await complete());
    }
    h.ctx.blobs.completeSession = original;
    assert.equal((await complete()).statusCode, 201);
  });
});
