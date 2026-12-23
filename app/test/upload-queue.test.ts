import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SMALL_FILE_BYTES,
  runUploadQueue,
  type QueueProgress,
  type UploadFailureKind,
} from '../src/lib/pure/upload-queue';

interface Item {
  name: string;
  size: number;
}

const BIG = SMALL_FILE_BYTES + 1;
const small = (...names: string[]): Item[] => names.map((name) => ({ name, size: 100 }));
const flush = () => new Promise((resolve) => setImmediate(resolve));

class Fail extends Error {
  constructor(readonly kind: UploadFailureKind) {
    super(`이유 ${kind}`);
  }
}

/** 손으로 끝내는 가짜 업로더 — 언제 무엇이 끝나는지를 시험이 정한다. */
function queue(items: Item[]) {
  const started: string[] = [];
  const open = new Map<
    string,
    { done: () => void; fail: (kind: UploadFailureKind) => void; sent: (bytes: number, phase?: 'sending' | 'finishing') => void }
  >();
  const progress: QueueProgress[] = [];
  let mostActive = 0;
  let cancelled = false;
  const result = runUploadQueue<Item, string>({
    items,
    describe: (item) => item,
    upload: (item, onSent) =>
      new Promise<string>((resolve, reject) => {
        started.push(item.name);
        const close = () => open.delete(item.name);
        open.set(item.name, {
          done: () => (close(), resolve(`blob:${item.name}`)),
          fail: (kind) => (close(), reject(new Fail(kind))),
          sent: (bytes, phase = 'sending') => onSent(bytes, phase),
        });
        mostActive = Math.max(mostActive, open.size);
      }),
    classify: (err) => ({ kind: (err as Fail).kind, message: (err as Fail).message }),
    isCancelled: () => cancelled,
    onProgress: (p) => progress.push(p),
  });
  return {
    result,
    started,
    open,
    progress,
    most: () => mostActive,
    /** 멈추기 — signal 이 끊기면 보내던 파일이 모두 cancelled 로 끝난다. */
    cancel: () => {
      cancelled = true;
      for (const file of [...open.values()]) file.fail('cancelled');
    },
  };
}

const names = (list: { item: Item }[]) => list.map(({ item }) => item.name);

describe('runUploadQueue — 차례', () => {
  it('작은 파일은 셋까지 함께, 하나가 끝나면 다음을 시작한다', async () => {
    const q = queue(small('a', 'b', 'c', 'd', 'e'));
    await flush();
    assert.deepEqual(q.started, ['a', 'b', 'c']);
    q.open.get('b')!.done();
    await flush();
    assert.deepEqual(q.started, ['a', 'b', 'c', 'd']);
    for (const name of ['d', 'c', 'a']) q.open.get(name)!.done();
    await flush();
    q.open.get('e')!.done();
    const outcome = await q.result;
    assert.deepEqual(names(outcome.uploaded), ['a', 'b', 'c', 'd', 'e'], '끝난 차례와 상관없이 고른 차례');
    assert.equal(outcome.uploaded[1].result, 'blob:b');
    assert.equal(q.most(), 3);
  });

  it('큰 파일은 혼자 — 앞의 작은 파일이 다 끝난 뒤에, 끝나기 전에는 아무것도 시작하지 않는다', async () => {
    const q = queue([...small('a', 'b'), { name: 'BIG', size: BIG }, ...small('c')]);
    await flush();
    assert.deepEqual(q.started, ['a', 'b']);
    q.open.get('a')!.done();
    await flush();
    assert.deepEqual(q.started, ['a', 'b'], 'b 가 아직 가는 중');
    q.open.get('b')!.done();
    await flush();
    assert.deepEqual(q.started, ['a', 'b', 'BIG']);
    q.open.get('BIG')!.done();
    await flush();
    assert.deepEqual(q.started, ['a', 'b', 'BIG', 'c']);
    q.open.get('c')!.done();
    assert.equal((await q.result).uploaded.length, 4);
  });

  it('파일 하나의 실패는 나머지를 막지 않는다', async () => {
    const q = queue(small('a', 'b', 'c', 'd'));
    await flush();
    q.open.get('a')!.fail('failed');
    await flush();
    for (const name of ['b', 'c', 'd']) q.open.get(name)!.done();
    const outcome = await q.result;
    assert.deepEqual(outcome.failures, [{ item: { name: 'a', size: 100 }, message: '이유 failed' }]);
    assert.deepEqual(names(outcome.uploaded), ['b', 'c', 'd']);
    assert.equal(outcome.cancelled || outcome.offline, false);
  });
});

