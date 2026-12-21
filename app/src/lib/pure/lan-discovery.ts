/**
 * 같은 네트워크(공유기)의 ListUp 서버 찾기 — 주소 계산만. 실제 확인(health)은 lib/lan-discovery.ts.
 *
 * 방송(mDNS·UDP)은 앱에 네이티브 모듈이 더 필요하고 웹 화면에서는 아예 못 받으므로, 이 기기의 공유기 안
 * 주소가 속한 /24 대역(254개)을 서버 기본 포트로 짧게 두드려 본다. 공유기 안 주소(사설 대역)일 때만 훑는다 —
 * 공인 주소·모바일 데이터 대역을 훑으면 남의 기기를 두드리게 된다.
 */

/** 훑는 포트 — 서버(`LISTUP_PORT`)·PC 앱의 기본값. 바꾼 서버는 찾지 못한다(주소를 직접 넣는다). */
export const LAN_DISCOVERY_PORTS: readonly number[] = [4000];

/** "4000,4790" 꼴을 포트 목록으로. 비었거나 틀린 값은 버리고, 하나도 없으면 기본값. */
export function parseLanPorts(text: string | undefined): readonly number[] {
  const ports = (text ?? '')
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((port) => Number.isInteger(port) && port >= 1 && port <= 65535);
  return ports.length > 0 ? [...new Set(ports)] : LAN_DISCOVERY_PORTS;
}

/** 한 주소를 기다리는 시간. 같은 공유기 안이면 수십 ms 안에 답한다. */
export const LAN_PROBE_TIMEOUT_MS = 1500;

/** 한꺼번에 두드리는 수. 너무 많으면 폰의 소켓·공유기가 버거워한다. */
export const LAN_PROBE_CONCURRENCY = 48;

function octets(address: string): number[] | null {
  const parts = address.trim().split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  return nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? nums : null;
}

/** 공유기 안 주소(사설 IPv4: 10/8 · 172.16/12 · 192.168/16)인지. */
export function isPrivateIpv4(address: string): boolean {
  const o = octets(address);
  if (!o) return false;
  const [a, b] = o;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** http://a.b.c.d:port 꼴 주소에서 IPv4 를 꺼낸다(PC 앱의 lanUrls). 아니면 null. */
export function ipv4OfUrl(url: string): string | null {
  const match = /^https?:\/\/(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?\/?$/i.exec(url.trim());
  return match && octets(match[1]) ? match[1] : null;
}

/**
 * 이 기기 주소들(사설 대역만)로 두드려 볼 서버 주소 목록. 같은 /24 는 한 번만, 이 기기 자신은 뺀다.
 * 가까운 번호(공유기가 흔히 PC 에 주는 앞쪽)부터가 아니라 이 기기 번호에서 가까운 순으로 — 답이 빨리 오는 쪽을 먼저.
 */
export function lanProbeUrls(localAddresses: readonly string[], ports: readonly number[] = LAN_DISCOVERY_PORTS): string[] {
  const own = new Set(localAddresses.map((a) => a.trim()));
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const address of localAddresses) {
    if (!isPrivateIpv4(address)) continue;
    const o = octets(address)!;
    const prefix = `${o[0]}.${o[1]}.${o[2]}`;
    if (seen.has(prefix)) continue;
    seen.add(prefix);
    const hosts: number[] = [];
    for (let host = 1; host <= 254; host += 1) hosts.push(host);
    hosts.sort((x, y) => Math.abs(x - o[3]) - Math.abs(y - o[3]) || x - y);
    for (const host of hosts) {
      const ip = `${prefix}.${host}`;
      if (own.has(ip)) continue;
      for (const port of ports) urls.push(`http://${ip}:${port}`);
    }
  }
  return urls;
}

/** 찾은 서버 하나. */
export interface FoundServer {
  url: string;
  name: string | null;
  version: string | null;
  instanceId: string | null;
}

/**
 * 찾은 것 중 이미 기억한 서버를 뺀다 — 주소가 같거나, 식별값(instanceId)이 같으면 같은 서버다
 * (공유기 안 주소로 찾았지만 터널 주소로 기억해 둔 경우). 같은 서버를 두 주소로 찾았으면 하나만(먼저 찾은 것).
 */
export function newFoundServers(
  found: readonly FoundServer[],
  saved: readonly { addresses: readonly string[]; instanceId?: string | null }[],
): FoundServer[] {
  const savedUrls = new Set(saved.flatMap((entry) => entry.addresses));
  const savedIds = new Set(saved.map((entry) => entry.instanceId).filter((id): id is string => !!id));
  const seenIds = new Set<string>();
  const out: FoundServer[] = [];
  for (const server of found) {
    if (savedUrls.has(server.url)) continue;
    if (server.instanceId) {
      if (savedIds.has(server.instanceId) || seenIds.has(server.instanceId)) continue;
      seenIds.add(server.instanceId);
    }
    out.push(server);
  }
  return out;
}
