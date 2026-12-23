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