describe('runUploadQueue — 그만둘 때', () => {
  it('멈추면 다 올린 것만 남고, 끊은 것과 시작하지 않은 것은 실패로도 세지 않는다', async () => {
    const q = queue(small('a', 'b', 'c', 'd', 'e'));
    await flush();
    q.open.get('a')!.done();
    await flush();
    q.cancel();
    const outcome = await q.result;
    assert.equal(outcome.cancelled, true);
    assert.deepEqual(names(outcome.uploaded), ['a']);
    assert.deepEqual(outcome.failures, []);
    assert.deepEqual(q.started, ['a', 'b', 'c', 'd'], 'e 는 시작하지 않는다');
  });

  it('마지막 파일까지 끝난 뒤의 멈춤은 멈춤이 아니다', async () => {
    const q = queue(small('a'));
    await flush();
    q.open.get('a')!.done();
    const outcome = await q.result;
    q.cancel();
    assert.equal(outcome.cancelled, false);
  });

  it('연결이 끊기면 새로 시작하지 않고, 함께 보내던 것은 끝까지 기다린다', async () => {
    const q = queue(small('a', 'b', 'c', 'd', 'e'));
    await flush();
    q.open.get('b')!.fail('offline');
    await flush();
    assert.deepEqual(q.started, ['a', 'b', 'c']);
    q.open.get('a')!.done();
    q.open.get('c')!.fail('offline');
    const outcome = await q.result;
    assert.equal(outcome.offline, true);
    assert.equal(outcome.cancelled, false);
    assert.deepEqual(names(outcome.uploaded), ['a']);
    assert.deepEqual(outcome.failures.map((f) => [f.item.name, f.message]), [
      ['b', '이유 offline'],
      ['c', '이유 offline'],
      ['d', '연결이 끊겨 보내지 못했습니다'],
      ['e', '연결이 끊겨 보내지 못했습니다'],
    ]);
  });

  it('권한이 없으면(401·403) 나머지는 보내지 않고 권한 없음으로', async () => {
    const q = queue(small('a', 'b', 'c', 'd'));
    await flush();
    for (const name of ['a', 'b', 'c']) q.open.get(name)!.fail('denied');
    const outcome = await q.result;
    assert.deepEqual(q.started, ['a', 'b', 'c']);
    assert.equal(outcome.failures.length, 4);
    assert.equal(outcome.failures[3].message, '권한 없음');
  });

  it('401 로 세션이 끊겨 멈추면(전송 스토어가 signal 을 끊음) 실패 목록을 만들지 않는다', async () => {
    const q = queue(small('a', 'b', 'c', 'd'));
    await flush();
    q.cancel();
    const outcome = await q.result;
    assert.equal(outcome.cancelled, true);
    assert.deepEqual(outcome.failures, []);
  });
});

describe('runUploadQueue — 진행', () => {
  it('함께 보내는 파일의 바이트를 더하고, 되돌아가도 줄지 않는다', async () => {
    const q = queue(small('a', 'b', 'c', 'd'));
    await flush();
    q.open.get('a')!.sent(60);
    q.open.get('b')!.sent(50);
    assert.equal(q.progress.at(-1)!.sentBytes, 110);
    q.open.get('b')!.sent(0);
    assert.equal(q.progress.at(-1)!.sentBytes, 110, '끊겨 되돌아가도 막대는 그대로');
    q.open.get('b')!.sent(100);
    q.open.get('b')!.done();
    await flush();
    q.open.get('a')!.sent(1000);
    for (const name of ['a', 'c', 'd']) q.open.get(name)!.done();
    await q.result;
    let last = 0;
    for (const p of q.progress) {
      assert.ok(p.sentBytes >= last && p.sentBytes <= p.totalBytes, `${last} → ${p.sentBytes}`);
      last = p.sentBytes;
      assert.equal(p.totalFiles, 4);
    }
  });

  it('이름은 먼저 시작한 파일로 고정되고, 모두 마무리 중일 때만 마무리로 보인다', async () => {
    const q = queue(small('a', 'b'));
    await flush();
    q.open.get('b')!.sent(100, 'finishing');
    assert.deepEqual([q.progress.at(-1)!.current, q.progress.at(-1)!.phase, q.progress.at(-1)!.activeFiles], ['a', 'sending', 2]);
    q.open.get('a')!.sent(100, 'finishing');
    assert.equal(q.progress.at(-1)!.phase, 'finishing');
    q.open.get('a')!.done();
    q.open.get('b')!.done();
    await q.result;
  });
});
