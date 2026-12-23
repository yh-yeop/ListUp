/**
 * 로그인하지 않은 채 저장소·제안 주소로 들어왔을 때 들고 가는 그 주소. 보호 라우트가 첫 화면으로 돌려보내며 주소가
 * 사라져, 로그인하고 나면 늘 저장소 목록이었다. 로그인이 끝나면 첫 화면(index)이 한 번만 그리로 보낸다.
 *
 * 초대 코드(pending-invite.ts)처럼 **그때의 서버**와 함께 든다 — 저장소 id 는 서버마다 달라, 다른 서버로 바꿔
 * 로그인했으면 꺼내지 않는다. 앱을 새로 열면 사라진다.
 */
let pending: { path: string; server: string | null } | null = null;

const MAX_LENGTH = 2000;
/** `/repo/<id>`, `/repo/<id>/<화면>`, `/proposal/<id>` — 앱 안의 화면만. */
const PATHNAME = /^\/(?:repo\/[A-Za-z0-9_-]+(?:\/[a-z-]+)?|proposal\/[A-Za-z0-9_-]+)\/?$/;

/**
 * 로그인 뒤 돌아가도 되는 주소면 그대로, 아니면 null. 주소창에서 온 값이라 남이 정할 수 있다 — `//다른.곳` 이나
 * `https:…` 처럼 앱 밖으로 나가는 것은 물론, 모르는 모양은 모두 버린다(저장소 목록으로 가면 그만이다).
 */
export function internalLink(raw: string | null | undefined): string | null {
  if (!raw || raw.length > MAX_LENGTH) return null;
  const mark = raw.indexOf('?');
  const pathname = mark === -1 ? raw : raw.slice(0, mark);
  const search = mark === -1 ? '' : raw.slice(mark);
  if (!PATHNAME.test(pathname)) return null;
  // 브라우저가 주는 query 는 이미 인코딩돼 있다 — 공백·제어문자·역슬래시·# 이 그대로 있으면 우리가 만든 주소가 아니다.
  if (/[\s\\#\u0000-\u001f\u007f]/.test(search)) return null;
  return pathname + search;
}

/** 돌아갈 수 있는 주소만 든다. 아니면 들고 있던 것도 그대로 둔다. */
export function setPendingLink(raw: string | null | undefined, server: string | null): void {
  const path = internalLink(raw);
  if (path) pending = { path, server };
}

/** 지금 서버에서 돌아갈 주소. 다른 서버의 것이면 null. */
export function peekPendingLink(server: string | null): string | null {
  return pending && pending.server === server ? pending.path : null;
}

export function clearPendingLink(): void {
  pending = null;
}
