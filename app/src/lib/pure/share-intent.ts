/**
 * 안드로이드 「공유」로 들어온 것을 읽는다 — 순수 함수(app/test 가 node 에서 검사한다).
 *
 * MainActivity 가 공유 인텐트를 `listup://share?items=<JSON>&text=…` 로 바꿔 넘긴다(app/plugins/with-share-target.js).
 * 다른 앱이 이 주소를 직접 열 수도 있으므로 값은 믿지 않고 모양을 다 확인한다.
 */

export interface SharedFile {
  /** 보낸 앱이 준 주소(content://…). 이 앱에 읽기 권한이 있다. */
  uri: string;
  /** 올릴 이름 — 폴더 구분자를 뺀, 서로 겹치지 않는 이름. */
  name: string;
  mimeType: string;
  /** 보낸 앱이 알려 준 크기. 모르면 0 — 복사한 뒤 다시 잰다. */
  size: number;
}

export interface SharedPayload {
  files: SharedFile[];
  /** 파일 없이 글·링크만 공유했을 때. */
  text: string | null;
}

/** 한 번에 받는 파일 수(플러그인의 MAX_ITEMS 와 같다). */
export const MAX_SHARED_FILES = 100;

/** 이 앱 밖의 파일만 받는다 — file:// 로 이 앱의 내부 파일을 가리키게 두지 않는다. */
function isSharedUri(value: unknown): value is string {
  return typeof value === 'string' && /^content:\/\/[^\s]+$/.test(value);
}

/** 경로 조각·제어 문자를 떼어 파일 이름 하나로. 남는 것이 없으면 빈 문자열. */
export function sharedFileName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const base = raw.replace(/[\u0000-\u001f]/g, '').split(/[\\/]/).pop() ?? '';
  const trimmed = base.trim();
  return trimmed === '.' || trimmed === '..' ? '' : trimmed;
}

/** `a.jpg`, `a (2).jpg`, `a (3).jpg` — 같은 이름이 여럿이면 뒤의 것에 번호를 붙인다(대소문자 무시). */
export function uniqueNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let candidate = name;
    for (let n = 2; used.has(candidate.toLowerCase()); n += 1) candidate = `${stem} (${n})${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** 화면 인자를 읽는다. 읽을 것이 없으면 files 는 비고 text 는 null. */
export function readSharedParams(params: { items?: string | string[]; text?: string | string[] }): SharedPayload {
  let list: unknown = [];
  try {
    list = JSON.parse(first(params.items) ?? '[]');
  } catch {
    list = [];
  }
  const raw = (Array.isArray(list) ? list : [])
    .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && isSharedUri(item.uri))
    .slice(0, MAX_SHARED_FILES);
  const names = uniqueNames(raw.map((item, index) => sharedFileName(item.name) || `공유한 파일 ${index + 1}`));
  const files = raw.map(
    (item, index): SharedFile => ({
      uri: item.uri as string,
      name: names[index],
      mimeType: typeof item.mime === 'string' && item.mime.includes('/') ? item.mime : 'application/octet-stream',
      size: typeof item.size === 'number' && item.size > 0 ? item.size : 0,
    }),
  );
  const text = first(params.text)?.trim();
  return { files, text: files.length === 0 && text ? text : null };
}

/**
 * 아직 올리지 않은 공유에 새 공유를 잇는다 — 두 번 잇따라 공유하면 앞의 것이 사라졌다. 이름이 겹치면(폰의 공유는 늘
 * `image.jpg` 인 앱이 많다) 뒤의 것에 번호를 붙인다. 앞에 있던 것의 이름은 그대로다.
 */
export function appendShared<T extends { name: string }>(pending: readonly T[], added: readonly T[]): T[] {
  const all = [...pending, ...added];
  const names = uniqueNames(all.map((item) => item.name));
  return all.map((item, index) => (item.name === names[index] ? item : { ...item, name: names[index] }));
}

/** 공유받은 사본을 두는 시간 — 올리기(끊기면 다시 시도하는 시간까지)가 넉넉히 끝난 뒤다. */
export const SHARE_COPY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * 지워도 되는 사본 폴더. 폴더 이름은 공유받은 때(ms)다 — 하루가 지난 것만. 최근 것은 아직 올리는 중일 수 있다.
 * 이름이 시각이 아닌 것은 우리가 만든 것이 아니라 건드리지 않는다.
 */
export function staleShareFolders(names: readonly string[], now: number): string[] {
  return names.filter((name) => /^\d+$/.test(name) && Number(name) < now - SHARE_COPY_TTL_MS);
}
