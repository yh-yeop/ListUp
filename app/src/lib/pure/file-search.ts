import type { FileEntry } from '@listup/shared';

/**
 * 저장소 파일 찾기 — 플랫폼 import 가 없는 순수 함수(app/test 가 node 에서 바로 불러 검사한다).
 * 앱은 search.ts 가 다시 내보내는 것을 쓴다.
 */

/** 검색 결과로 한 번에 그리는 최대 수. 더 있으면 더 좁혀 달라고 한다. */
export const MAX_SEARCH_RESULTS = 200;

const fold = (value: string) => value.normalize('NFC').toLocaleLowerCase();

/**
 * 경로 순서. 로케일·옵션을 준 localeCompare 는 비교할 때마다 Collator 를 새로 만들어, 일치가 수천 건이면
 * 글자 하나 칠 때마다 수만 번 만든다 — 하나를 만들어 두고 쓴다. 순서는 예전 localeCompare(…, 'ko', { numeric: true })
 * 와 같다. file-sort 의 collator 는 sensitivity: 'base' 라 순서가 달라지므로 같이 쓰지 않는다.
 */
const pathOrder = new Intl.Collator('ko', { numeric: true });

/** 찾기 전에 한 번 접어 둔 파일 — 글자를 칠 때마다 파일 전체의 경로·이름을 다시 접지 않으려고. */
export interface SearchEntry<T extends FileEntry> {
  file: T;
  /** 접은(NFC·소문자) 경로. */
  path: string;
  /** 접은 이름. */
  name: string;
}

/** 파일 목록을 받았을 때 한 번만 부른다(목록이 그대로면 결과를 다시 쓴다). */
export function prepareSearch<T extends FileEntry>(files: T[]): SearchEntry<T>[] {
  return files.map((file) => ({ file, path: fold(file.path), name: fold(file.name) }));
}

/**
 * 파일 이름 검색 — 띄어 쓴 낱말이 모두 경로 어딘가에 들어 있으면 찾는다(대소문자·한글 조합형 무시).
 * 파일 이름에서 찾은 것을 폴더 이름에서만 찾은 것보다 앞에 둔다. 그 안에서는 경로 순서.
 */
export function searchPrepared<T extends FileEntry>(entries: SearchEntry<T>[], query: string): T[] {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const byName: T[] = [];
  const byPath: T[] = [];
  for (const entry of entries) {
    if (!terms.every((term) => entry.path.includes(term))) continue;
    (terms.every((term) => entry.name.includes(term)) ? byName : byPath).push(entry.file);
  }
  const order = (a: T, b: T) => pathOrder.compare(a.path, b.path);
  return [...byName.sort(order), ...byPath.sort(order)];
}

/** 한 번만 찾을 때 — 같은 목록에서 여러 번 찾으면 prepareSearch 결과를 두고 searchPrepared 를 쓴다. */
export function searchFiles<T extends FileEntry>(files: T[], query: string): T[] {
  return searchPrepared(prepareSearch(files), query);
}
