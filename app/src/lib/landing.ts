/**
 * 들어가자마자 열 곳 — 기기 연결을 마쳤을 때 저장소 목록 대신 내 파일함부터 연다.
 *
 * 서버에 새로 들어가면 스택을 비우고 첫 화면(app/index.tsx)으로 가므로(serverGeneration), 그 화면이 읽을 수 있게
 * 모듈에 잠깐 둔다. 첫 화면은 한 번 더 그려질 수 있어(보호 라우트) 읽기만 하고, 도착한 화면이 지운다 —
 * 초대 코드를 들고 가는 방식(lib/pure/pending-invite.ts)과 같다.
 */
export type Landing = 'inbox';

let landing: Landing | null = null;

export function setLanding(next: Landing): void {
  landing = next;
}

export function peekLanding(): Landing | null {
  return landing;
}

export function clearLanding(): void {
  landing = null;
}
