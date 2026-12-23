/** 다시 앞으로 돌아왔을 때 새로 받는 간격 — 창을 오갈 때마다 서버를 두드리지 않게. */
export const RESUME_REFRESH_MS = 30_000;

/**
 * 돌아왔을 때 새로 받을지. `last` 는 마지막으로 받은 때(화면에 들어올 때 포함).
 * 기기 시계가 뒤로 갔으면(시간대·시각 맞춤) 받는 쪽으로 — 안 그러면 그만큼 오래 새로 고치지 않는다.
 */
export function shouldRefreshOnResume(last: number, now: number): boolean {
  return now - last >= RESUME_REFRESH_MS || now < last;
}
