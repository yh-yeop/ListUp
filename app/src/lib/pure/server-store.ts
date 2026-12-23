import type { User } from '@listup/shared';

/**
 * 서버 목록의 모양과, 저장된 값·예전 키를 목록으로 읽는 규칙 — 플랫폼 import 가 없는 순수 함수(app/test 가
 * node 에서 바로 불러 검사한다). 저장(AsyncStorage)과 기본 주소·빌드 모드는 state/servers.ts 가 넘겨준다.
 */

export const DEFAULT_SERVER_ID = 'default';

/** 서버 목록 이전의 저장 키. 첫 실행 때 목록으로 옮기고 지운다. */
export const LEGACY_KEYS = {
  apiUrl: 'listup.apiUrl',
  token: 'listup.token',
  user: 'listup.user',
} as const;

export interface ServerEntry {
  id: string;
  /** 사용자가 넣은 주소. 기본 서버는 쓰지 않는다(serverUrl 로 읽는다). */
  url: string;
  /** 사용자가 붙인 이름. */
  label: string | null;
  token: string | null;
  /** 마지막으로 확인한 사용자 — 서버에 닿지 못할 때 세션을 잇는 데 쓴다. */
  user: User | null;
  lastUsedAt: number | null;
  /**
   * 이 서버에서 직접 로그아웃했는지. 그러면 저장된 로그인 정보로 자동 로그인하지 않는다 — 다른
   * 계정으로 들어갈 길을 남긴다. 다시 로그인하면 꺼진다.
   */
  signedOut: boolean;
  /**
   * 같은 서버의 다른 주소(공유기 안 주소·터널 주소) — 기기 연결 QR 이 함께 건넨다. 지금 주소(url)가 안 닿으면
   * 이 가운데 닿는 것으로 바꿔 붙는다(lib/pure/server-address.ts). 없으면 주소는 하나뿐이다.
   */
  altUrls?: string[];
  /**
   * 서버가 health 로 알려 준 식별값. 다른 주소로 바꿔 붙기 전에 "정말 같은 서버인지" 이 값으로 견준다 —
   * 주소만 같은 남의 서버에 토큰을 보내지 않게. 모르면(옛 서버·직접 더한 서버) 주소를 바꾸지 않는다.
   */
  instanceId?: string | null;
}

export interface ServerStore {
  version: 1;
  /** 지금 서버. 클라이언트 모드에서는 아직 고르지 않았으면 null. */
  activeId: string | null;
  servers: ServerEntry[];
}

export function isDefaultServer(entry: ServerEntry): boolean {
  return entry.id === DEFAULT_SERVER_ID;
}

/** 아무것도 저장되지 않았을 때의 목록. 클라이언트 모드(isClient)에는 기본 서버가 없다. */
export function emptyStore(isClient: boolean): ServerStore {
  return isClient
    ? { version: 1, activeId: null, servers: [] }
    : { version: 1, activeId: DEFAULT_SERVER_ID, servers: [defaultEntry()] };
}

function defaultEntry(): ServerEntry {
  return {
    id: DEFAULT_SERVER_ID,
    url: '',
    label: null,
    token: null,
    user: null,
    lastUsedAt: null,
    signedOut: false,
  };
}

function readUser(value: unknown): User | null {
  if (!value || typeof value !== 'object') return null;
  return typeof (value as Partial<User>).id === 'string' ? (value as User) : null;
}

function readEntry(value: unknown): ServerEntry | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== 'string' || typeof raw.url !== 'string') return null;
  return {
    id: raw.id,
    url: raw.url,
    label: typeof raw.label === 'string' && raw.label ? raw.label : null,
    token: typeof raw.token === 'string' && raw.token ? raw.token : null,
    user: readUser(raw.user),
    lastUsedAt: typeof raw.lastUsedAt === 'number' ? raw.lastUsedAt : null,
    signedOut: raw.signedOut === true,
    ...readAddresses(raw),
  };
}

