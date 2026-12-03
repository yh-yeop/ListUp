import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PROGRESS_INTERVAL_MS,
  progressDelayMs,
  shouldEmitProgress,
  type ThrottledProgress,
} from '../src/lib/pure/transfer-throttle';

const at = (over: Partial<ThrottledProgress> = {}): ThrottledProgress => ({
  sentBytes: 1000,
  totalBytes: 10_000,
  doneFiles: 0,
  totalFiles: 2,
  current: 'a.bin',
  phase: 'sending',
  ...over,
});

describe('shouldEmitProgress', () => {
  it('첫 보고는 바로', () => {
    assert.equal(shouldEmitProgress(null, at(), 0, 0), true);
  });

  it('보낸 바이트만 달라진 보고는 간격 안에서 미룬다', () => {
    assert.equal(shouldEmitProgress(at(), at({ sentBytes: 2000 }), 1000, 1000 + PROGRESS_INTERVAL_MS - 1), false);
    assert.equal(shouldEmitProgress(at(), at({ sentBytes: 2000 }), 1000, 1050), false);
  });

  it('간격이 지나면 내보낸다', () => {
    assert.equal(shouldEmitProgress(at(), at({ sentBytes: 2000 }), 1000, 1000 + PROGRESS_INTERVAL_MS), true);
  });

  it('단계·파일이 넘어가면 간격 안이라도 바로 — 카드 제목과 멈추기 버튼이 따라간다', () => {
    const now = 1001;
    assert.equal(shouldEmitProgress(at(), at({ phase: 'finishing' }), 1000, now), true, 'phase');
    assert.equal(shouldEmitProgress(at(), at({ doneFiles: 1 }), 1000, now), true, 'doneFiles');
    assert.equal(shouldEmitProgress(at(), at({ current: 'b.bin' }), 1000, now), true, 'current');
    assert.equal(shouldEmitProgress(at(), at({ totalFiles: 3 }), 1000, now), true, 'totalFiles');
    assert.equal(shouldEmitProgress(at(), at({ totalBytes: 20_000 }), 1000, now), true, 'totalBytes');
  });

  it('다 보낸 값과 줄어든 값(받은 위치로 되돌아감)은 바로', () => {
    assert.equal(shouldEmitProgress(at(), at({ sentBytes: 10_000 }), 1000, 1001), true);
    assert.equal(shouldEmitProgress(at({ sentBytes: 5000 }), at({ sentBytes: 3000 }), 1000, 1001), true);
  });

  it('시계가 뒤로 가도 멈추지 않는다', () => {
    assert.equal(shouldEmitProgress(at(), at({ sentBytes: 2000 }), 1000, 500), true);
  });
});

describe('progressDelayMs', () => {
  it('마지막으로 내보낸 때부터 간격이 찰 때까지', () => {
    assert.equal(progressDelayMs(1000, 1030), PROGRESS_INTERVAL_MS - 30);
    assert.equal(progressDelayMs(1000, 1000 + PROGRESS_INTERVAL_MS + 5), 0);
    assert.equal(progressDelayMs(1000, 500), PROGRESS_INTERVAL_MS, '시계가 뒤로 가도 간격을 넘지 않는다');
  });
});
