/**
 * 초대 링크(`listup://join?server=…&code=…`)를 앱 안의 경로로 — `/join?server=…&code=…`. 다른 모양이면 null.
 * Windows 는 링크를 실행 인자로 넘긴다.
 */
export function routeFromDeepLink(argv: string[]): string | null {
  const link = argv.find((arg) => arg.startsWith('listup://'));
  if (!link) return null;
  try {
    const url = new URL(link);
    const route = (url.host + url.pathname).replace(/^\/+|\/+$/g, '');
    return route === 'join' ? `/join${url.search}` : null;
  } catch {
    return null;
  }
}