/** 다른 주소·식별값은 있을 때만 싣는다 — 없는 항목의 모양은 예전 그대로다. */
function readAddresses(raw: Record<string, unknown>): Pick<ServerEntry, 'altUrls' | 'instanceId'> {
  const alts = Array.isArray(raw.altUrls)
    ? raw.altUrls.filter((item): item is string => typeof item === 'string' && /^https?:\/\//i.test(item))
    : [];
  const instanceId = typeof raw.instanceId === 'string' && raw.instanceId ? raw.instanceId : null;
  return {
    ...(alts.length > 0 ? { altUrls: alts } : {}),
    ...(instanceId ? { instanceId } : {}),
  };
}

/**
 * 저장된 값을 읽어 불변식을 맞춘다 — activeId 는 목록 안을 가리킨다. 서버 모드에서는 기본 서버가
 * 맨 앞에 있고, 클라이언트 모드에서는 기본 서버가 없다. 읽을 수 없으면 null(예전 키에서 옮긴다).
 */
export function readStore(raw: string, isClient: boolean): ServerStore | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const { activeId, servers } = parsed as { activeId?: unknown; servers?: unknown };
  if (!Array.isArray(servers)) return null;

  const seen = new Set<string>();
  const entries: ServerEntry[] = [];
  for (const item of servers) {
    const entry = readEntry(item);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  const rest = entries.filter((entry) => !isDefaultServer(entry));
  const list = isClient ? rest : [entries.find(isDefaultServer) ?? defaultEntry(), ...rest];
  const valid = typeof activeId === 'string' && list.some((entry) => entry.id === activeId);
  const active = valid ? (activeId as string) : isClient ? null : DEFAULT_SERVER_ID;
  return { version: 1, activeId: active, servers: list };
}

/**
 * 저장된 목록에 이 탭의 변경 하나를 적용한다 — 웹에서는 탭마다 목록의 사본을 들고 있어, 제 사본을 통째로 쓰면 다른 탭이 그
 * 사이 저장한 것(새 토큰·더한 서버)이 사라졌다. 쓸 때마다 지금 저장된 것(stored)을 읽어 거기에 변경만 얹는다.
 *
 * 지금 서버(activeId)는 이 탭의 것을 지킨다 — 다른 탭에서 서버를 바꿔도 이 탭의 요청이 갈 곳은 그대로다. 이 탭이 쓰는 서버를
 * 다른 탭이 지웠으면 항목은 되살리되 토큰은 빼고 — 쓰던 화면이 갈 곳을 잃지 않게 하면서, 지운 로그인은 지운 대로 둔다.
 * 저장된 것을 읽지 못했으면(stored null) 이 탭의 사본으로 한다.
 */
export function applyToStored(
  stored: ServerStore | null,
  mine: ServerStore,
  change: (current: ServerStore) => ServerStore,
): ServerStore {
  if (!stored) return change(mine);
  const own = mine.servers.find((entry) => entry.id === mine.activeId);
  const missing = own !== undefined && !stored.servers.some((entry) => entry.id === own.id);
  return change({
    ...stored,
    activeId: mine.activeId,
    servers: missing ? [...stored.servers, { ...own, token: null, user: null }] : stored.servers,
  });
}

/** 서버가 거절한(401) 그 토큰만 지운다. 그 사이 새로 받은 토큰은 건드리지 않는다. */
export function dropToken(store: ServerStore, token: string): ServerStore {
  return {
    ...store,
    servers: store.servers.map((entry) => (entry.token === token ? { ...entry, token: null, user: null } : entry)),
  };
}

export interface LegacyContext {
  /** 설치형 클라이언트 빌드인지(IS_CLIENT_BUILD). */
  isClient: boolean;
  /** 앱이 정한 기본 서버 주소(DEFAULT_API_BASE_URL). */
  defaultUrl: string;
  newId: () => string;
  now: number;
}

/**
 * 서버 목록 이전에 쓰던 키 셋(주소·토큰·사용자 — LEGACY_KEYS 이름 → 값)을 목록 하나로 옮긴다.
 * 쓰던 사람이 로그아웃되면 안 된다 — 주소를 바꾸지 않았으면 기본 서버에, 바꿨으면 그 주소의
 * 항목에 토큰을 넣고 그 항목을 지금 서버로 둔다.
 */
export function storeFromLegacy(values: Record<string, string | null>, context: LegacyContext): ServerStore {
  const legacyUrl = values[LEGACY_KEYS.apiUrl]?.replace(/\/+$/, '') || null;
  const token = values[LEGACY_KEYS.token] || null;
  let user: User | null = null;
  try {
    user = readUser(JSON.parse(values[LEGACY_KEYS.user] ?? 'null'));
  } catch {
    user = null;
  }

  const base = defaultEntry();
  if (!legacyUrl || legacyUrl === context.defaultUrl) {
    // 클라이언트 모드에는 기본 서버가 없다. 주소를 바꾼 적이 없다면 옮길 서버도 없다.
    if (context.isClient) return emptyStore(true);
    return {
      version: 1,
      activeId: DEFAULT_SERVER_ID,
      servers: [{ ...base, token, user: token ? user : null }],
    };
  }
  const custom: ServerEntry = {
    id: context.newId(),
    url: legacyUrl,
    label: null,
    token,
    user: token ? user : null,
    lastUsedAt: token ? context.now : null,
    signedOut: false,
  };
  return { version: 1, activeId: custom.id, servers: context.isClient ? [custom] : [base, custom] };
}
