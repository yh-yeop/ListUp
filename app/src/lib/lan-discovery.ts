import * as Network from 'expo-network';
import { Platform } from 'react-native';
import { checkServer } from '../state/servers';
import { desktopBridge } from './desktop';
import {
  ipv4OfUrl,
  isPrivateIpv4,
  LAN_PROBE_CONCURRENCY,
  LAN_PROBE_TIMEOUT_MS,
  lanProbeUrls,
  parseLanPorts,
  type FoundServer,
} from './pure/lan-discovery';

export type { FoundServer } from './pure/lan-discovery';

/** 두드리는 포트. 시험용 APK 만 시험 서버 포트를 더한다(scripts/build-android.mjs). */
const PORTS = parseLanPorts(process.env.EXPO_PUBLIC_LISTUP_LAN_PORTS);
export { newFoundServers } from './pure/lan-discovery';

/**
 * 같은 네트워크의 서버를 찾을 수 있는 실행인지. 폰 앱·PC 앱만 — 웹 화면은 브라우저가 공유기 안 주소를
 * 두드리지 못하게 막고(https 페이지의 http 요청·사설망 접근 제한), 자기 주소도 알 수 없다.
 */
export function lanDiscoverySupported(): boolean {
  if (Platform.OS === 'android' || Platform.OS === 'ios') return true;
  return desktopBridge()?.host != null;
}

/** 이 기기의 공유기 안 주소들. 모르면 빈 목록. */
async function localAddresses(): Promise<string[]> {
  const host = desktopBridge()?.host;
  if (host) {
    // PC 앱은 이 PC 의 네트워크 카드 주소를 서버 상태(lanUrls)로 이미 안다 — 서버를 켜지 않았어도 채워진다.
    const status = await host.getStatus().catch(() => null);
    return (status?.lanUrls ?? []).map(ipv4OfUrl).filter((ip): ip is string => ip !== null);
  }
  if (Platform.OS === 'web') return [];
  try {
    const state = await Network.getNetworkStateAsync();
    // 모바일 데이터면 훑지 않는다 — 통신사 망의 남의 기기를 두드리게 된다.
    if (state.type !== Network.NetworkStateType.WIFI && state.type !== Network.NetworkStateType.ETHERNET) return [];
    const ip = await Network.getIpAddressAsync();
    return isPrivateIpv4(ip) ? [ip] : [];
  } catch {
    return [];
  }
}

export type DiscoveryResult =
  /** 다 훑었다. */
  | { status: 'done' }
  /** 와이파이가 아니거나 주소를 몰라 훑지 않았다. */
  | { status: 'no-network' }
  | { status: 'cancelled' };

/**
 * 같은 네트워크의 ListUp 서버를 찾는다. 찾을 때마다 onFound 를 부른다(다 찾기를 기다리지 않게).
 * 들어갈 수 있는 서버(ok)만 알린다 — 버전이 안 맞는 서버는 눌러도 들어가지 못한다.
 * 이 기기 자신의 주소는 lanProbeUrls 가 빼므로, PC 앱이 연 자기 서버는 찾은 목록에 나오지 않는다(위의 「이 PC 서버」 카드에 있다).
 */
export async function discoverLanServers(
  onFound: (server: FoundServer) => void,
  signal?: AbortSignal,
): Promise<DiscoveryResult> {
  const addresses = await localAddresses();
  if (signal?.aborted) return { status: 'cancelled' };
  const queue = lanProbeUrls(addresses, PORTS);
  if (queue.length === 0) return { status: 'no-network' };

  let next = 0;
  const worker = async () => {
    while (!signal?.aborted && next < queue.length) {
      const url = queue[next];
      next += 1;
      const check = await checkServer(url, signal, LAN_PROBE_TIMEOUT_MS);
      if (check.status === 'ok' && !signal?.aborted) {
        onFound({ url, name: check.name, version: check.version, instanceId: check.instanceId });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LAN_PROBE_CONCURRENCY, queue.length) }, worker));
  return signal?.aborted ? { status: 'cancelled' } : { status: 'done' };
}
