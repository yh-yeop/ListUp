import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CommitResult } from '@listup/shared';
import { commitUploaded, type CommitChange, type UploadedFile } from '../src/lib/pure/commit-upload';

class Lost extends Error {}
class Stale extends Error {
  constructor(readonly stale: string[]) {
    super('stale');
  }
}
class Refused extends Error {}

/** 서버 routes/files.ts 의 커밋을 흉내 낸다 — expect 대조, 같은 내용이면 unchanged. */
function server(start: Record<string, string>) {
  const files = new Map(Object.entries(start));
  const sent: CommitChange[][] = [];
  /** 앞에서부터 하나씩 — before: 닿기 전에 끊김, after: 반영하고 응답만 잃음 */
  const losses: ('before' | 'after' | null)[] = [];
  const commit = async (changes: CommitChange[]): Promise<CommitResult> => {
    sent.push(changes);
    const loss = losses.shift();
    if (loss === 'before') throw new Lost();
    const stale = changes.filter((c) => c.expect !== undefined && (files.get(c.path) ?? null) !== c.expect);
    if (stale.length > 0) throw new Stale(stale.map((c) => c.path));
    let added = 0;
    let updated = 0;
    for (const { path, blobHash } of changes) {
      if (files.get(path) === blobHash) continue;
      if (files.has(path)) updated += 1;
      else added += 1;
      files.set(path, blobHash);
    }
    if (loss === 'after') throw new Lost();
    return { snapshotId: 's', unchanged: added + updated === 0, added, updated, deleted: 0 };
  };
  return { files, sent, losses, commit };
}

function run(
  srv: ReturnType<typeof server>,
  uploaded: UploadedFile[],
  over: { answers?: ('overwrite' | 'skip')[]; waits?: number; onWait?: () => void; alive?: () => void } = {},
) {
  const asked: string[][] = [];
  let waits = 0;
  const promise = commitUploaded(uploaded, {
    commit: srv.commit,
    wait: async () => {
      waits += 1;
      if (waits > (over.waits ?? 10)) throw new Error('창이 끝남');
      over.onWait?.();
    },
    isConnectionLoss: (err) => err instanceof Lost,
    staleOf: (err) => (err instanceof Stale ? err.stale : null),
    currentHashes: async () => new Map(srv.files),
    askStale: async (paths) => {
      asked.push(paths);
      return over.answers?.shift() ?? assert.fail('묻지 말아야 한다');
    },
    assertAlive: over.alive ?? (() => undefined),
  });
  return { promise, asked, waits: () => waits };
}

const NEW = { path: '새.txt', blobHash: 'n1', seen: null };
const EDIT = { path: '고침.txt', blobHash: 'e2', seen: 'e1' };

describe('commitUploaded — 연결이 끊길 때', () => {
  it('닿지 못한 커밋은 기다렸다 다시 보낸다', async () => {
    const srv = server({ '고침.txt': 'e1' });
    srv.losses.push('before', 'before');
    const { promise, waits } = run(srv, [NEW, EDIT]);
    assert.deepEqual(await promise, {
      commit: { snapshotId: 's', unchanged: false, added: 1, updated: 1, deleted: 0 },
      leftOut: [],
    });
    assert.equal(waits(), 2);
  });

  it('반영되고 응답만 잃었으면, 다시 보낸 커밋이 자기 결과를 남의 변경으로 보지 않는다', async () => {
    const srv = server({ '고침.txt': 'e1' });
    srv.losses.push('after');
    const { promise, asked } = run(srv, [NEW, EDIT]);
    const { commit, leftOut } = await promise;
    assert.deepEqual([commit?.added, commit?.updated, commit?.unchanged], [1, 1, false], '올라간 수를 그대로 알린다');
    assert.deepEqual(leftOut, []);
    assert.deepEqual(asked, []);
  });

  it('본 것을 모르면(seen 없음) expect 없이 보내고, 응답을 잃어도 성공이다', async () => {
    const srv = server({});
    srv.losses.push('after');
    const { promise } = run(srv, [{ path: 'a', blobHash: 'h' }]);
    assert.equal((await promise).commit?.snapshotId, 's');
    assert.ok(srv.sent.every((changes) => !('expect' in changes[0])));
  });

  it('창이 끝나면 마지막 연결 오류로 끝난다', async () => {
    const srv = server({});
    srv.losses.push('before', 'before', 'before');
    await assert.rejects(run(srv, [NEW], { waits: 2 }).promise, Lost);
  });

  it('기다리는 사이 서버를 바꾸면 다른 서버로 보내지 않는다', async () => {
    const srv = server({});
    srv.losses.push('before');
    let abandoned = false;
    const { promise } = run(srv, [NEW], {
      onWait: () => (abandoned = true),
      alive: () => {
        if (abandoned) throw new Error('그만둠');
      },
    });
    await assert.rejects(promise, /그만둠/);
    assert.equal(srv.sent.length, 1);
  });

  it('다른 실패는 다시 보내지 않는다', async () => {
    const srv = { ...server({}), commit: () => Promise.reject(new Refused()) };
    const { promise, waits } = run(srv, [NEW]);
    await assert.rejects(promise, Refused);
    assert.equal(waits(), 0);
  });
});

