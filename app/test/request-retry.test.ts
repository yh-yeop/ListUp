import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_REQUEST_RETRIES,
  RETRY_BUDGET_MS,
  isConnectionLoss,
  isTransientStatus,
  retryDelayMs,
  shouldRetryRequest,
  type RetryQuestion,
} from '../src/lib/pure/request-retry';

/** 연결이 끊겨 처음 실패한 조회 — 다시 보내는 기본 사례. */
const failed = (over: Partial<RetryQuestion> = {}): RetryQuestion => ({
  method: 'GET',
  attempt: 0,
  status: 0,
  timedOut: false,
  hasCallerSignal: false,
  hasBody: false,
  optedOut: false,
  elapsedMs: 50,
  ...over,
});

describe('shouldRetryRequest', () => {
  it('조회가 연결 실패·프록시 오류(502·503·504)로 실패하면 다시 보낸다', () => {
    assert.equal(shouldRetryRequest(failed()), true);
    assert.equal(shouldRetryRequest(failed({ method: undefined })), true, '메서드가 없으면 GET');
    for (const status of [502, 503, 504]) assert.equal(shouldRetryRequest(failed({ status })), true, String(status));
  });

  it('바꾸는 요청은 절대 다시 보내지 않는다 — 서버가 이미 받았을 수 있다', () => {
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      assert.equal(shouldRetryRequest(failed({ method })), false, method);
      assert.equal(shouldRetryRequest(failed({ method, status: 503 })), false, `${method} 503`);
    }
    assert.equal(shouldRetryRequest(failed({ hasBody: true })), false, '본문이 있는 요청');
  });

  it('4xx 와 500 은 다시 보내지 않는다', () => {
    for (const status of [400, 401, 403, 404, 409, 413, 429, 500]) {
      assert.equal(shouldRetryRequest(failed({ status })), false, String(status));
    }
  });

  it('시간 초과는 다시 보내지 않는다 — 30초를 또 기다리게 된다', () => {
    assert.equal(shouldRetryRequest(failed({ timedOut: true })), false);
  });

  it('호출자가 signal 을 줬거나(취소일 수 있다) 다시 보내지 말라고 한 요청은 그대로 실패', () => {
    assert.equal(shouldRetryRequest(failed({ hasCallerSignal: true })), false);
    assert.equal(shouldRetryRequest(failed({ optedOut: true })), false);
  });

  it('두 번까지만', () => {
    assert.equal(shouldRetryRequest(failed({ attempt: MAX_REQUEST_RETRIES - 1 })), true);
    assert.equal(shouldRetryRequest(failed({ attempt: MAX_REQUEST_RETRIES })), false);
  });

  it('처음 보낸 때부터 너무 오래 걸렸으면 그만 — 오류 화면이 한참 뒤에 뜨지 않게', () => {
    assert.equal(shouldRetryRequest(failed({ elapsedMs: RETRY_BUDGET_MS - retryDelayMs(0) })), true);
    assert.equal(shouldRetryRequest(failed({ elapsedMs: RETRY_BUDGET_MS })), false);
  });

  it('기다리는 시간을 다 더해도 2초를 넘지 않는다', () => {
    let total = 0;
    for (let attempt = 0; attempt < MAX_REQUEST_RETRIES; attempt += 1) total += retryDelayMs(attempt);
    assert.ok(total <= 2000, `${total}ms`);
    assert.ok(retryDelayMs(0) < retryDelayMs(1), '뒤로 갈수록 길게');
  });
});

describe('isTransientStatus — 앞단만 답한 오류', () => {
  it('프록시와 Cloudflare 터널의 일시 오류는 연결이 끊긴 것과 같다', () => {
    for (const status of [502, 503, 504, 520, 521, 522, 523, 524, 530]) {
      assert.equal(isTransientStatus(status), true, String(status));
      assert.equal(isConnectionLoss(status), true, String(status));
      assert.equal(shouldRetryRequest(failed({ status })), true, `조회 ${status}`);
    }
    assert.equal(isConnectionLoss(0), true, '응답 없음');
  });

  it('서버가 직접 낸 오류와 거절은 아니다', () => {
    for (const status of [200, 400, 401, 403, 409, 413, 429, 500, 501, 505, 525, 526]) {
      assert.equal(isTransientStatus(status), false, String(status));
    }
    assert.equal(isTransientStatus(0), false);
  });
});
