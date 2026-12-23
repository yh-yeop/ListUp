/**
 * 커밋 설명·제안 제목을 서버 한도 안으로 — 플랫폼 import 가 없는 순수 함수(app/test 가 검사한다).
 *
 * 서버는 한도를 넘는 설명을 400 으로 거절한다. 앱이 만드는 설명에는 경로가 통째로 들어가("삭제: 가/나/…/파일.txt"),
 * 경로가 긴 파일은 지우지도 옮기지도 되돌리지도 못했다. 뒤를 자르면 어느 파일인지 알 수 없으므로 가운데를 줄인다.
 */

const ELLIPSIS = '…';

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** text 가 max(UTF-16 단위, 서버의 length 와 같은 셈)를 넘으면 가운데를 「…」로 줄인다. 앞은 1/3, 파일 이름이 있는 끝은 2/3. */
export function fitMessage(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = Math.max(0, max - ELLIPSIS.length);
  let head = Math.floor(room / 3);
  let tail = text.length - (room - head);
  // 이모지 반쪽(깨진 글자)이 남지 않게 경계를 안쪽으로 옮긴다.
  if (head > 0 && isHighSurrogate(text.charCodeAt(head - 1))) head -= 1;
  if (tail < text.length && isLowSurrogate(text.charCodeAt(tail))) tail += 1;
  return text.slice(0, head) + ELLIPSIS + text.slice(tail);
}

/**
 * 머리말 아래에 경로를 한 줄씩 — 제목에서 줄어든 경로를 제안 설명에 온전히 남긴다. 한도를 넘기 전까지만 적고
 * 나머지는 「외 N개」로.
 */
export function withPathList(intro: string, paths: readonly string[], max: number): string {
  let out = intro;
  for (const [index, path] of paths.entries()) {
    const rest = paths.length - index - 1;
    const line = `\n${path}`;
    // 이 줄을 적고도 「외 N개」가 들어갈 자리가 남아야 한다.
    const more = rest > 0 ? `\n외 ${rest}개` : '';
    if (out.length + line.length + more.length > max) return fitMessage(`${out}\n외 ${rest + 1}개`, max);
    out += line;
  }
  return out;
}