describe('commitUploaded — 올리는 사이 다른 사람이 바꿨을 때', () => {
  it('덮어쓰기를 고르면 바뀐 파일 이름만 한 번 묻고 모두 반영한다', async () => {
    const srv = server({ '고침.txt': '남의것' });
    const { promise, asked } = run(srv, [NEW, EDIT], { answers: ['overwrite'] });
    const { commit, leftOut } = await promise;
    assert.deepEqual(asked, [['고침.txt']]);
    assert.deepEqual([commit?.added, commit?.updated], [1, 1]);
    assert.deepEqual(leftOut, []);
    assert.equal(srv.files.get('고침.txt'), 'e2');
    assert.equal(srv.sent[1].find((c) => c.path === '고침.txt')!.expect, '남의것', '덮어쓰기로 한 것은 그때 본 내용까지다');
    assert.equal(srv.sent[1].find((c) => c.path === '새.txt')!.expect, null, '묻지 않은 파일은 그대로 지킨다');
  });

  it('빼기를 고르면 남의 것은 그대로 두고 나머지만 반영한다', async () => {
    const srv = server({ '고침.txt': '남의것' });
    const { promise } = run(srv, [NEW, EDIT], { answers: ['skip'] });
    const { commit, leftOut } = await promise;
    assert.deepEqual(leftOut, ['고침.txt']);
    assert.equal(commit?.added, 1);
    assert.equal(srv.files.get('고침.txt'), '남의것');
  });

  it('덮어쓰기로 한 뒤 응답을 잃은 사이 또 바뀌었으면 다시 묻는다', async () => {
    const srv = server({ 'a.txt': 'theirs1' });
    srv.losses.push(null, 'after');
    const { promise, asked } = run(srv, [{ path: 'a.txt', blobHash: 'mine', seen: 'old' }], {
      answers: ['overwrite', 'skip'],
      onWait: () => srv.files.set('a.txt', 'theirs2'),
    });
    const { leftOut } = await promise;
    assert.deepEqual(asked, [['a.txt'], ['a.txt']]);
    assert.deepEqual(leftOut, ['a.txt']);
    assert.equal(srv.files.get('a.txt'), 'theirs2');
  });

  it('응답을 잃은 커밋으로 올라간 파일은, 다른 파일을 뺀 뒤에도 올라간 것으로 센다', async () => {
    const srv = server({ 'a.txt': 'a0', 'b.txt': 'b0' });
    srv.losses.push('after');
    const { promise } = run(
      srv,
      [
        { path: 'a.txt', blobHash: 'a1', seen: 'a0' },
        { path: 'b.txt', blobHash: 'b1', seen: 'b0' },
      ],
      { answers: ['skip'], onWait: () => srv.files.set('b.txt', 'b-theirs') },
    );
    const { commit, leftOut } = await promise;
    assert.deepEqual(leftOut, ['b.txt']);
    assert.equal(commit?.updated, 1);
    assert.equal(commit?.unchanged, false);
  });

  it('모두 뺐으면 커밋하지 않는다', async () => {
    const srv = server({ '고침.txt': '남의것' });
    assert.deepEqual(await run(srv, [EDIT], { answers: ['skip'] }).promise, { commit: null, leftOut: ['고침.txt'] });
    assert.equal(srv.sent.length, 1);
  });

  it('남이 같은 내용을 올렸으면 묻지 않고 나머지를 반영한다', async () => {
    const srv = server({ '고침.txt': 'e2' });
    const { promise, asked } = run(srv, [NEW, EDIT]);
    assert.equal((await promise).commit?.added, 1);
    assert.deepEqual(asked, []);
  });

  it('응답을 잃은 뒤 남이 한 파일을 또 바꿨으면 그 파일만 묻는다', async () => {
    const srv = server({ '고침.txt': 'e1' });
    srv.losses.push('after');
    const { promise, asked } = run(srv, [NEW, EDIT], { answers: ['skip'], onWait: () => srv.files.set('고침.txt', '남의것') });
    assert.deepEqual((await promise).leftOut, ['고침.txt']);
    assert.deepEqual(asked, [['고침.txt']]);
  });
});
