/**
 * 전송 진행 보고 솎기 — 순수 판정(app/test 가 node 에서 검사한다). lib/transfer-store 의 runTransfer 가 쓴다.
 *
 * 조각을 보내는 동안 진행 이벤트가 약 50ms 마다 오고, 그때마다 스토어가 바뀌어 구독자가 다시 그렸다. 보낸
 * 바이트만 달라진 보고는 잠깐 모았다가 마지막 값만 내보낸다. 단계·파일이 넘어가는 보고는 화면(카드 제목,
 * 멈추기 버튼)과 e2e 가 바로 보아야 하므로 늦추지 않는다.
 */

/** 보낸 바이트만 달라진 보고를 내보내는 최소 간격. */
export const PROGRESS_INTERVAL_MS = 100;

/** 솎기 판정에 쓰는 진행 정보(lib/transfer 의 UploadProgress 가 이 모양이다). */
export interface ThrottledProgress {
  sentBytes: number;
  totalBytes: number;
  doneFiles: number;
  totalFiles: number;
  current: string;
  phase?: string;
}

/**
 * 이 보고를 지금 내보낼지. false 면 잠깐 뒤({@link progressDelayMs})에 그때의 마지막 값을 내보낸다.
 * @param emitted 마지막으로 내보낸 보고(아직 없으면 null)
 * @param emittedAt 그것을 내보낸 때(ms)
 */
export function shouldEmitProgress(
  emitted: ThrottledProgress | null,
  next: ThrottledProgress,
  emittedAt: number,
  now: number,
  intervalMs: number = PROGRESS_INTERVAL_MS,
): boolean {
  if (emitted === null) return true;
  if (
    emitted.phase !== next.phase ||
    emitted.doneFiles !== next.doneFiles ||
    emitted.totalFiles !== next.totalFiles ||
    emitted.totalBytes !== next.totalBytes ||
    emitted.current !== next.current
  ) {
    return true;
  }
  // 줄어든 값(끊긴 뒤 서버가 받은 위치로 되돌아감)과 다 보낸 값은 늦추면 카드가 틀린 채로 보인다.
  if (next.sentBytes < emitted.sentBytes || next.sentBytes >= next.totalBytes) return true;
  // 시계가 뒤로 갔으면(기기 시각 변경) 기다리지 않는다.
  return now < emittedAt || now - emittedAt >= intervalMs;
}

/** 미룬 보고를 내보낼 때까지 남은 시간(ms). */
export function progressDelayMs(emittedAt: number, now: number, intervalMs: number = PROGRESS_INTERVAL_MS): number {
  return Math.min(intervalMs, Math.max(0, emittedAt + intervalMs - now));
}
