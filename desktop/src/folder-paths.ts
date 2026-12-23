import path from 'node:path';

/** 내 폴더 안의 경로 — Electron·디스크 없이 시험하는 순수 함수 (desktop/test/folder-paths.test.ts). */

/** Windows 가 확장자가 붙어 있어도 장치로 여는 이름. `¹²³` 도 숫자로 본다. */
const DEVICE_NAME = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[1-9¹²³])\s*(\.|$)/i;

/**
 * Windows 에서 파일 이름으로 쓸 수 없으면 true. 다른 OS 에서 올라온 저장소에는 이런 이름이 있을 수 있다.
 * 그대로 쓰면 `메모:1` 은 `메모` 파일의 숨은 흐름에, `메모.` 은 `메모` 에, `nul.txt` 는 아무 데도 안 써진다.
 */
function isBadWindowsName(name: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[<>:"|?*\u0000-\u001f]/.test(name) || /[. ]$/.test(name) || DEVICE_NAME.test(name);
}

/** base 안의 경로로 푼다. 밖으로 나가거나 이 OS 에서 쓸 수 없는 이름이면 던진다. `os` 는 시험에서 path.win32 를 준다. */
export function resolveWithin(base: string, relativePath: string, os: path.PlatformPath = path): string {
  const segments = relativePath.split('/').filter((name) => name !== '');
  const target = os.resolve(base, ...segments);
  // 드라이브 맨 위(D:\)를 골랐으면 base 가 이미 구분자로 끝난다.
  const prefix = base.endsWith(os.sep) ? base : base + os.sep;
  if (target !== base && !target.startsWith(prefix)) throw new Error('폴더 밖의 경로입니다.');
  if (os.sep === '\\') {
    const bad = segments.flatMap((name) => name.split('\\')).find(isBadWindowsName);
    if (bad !== undefined) throw new Error(`Windows 에서 쓸 수 없는 이름입니다: ${bad}`);
  }
  return target;
}
