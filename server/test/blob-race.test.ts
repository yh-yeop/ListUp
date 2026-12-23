import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, it } from 'node:test';
import { createContext } from '../src/context.ts';
import { recordBlob } from '../src/services/blobs.ts';
import { collectGarbage } from '../src/services/gc.ts';
import {
  auth,
  createHarness,
  createInvite,
  createRepo,
  join,
  multipart,
  signup,
  uploadBlob,
  uploadFile,
  type Harness,
  type Session,
} from './helpers.ts';

/**
 * 파일을 받은 뒤 기록하기 전에 다른 일(같은 내용의 다른 올리기, GC)이 끼어드는 경우. 어느 순서로 겹쳐도
 * "기록은 있는데 파일이 없는" 상태 = 잃어버린 데이터가 생기면 안 된다.
 */
const HOUR = 60 * 60 * 1000;
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

let h: Harness;
afterEach(async () => {
  await h.close();
});

/** 다음 한 번만, 받기가 끝나고 기록하기 직전에 `between` 을 끼워 넣는다. */
function pauseAfterReceive(method: 'writeStream' | 'completeSession', between: () => Promise<void>): void {
  const blobs = h.ctx.blobs as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const original = blobs[method].bind(h.ctx.blobs);
  blobs[method] = async (...args) => {
    blobs[method] = original;
    const staged = await original(...args);
    await between();
    return staged;
  };
}

async function assertEveryRowHasFile(): Promise<void> {
  const rows = h.ctx.db.prepare<[], { hash: string }>(`SELECT hash FROM blobs`).all();
  for (const { hash } of rows) assert.ok(await h.ctx.blobs.has(hash), `기록만 있고 파일이 없다: ${hash}`);
}

/** 유예가 지난, 아무도 참조하지 않는 blob 으로 만든다. */
function age(hash: string): void {
  h.ctx.db.prepare(`UPDATE blobs SET created_at = created_at - ? WHERE hash = ?`).run(48 * HOUR, hash);
  const old = (Date.now() - 48 * HOUR) / 1000;
  fs.utimesSync(h.ctx.blobs.pathFor(hash), old, old);
}

/** 다른 프로세스의 `npm run gc` — 같은 데이터를 따로 연다. */
async function gcFromOutside(): Promise<void> {
  const other = createContext(h.ctx.config);
  try {
    await collectGarbage(other, 24 * HOUR);
  } finally {
    other.close();
  }
}

const readFile = (user: Session, repoId: string, filePath: string) =>
  h.app.inject({
    method: 'GET',
    url: `/api/repos/${repoId}/raw?path=${encodeURIComponent(filePath)}`,
    headers: auth(user),
  });
const tmpFiles = () => fs.readdirSync(path.join(h.ctx.config.blobDir, 'tmp'));

/** 나눠 올리기로 다 보내고 세션 id 를 돌려준다. */
async function sendSession(user: Session, repoId: string, name: string, data: Buffer): Promise<string> {
  const started = await h.app.inject({
    method: 'POST',
    url: `/api/repos/${repoId}/uploads`,
    headers: auth(user),
    payload: { name, size: data.length },
  });
  const id = started.json().upload.id as string;
  const put = await h.app.inject({
    method: 'PUT',
    url: `/api/uploads/${id}?offset=0`,
    headers: { ...auth(user), 'content-type': 'application/octet-stream' },
    payload: data,
  });
  assert.equal(put.statusCode, 200, put.body);
  return id;
}
const complete = (user: Session, id: string) =>
  h.app.inject({ method: 'POST', url: `/api/uploads/${id}/complete`, headers: auth(user) });

describe('받은 파일과 기록이 함께 확정된다', () => {
  it('같은 내용을 올린 다른 요청이 한도로 거절돼도 내 파일이 사라지지 않는다', async () => {
    h = await createHarness({ maxStagingBytesPerDay: 10 });
    const owner = await signup(h.app, '소유자');
    const viewer = await signup(h.app, '열람자');
    const repoId = await createRepo(h.app, owner, '저장소');
    await join(h.app, viewer, (await createInvite(h.app, owner, repoId, { role: 'viewer' })).code);

    const content = '두 사람이 동시에 올리는 같은 내용';
    pauseAfterReceive('writeStream', async () => {
      const part = multipart('같은.txt', content);
      const rejected = await h.app.inject({
        method: 'POST',
        url: `/api/repos/${repoId}/blobs`,
        headers: { ...auth(viewer), ...part.headers },
        payload: part.body,
      });
      assert.equal(rejected.statusCode, 413);
    });
    assert.equal((await uploadFile(h.app, owner, repoId, '내것.txt', content)).statusCode, 201);
    assert.equal((await readFile(owner, repoId, '내것.txt')).body, content);
    await assertEveryRowHasFile();
    assert.deepEqual(tmpFiles(), [], '거절된 쪽의 임시 파일도 남지 않는다');
  });

  for (const [who, gc] of [
    ['이 서버의', () => collectGarbage(h.ctx, 24 * HOUR).then(() => {})],
    ['다른 프로세스의', gcFromOutside],
  ] as const) {
    it(`버려졌던 내용을 다시 올리는 사이 ${who} GC 가 그 파일을 지워도 새로 받은 것이 남는다`, async () => {
      h = await createHarness();
      const user = await signup(h.app, '사용자');
      const repoId = await createRepo(h.app, user, '저장소');
      const hash = await uploadBlob(h.app, user, repoId, 'a.txt', '다시 올릴 내용');
      age(hash);

      pauseAfterReceive('writeStream', async () => {
        await gc();
        assert.equal(await h.ctx.blobs.has(hash), false, 'GC 가 옛 파일을 지웠다');
      });
      assert.equal((await uploadFile(h.app, user, repoId, 'a.txt', '다시 올릴 내용')).statusCode, 201);
      assert.equal((await readFile(user, repoId, 'a.txt')).body, '다시 올릴 내용');
      await assertEveryRowHasFile();
    });
  }

  it('나눠 올리기 complete 도 GC 와 겹쳐 파일을 잃지 않는다', async () => {
    h = await createHarness();
    const user = await signup(h.app, '사용자');
    const repoId = await createRepo(h.app, user, '저장소');
    const data = Buffer.from('나눠 올리는 내용');
    age(await uploadBlob(h.app, user, repoId, 'a.txt', data));

    const id = await sendSession(user, repoId, 'a.txt', data);
    pauseAfterReceive('completeSession', gcFromOutside);
    const done = await complete(user, id);
    assert.equal(done.statusCode, 201, done.body);
    await assertEveryRowHasFile();
    assert.deepEqual(tmpFiles(), []);
  });

  it('용량 한도로 거절된 직접 업로드는 디스크에 아무것도 남기지 않는다', async () => {
    h = await createHarness({ maxRepoBytes: 5 });
    const user = await signup(h.app, '사용자');
    const repoId = await createRepo(h.app, user, '저장소');
    assert.equal((await uploadFile(h.app, user, repoId, 'big.bin', Buffer.alloc(6, 1))).statusCode, 413);
    assert.equal(await h.ctx.blobs.has(sha256(Buffer.alloc(6, 1))), false);
    assert.deepEqual(tmpFiles(), []);
  });
});

