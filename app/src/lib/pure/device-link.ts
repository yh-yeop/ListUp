import { MAX_ALT_URLS, cleanAddress, isLoopbackAddress, uniqueAddresses } from './server-address';

/**
 * 기기 연결 링크 — 로그인한 기기가 보여 주는 QR 의 내용. 순수 함수(app/test 가 node 에서 검사한다).
 *
 *   https://<서버>/link?code=<일회용 코드>&alt=<같은 서버의 다른 주소>…
 *
 * 어떤 카메라로 찍어도 열리게 https(http) 주소다. 서버가 주는 웹이 이 경로를 열어 「연결」을 누르게 하고,
 * 설치한 앱으로 넘기는 주소(`listup://link?server=…&code=…&alt=…`)도 그 화면이 준다(초대 링크와 같은 방식).
 */

const CODE_RE = /^[A-Za-z0-9_-]{20,128}$/;

/** 연결 코드 모양인지 — 서버가 만든 base64url. 모양이 아니면 서버에 보내지 않는다. */
export function parseLinkCode(raw: unknown): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && CODE_RE.test(value.trim()) ? value.trim() : null;
}

function query(code: string, alts: readonly string[], server?: string): string {
  const parts = [
    ...(server ? [`server=${encodeURIComponent(server)}`] : []),
    `code=${encodeURIComponent(code)}`,
    ...alts.map((alt) => `alt=${encodeURIComponent(alt)}`),
  ];
  return parts.join('&');
}

/** QR 에 담는 주소. `base` 는 폰이 열 서버 주소, `alts` 는 그 서버의 다른 주소. */
export function deviceLinkUrl(base: string, code: string, alts: readonly string[] = []): string {
  const clean = base.replace(/\/+$/, '');
  const others = uniqueAddresses(alts).filter((alt) => alt !== clean).slice(0, MAX_ALT_URLS);
  return `${clean}/link?${query(code, others)}`;
}

/** 설치한 앱에서 열기. */
export function deviceAppLink(server: string, code: string, alts: readonly string[] = []): string {
  const clean = server.replace(/\/+$/, '');
  const others = uniqueAddresses(alts).filter((alt) => alt !== clean).slice(0, MAX_ALT_URLS);
  return `listup://link?${query(code, others, clean)}`;
}

export interface DeviceLinkParams {
  code: string | null;
  /** 링크가 가리키는 서버. 서버가 준 웹으로 열렸으면 없다(지금 주소가 곧 서버). */
  server: string | null;
  alts: string[];
}

/** 화면이 받은 주소 인자(`alt` 는 하나면 문자열, 여럿이면 배열)를 정리한다. */
export function readDeviceLinkParams(params: {
  code?: string | string[];
  server?: string | string[];
  alt?: string | string[];
}): DeviceLinkParams {
  const server = cleanAddress(Array.isArray(params.server) ? params.server[0] : params.server);
  const rawAlts = params.alt === undefined ? [] : Array.isArray(params.alt) ? params.alt : [params.alt];
  const alts = uniqueAddresses(rawAlts)
    .filter((alt) => alt !== server)
    .slice(0, MAX_ALT_URLS);
  return { code: parseLinkCode(params.code), server, alts };
}

/** QR 에 담을 주소 후보 하나. */
export interface LinkAddress {
  url: string;
  /** public: 밖에서도 닿는다(터널·도메인) / lan: 같은 공유기 안에서만 */
  kind: 'public' | 'lan';
}

/**
 * 다른 기기에 건넬 수 있는 주소들 — 밖에서도 되는 주소가 먼저(폰이 어디 있든 열린다).
 * 이 기기 자신을 가리키는 주소(localhost)는 뺀다. 하나도 없으면 빈 목록 — 화면이 서버를 켜라고 안내한다.
 *
 * - current: 지금 이 앱이 붙어 있는 서버 주소
 * - lanUrls·tunnelUrl: 이 PC 가 서버일 때 PC 앱이 아는 주소(아니면 비운다)
 */
export function linkAddresses(input: {
  current: string | null;
  lanUrls?: readonly string[];
  tunnelUrl?: string | null;
  isLocal: (url: string) => boolean;
}): LinkAddress[] {
  const all = uniqueAddresses([input.tunnelUrl, input.current, ...(input.lanUrls ?? [])]).filter(
    (url) => !isLoopbackAddress(url),
  );
  const tagged = all.map((url): LinkAddress => ({ url, kind: input.isLocal(url) ? 'lan' : 'public' }));
  return [...tagged.filter((item) => item.kind === 'public'), ...tagged.filter((item) => item.kind === 'lan')];
}

/** 남은 시간을 `1:05` 처럼. 지났으면 `0:00`. */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
