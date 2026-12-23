/**
 * 조회 요청을 조용히 다시 보낼지 — 순수 판정(app/test 가 node 에서 검사한다). api/client 의 request 가 쓴다.
 *
 * 터널·모바일 망이 1~2초 끊기거나 프록시가 502/503/504(Cloudflare 520~524·530) 를 한 번 내면 목록 화면이 바로 오류 자리를 띄웠다.
 * 다시 보내도 서버 상태가 바뀌지 않는 GET 만 짧게 다시 보낸다. 바꾸는 요청(POST·PATCH·DELETE·조각 올리기)은
 * 서버가 이미 받았을 수 있어(응답만 못 받은 경우) 다시 보내면 두 번 반영된다 — 절대 다시 보내지 않는다.
 */

/** 처음 보낸 것 말고 다시 보내는 최대 횟수. */
export const MAX_REQUEST_RETRIES = 2;

/**
 * 처음 보낸 때부터 이 시간을 넘기면 더 다시 보내지 않는다. 연결 실패가 바로 나지 않고 몇 초씩 걸리는 망에서
 * 재시도가 쌓여 오류 화면이 한참 뒤에 뜨는 것을 막는다.
 */
export const RETRY_BUDGET_MS = 6_000;

/** attempt 번째(0부터) 다시 보내기 전에 기다리는 시간 — 400ms, 1200ms. 다 더해도 1.6초다. */
export function retryDelayMs(attempt: number): number {
  return attempt <= 0 ? 400 : 1200;
}

/**
 * 서버가 아니라 그 앞(프록시·터널)이 잠깐 닿지 못했다는 상태 — 연결이 끊긴 것과 같이 다룬다. 502·503·504 와
 * Cloudflare 의 520~524·530(터널이 끊김). 500 은 서버가 요청을 받아 처리하다 난 오류라 여기 없다.
 */
export function isTransientStatus(status: number): boolean {
  return (status >= 502 && status <= 504) || (status >= 520 && status <= 524) || status === 530;
}

/** 연결이 끊긴 것으로 볼 실패인지 — 응답이 없었거나(0, 시간 초과 포함) 앞단만 답했다. 올리기의 재시도 창이 쓴다. */
export function isConnectionLoss(status: number): boolean {
  return status === 0 || isTransientStatus(status);
}

export interface RetryQuestion {
  /** HTTP 메서드(없으면 GET 으로 본다) */
  method?: string;
  /** 지금까지 다시 보낸 횟수 — 첫 실패 때 0 */
  attempt: number;
  /** 실패한 응답의 상태. 연결 실패·시간 초과는 0 */
  status: number;
  /** 응답을 기다리다 시간이 다 됐다(30초). 다시 보내면 그만큼 또 기다리게 된다 */
  timedOut: boolean;
  /** 호출자가 AbortSignal 을 줬다 — 끊긴 것이 사용자의 취소일 수 있고, 다시 보낼지는 호출자가 정한다 */
  hasCallerSignal: boolean;
  /** 본문(JSON·FormData)이 있다 */
  hasBody: boolean;
  /** 호출자가 다시 보내지 말라고 했다(자기 재시도 창이 있는 올리기, 시작을 늦추면 안 되는 확인) */
  optedOut: boolean;
  /** 처음 보낸 때부터 지난 시간(ms) */
  elapsedMs: number;
}

/** 실패한 요청을 다시 보낼지. 연결 실패(시간 초과 제외)와 프록시·터널의 일시 오류({@link isTransientStatus})만, GET 만, 두 번까지. */
export function shouldRetryRequest(q: RetryQuestion): boolean {
  if ((q.method ?? 'GET').toUpperCase() !== 'GET') return false;
  if (q.hasBody || q.hasCallerSignal || q.optedOut) return false;
  if (q.attempt >= MAX_REQUEST_RETRIES) return false;
  if (q.timedOut) return false;
  // 4xx 는 다시 해도 같은 답이고, 500 은 서버가 요청을 받아 처리하다 난 오류라 다시 보내 봐야 같다.
  if (!isConnectionLoss(q.status)) return false;
  return q.elapsedMs + retryDelayMs(q.attempt) <= RETRY_BUDGET_MS;
}
