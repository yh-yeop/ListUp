import type { ServerEntry } from './server-store';

/**
 * 서버 하나의 주소 여러 개 — 집에서는 공유기 안 주소, 밖에서는 터널 주소. 순수 함수(app/test 가 node 에서 검사한다).
 *
 * 기기 연결 QR 이 주소들을 함께 건네고(lib/pure/device-link.ts), 앱은 닿는 쪽으로 바꿔 붙는다. 확인(네트워크)은
 * state/servers.ts 가 하고, 여기는 "무엇을 확인하고, 결과로 어느 주소를 고를지"만 정한다.
 */

/** 서버 하나에 기억하는 다른 주소 수. QR 이 길어지지 않게, 공유기 안 주소 몇 개 + 터널이면 충분하다. */
export const MAX_ALT_URLS = 4;

/** http(s) 주소를 끝 슬래시 없이. 주소가 아니면 null. */
export function cleanAddress(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/]+(\/\S*)?$/i.test(trimmed) ? trimmed : null;
}

/**
 * 같은 네트워크 안에서만 닿는 주소인지 — 공유기 안 주소(192.168.x, 10.x, 172.16–31.x),
 * 이 기기(localhost·127.x), `.local`. 밖에 있는 사람에게 이런 주소로 링크를 보내면 열리지 않는다.
 */
export function isLocalNetworkAddress(url: string): boolean {
  const match = /^https?:\/\/(\[[^\]]+\]|[^\s/:?#]+)/i.exec(url);
  if (!match) return false;
  const host = match[1].toLowerCase();
  if (host === 'localhost' || host.endsWith('.local')) return true;
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) return false;
  const [a, b] = parts;
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** 이 기기 자신을 가리키는 주소인지 — 다른 기기에 건네면 그 기기 자신을 가리키게 된다. */
export function isLoopbackAddress(url: string): boolean {
  const match = /^https?:\/\/(\[[^\]]+\]|[^\s/:?#]+)/i.exec(url);
  if (!match) return false;
  const host = match[1].toLowerCase();
  return host === 'localhost' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host);
}

/** 겹치는 것을 빼고, 주소가 아닌 것을 버린다. 순서는 그대로. */
export function uniqueAddresses(urls: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    const url = cleanAddress(raw);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

/** 이 서버로 기억하는 모든 주소 — 지금 주소가 맨 앞. */
export function entryAddresses(entry: Pick<ServerEntry, 'url' | 'altUrls'>): string[] {
  return uniqueAddresses([entry.url, ...(entry.altUrls ?? [])]);
}

/** 그 주소가 이 서버의 주소 가운데 하나인지. */
export function hasAddress(entry: Pick<ServerEntry, 'url' | 'altUrls'>, url: string): boolean {
  return entryAddresses(entry).includes(url);
}

/**
 * 지금 주소를 `url` 로 두고 나머지(예전 지금 주소 포함)를 다른 주소로 — 기억하던 주소는 잃지 않는다.
 * `more` 는 새로 알게 된 주소들(QR 의 alt). MAX_ALT_URLS 를 넘으면 뒤의 것을 버린다.
 */
export function withPrimaryAddress<T extends Pick<ServerEntry, 'url' | 'altUrls'>>(
  entry: T,
  url: string,
  more: readonly string[] = [],
): T {
  const rest = uniqueAddresses([...more, ...entryAddresses(entry)]).filter((item) => item !== url);
  const { altUrls: _dropped, ...base } = entry;
  const next = { ...base, url } as T;
  if (rest.length > 0) next.altUrls = rest.slice(0, MAX_ALT_URLS);
  return next;
}

/** 주소 하나를 확인한 결과. sameServer 는 health 의 식별값이 기억한 값과 같았는지. */
export interface AddressProbe {
  url: string;
  reachable: boolean;
  sameServer: boolean;
}

/**
 * 확인 결과로 붙을 주소를 고른다. 바꿀 까닭이 없거나 고를 수 없으면 null(지금 주소 그대로).
 *
 * - 닿고 **같은 서버**인 주소만 후보다 — 주소만 같은 다른 서버에는 토큰을 보내지 않는다.
 * - 공유기 안 주소가 닿으면 그쪽(빠르고 터널을 거치지 않는다), 아니면 지금 주소, 그것도 안 닿으면 닿는 첫 주소.
 */
export function chooseAddress(current: string, probes: readonly AddressProbe[]): string | null {
  const usable = probes.filter((probe) => probe.reachable && probe.sameServer).map((probe) => probe.url);
  if (usable.length === 0) return null;
  const local = usable.find(isLocalNetworkAddress);
  const picked = local ?? (usable.includes(current) ? current : usable[0]);
  return picked === current ? null : picked;
}

/** 결과를 더 기다리지 않고 정해도 되는지 — 공유기 안 주소가 닿았으면 그보다 나은 답이 없다. */
export function decidedEarly(probes: readonly AddressProbe[]): boolean {
  return probes.some((probe) => probe.reachable && probe.sameServer && isLocalNetworkAddress(probe.url));
}
