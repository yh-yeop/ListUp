/** 이 PC 서버를 저절로 켤지의 판단 — Electron 없이 시험하는 순수 함수만 둔다 (desktop/test/host-policy.test.ts). */

export interface StartupInput {
  /** Windows 로그인 때 창 없이 켜졌다(--hidden). */
  hidden: boolean;
  /** 읽지 못했으면 null. */
  settings: { autoStart: boolean; resumeServerAfterUpdate: boolean } | null;
  /** 설정이 깨져 기본값으로 시작했다는 안내, 또는 읽지 못한 이유. */
  problem: string | null;
}

/**
 * 앱을 켤 때 서버도 켤지. 설정을 제대로 읽지 못했으면 켜지 않는다 — 데이터 폴더를 옮겨 둔 사람에게 기본 폴더의
 * 빈 서버를 열어 주면, 들어오던 사람들에게는 계정과 파일이 모두 사라진 것으로 보인다.
 */
export function startupPlan({ hidden, settings, problem }: StartupInput): { start: boolean; blocked: string | null } {
  const wanted = hidden || settings === null || settings.autoStart || settings.resumeServerAfterUpdate;
  if (problem !== null || settings === null) return { start: false, blocked: wanted ? problem : null };
  return { start: wanted, blocked: null };
}

/** 이 시간 안에 이만큼 다시 켜 봤으면 그만둔다 — 켜지자마자 죽는 서버를 끝없이 되살리지 않게. */
export const RESTART_WINDOW_MS = 10 * 60 * 1000;
const RESTART_DELAYS_MS = [2_000, 10_000, 30_000];

/**
 * 서버가 예기치 않게 멈췄을 때 다시 켤지. `restarts` 는 지금까지 다시 켠 때(ms)들.
 * 몇 ms 뒤에 켤지와 다음에 넘길 목록을 준다. 그만둘 때면 delayMs 가 null.
 */
export function nextRestart(restarts: number[], now: number): { delayMs: number | null; restarts: number[] } {
  const recent = restarts.filter((at) => now - at < RESTART_WINDOW_MS);
  if (recent.length >= RESTART_DELAYS_MS.length) return { delayMs: null, restarts: recent };
  return { delayMs: RESTART_DELAYS_MS[recent.length], restarts: [...recent, now] };
}
