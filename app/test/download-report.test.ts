import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runDownloads, summarizeDownloads, type DownloadOutcome } from '../src/lib/pure/download-report';

const OK: DownloadOutcome = { ok: true, message: '' };

/** 결과를 차례로 돌려주는 받기. Error 면 던진다. */
async function run(results: (DownloadOutcome | Error)[], total = results.length) {
  const asked: number[] = [];
  let pauses = 0;
  const tally = await runDownloads(
    Array.from({ length: total }, (_, i) => i),
    async (i) => {
      asked.push(i);
      const result = results[i];
      if (result instanceof Error) throw result;
      return result;
    },
    async () => void (pauses += 1),
    (err) => (err as Error).message,
  );
  return { tally, asked, pauses };
}

describe('runDownloads', () => {
  it('폴더 고르기를 취소하면 다음 파일에서 다시 묻지 않는다', async () => {
    const { tally, asked } = await run([OK, { ok: false, cancelled: true, message: '' }, OK, OK]);
    assert.deepEqual(asked, [0, 1]);
    assert.deepEqual([tally.received, tally.cancelled], [1, true]);
  });

  it('못 받은 것(ok false·오류)은 받은 것으로 세지 않고 나머지는 계속 받는다', async () => {
    const { tally, asked, pauses } = await run([OK, { ok: false, message: '저장 폴더에 쓰지 못했습니다.' }, new Error('끊김'), OK]);
    assert.equal(asked.length, 4);
    assert.equal(pauses, 3, '파일 사이마다 띄운다');
    assert.deepEqual([tally.received, tally.total, tally.reason], [2, 4, '끊김']);
  });
});

describe('summarizeDownloads', () => {
  it('다 받았을 때만 complete 이고 성공이라고 한다', () => {
    assert.deepEqual(summarizeDownloads({ total: 3, received: 3, cancelled: false }, false), {
      complete: true,
      notice: { tone: 'success', title: '3개를 받았습니다.', message: undefined },
    });
  });

  it('브라우저에는 시작만 시켰다고 말한다', () => {
    const { notice, complete } = summarizeDownloads({ total: 3, received: 3, cancelled: false }, true);
    assert.equal(complete, true);
    assert.equal(notice.title, '3개 받기를 시작했습니다.');
  });

  it('일부만 받았으면 몇 개를 받고 못 받았는지, 왜인지', () => {
    const { notice, complete } = summarizeDownloads({ total: 5, received: 3, cancelled: false, reason: '끊김' }, false);
    assert.equal(complete, false);
    assert.deepEqual(notice, { tone: 'error', title: '5개 중 2개를 받지 못했습니다.', message: '3개는 받았습니다.\n끊김' });
  });

  it('취소는 실패가 아니지만 받은 것도 아니다', () => {
    assert.equal(summarizeDownloads({ total: 4, received: 0, cancelled: true }, false).notice.title, '받지 않았습니다.');
    const some = summarizeDownloads({ total: 4, received: 1, cancelled: true }, false);
    assert.equal(some.notice.title, '받기를 그만뒀습니다 — 1/4개 받음');
    assert.equal(some.complete, false);
  });
});
