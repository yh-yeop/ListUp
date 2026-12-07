/**
 * 사람이 적은 서버 주소를 확인해 볼 주소 후보로 — 순수 함수(app/test 가 node 에서 검사한다).
 *
 * 받는 사람은 보통 "192.168.0.10" 이나 "<내 노드>.<tailnet>.ts.net" 처럼 일부만 받아 적는다. 예전에는
 * http(s):// 와 포트까지 다 적어야 해서 여기서 막혔다. 앞에 올수록 그럴듯한 후보이고, 화면은 모두
 * 확인해 본 뒤 앞에서부터 처음 닿은 것을 쓴다.
 */

/** ListUp 서버의 기본 포트(`LISTUP_PORT`, PC 앱 기본값과 같다). */
export const DEFAULT_SERVER_PORT = 4000;

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const HOST_PORT_PATH = /^([^\s/:?#]+)(?::(\d{1,5}))?(\/\S*)?$/;

/** 공유기 안·이 기기 주소처럼 보통 http 로 바로 여는 곳. */
function looksLocal(host: string): boolean {
  const lower = host.toLowerCase();
  return IPV4.test(lower) || lower === 'localhost' || lower.endsWith('.local') || !lower.includes('.');
}

export function serverUrlCandidates(raw: string): string[] {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return [];
  if (/^https?:\/\//i.test(trimmed)) {
    return /^https?:\/\/[^\s/]+(\/\S*)?$/i.test(trimmed) ? [trimmed] : [];
  }
  const match = HOST_PORT_PATH.exec(trimmed);
  if (!match) return [];
  const [, host, port, path = ''] = match;
  if (port) {
    const hostPort = `${host}:${port}${path}`;
    return looksLocal(host) ? [`http://${hostPort}`, `https://${hostPort}`] : [`https://${hostPort}`, `http://${hostPort}`];
  }
  if (looksLocal(host)) return [`http://${host}:${DEFAULT_SERVER_PORT}${path}`, `http://${host}${path}`];
  // 이름 있는 주소(터널·Tailscale·도메인)는 https 가 먼저다. 포트를 직접 연 서버일 수도 있어 4000 도 본다.
  return [`https://${host}${path}`, `http://${host}:${DEFAULT_SERVER_PORT}${path}`, `http://${host}${path}`];
}

/**
 * https 페이지(따로 올린 웹 클라이언트)에서 이 주소로 요청을 보낼 수 없는지 — 브라우저가 섞인 콘텐츠로 막는다.
 * 이 기기 주소(localhost·127.0.0.1·[::1])는 브라우저가 안전한 곳으로 봐서 http 여도 열어 준다.
 * pageProtocol 은 지금 페이지의 `location.protocol`(웹이 아니면 null).
 */
export function isMixedContentBlocked(pageProtocol: string | null, url: string): boolean {
  if (pageProtocol !== 'https:') return false;
  const match = /^http:\/\/(\[[^\]]+\]|[^\s/:?#]+)/i.exec(url);
  if (!match) return false;
  const host = match[1].toLowerCase();
  return !(host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host));
}

/**
 * 한꺼번에 시작한 확인들 가운데 **앞에서부터 처음 닿은 것**을, 정해지는 즉시 돌려준다. 모두 안 닿으면 null.
 *
 * 전부 끝나기를 기다리면(Promise.all) 가장 느린 후보만큼 걸린다 — 이름 있는 주소는 https 가 바로 답해도
 * 닫힌 4000 포트 후보가 시간 초과(5초)를 다 채웠다. 순서(앞 후보 우선)는 그대로다: 앞 후보가 아직 확인
 * 중이면 뒤 후보가 먼저 닿아도 앞 후보를 기다린다. 실패(reject)한 확인은 닿지 않은 것으로 본다.
 */
export async function firstReachable<T>(
  pending: readonly Promise<T>[],
  isHit: (value: T) => boolean,
): Promise<{ index: number; value: T } | null> {
  // 먼저 돌려준 뒤 남은 확인이 실패해도 처리되지 않은 거부로 남지 않게 한다.
  for (const check of pending) check.catch(() => {});
  for (const [index, check] of pending.entries()) {
    try {
      const value = await check;
      if (isHit(value)) return { index, value };
    } catch {
      // 닿지 않은 것으로 보고 다음 후보로.
    }
  }
  return null;
}