describe('complete 가 뜻밖에 실패하면 세션이 남아 다시 부를 수 있다', () => {
  it('DB 쓰기가 한 번 실패해도 다시 부르면 끝난다', async () => {
    h = await createHarness();
    const user = await signup(h.app, '사용자');
    const repoId = await createRepo(h.app, user, '저장소');
    const data = Buffer.from('다시 부를 내용');
    const id = await sendSession(user, repoId, 'a.txt', data);

    h.ctx.db.exec(`CREATE TRIGGER broken BEFORE INSERT ON repo_blobs BEGIN SELECT RAISE(ABORT, '고장'); END`);
    assert.equal((await complete(user, id)).statusCode, 500);
    h.ctx.db.exec(`DROP TRIGGER broken`);

    const again = await complete(user, id);
    assert.equal(again.statusCode, 201, again.body);
    assert.equal(again.json().blob.hash, sha256(data));
    await assertEveryRowHasFile();
  });

  it('파일을 놓은 뒤 커밋이 실패하면 임시 자리로 되돌린다', async () => {
    h = await createHarness();
    const { db, blobs } = h.ctx;
    const staged = await blobs.writeStream(Readable.from([Buffer.from('커밋 실패')]), 1000);
    assert.throws(
      () =>
        recordBlob(h.ctx, staged, () => {
          // 커밋할 때에야 걸리는 외래키 위반.
          db.pragma('defer_foreign_keys = ON');
          db.prepare(`INSERT INTO repo_blobs (repo_id, hash, uploaded_by, created_at) VALUES ('x', 'x', 'x', 0)`).run();
        }),
      /FOREIGN KEY/,
    );
    assert.equal(await blobs.has(staged.hash), false);
    assert.equal(fs.readFileSync(staged.tmpPath, 'utf8'), '커밋 실패');
    await blobs.discard(staged);
    assert.deepEqual(tmpFiles(), []);
  });

  it('파일을 옮긴 직후 꺼져 세션 파일이 없으면 404 로 끝내 새로 올리게 한다', async () => {
    h = await createHarness();
    const user = await signup(h.app, '사용자');
    const repoId = await createRepo(h.app, user, '저장소');
    const id = await sendSession(user, repoId, 'a.txt', Buffer.from('옮겨진 뒤 꺼짐'));
    fs.rmSync(path.join(h.ctx.config.blobDir, 'tmp', `session_${id}`));
    assert.equal((await complete(user, id)).statusCode, 404);
    const session = await h.app.inject({ url: `/api/uploads/${id}`, headers: auth(user) });
    assert.equal(session.statusCode, 404, '늘 실패하는 세션을 남겨 두지 않는다');
  });

  it('한도로 거절되면 세션과 파일을 치운다', async () => {
    h = await createHarness({ maxStagingBytesPerDay: 10 });
    const owner = await signup(h.app, '소유자');
    const viewer = await signup(h.app, '열람자');
    const repoId = await createRepo(h.app, owner, '저장소');
    await join(h.app, viewer, (await createInvite(h.app, owner, repoId, { role: 'viewer' })).code);
    assert.equal((await complete(viewer, await sendSession(viewer, repoId, '1.bin', Buffer.alloc(6, 1)))).statusCode, 201);
    // 다 보낸 뒤에 한도가 낮아진 경우.
    h.ctx.config.maxStagingBytesPerDay = 100;
    const second = await sendSession(viewer, repoId, '2.bin', Buffer.alloc(6, 2));
    h.ctx.config.maxStagingBytesPerDay = 10;
    assert.equal((await complete(viewer, second)).statusCode, 413);
    assert.equal((await complete(viewer, second)).statusCode, 404);
    assert.equal(await h.ctx.blobs.has(sha256(Buffer.alloc(6, 2))), false);
    assert.deepEqual(tmpFiles(), []);
  });
});
