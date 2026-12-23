import type { FileEntry } from '@listup/shared';
import type { LocalEntry } from '../local-folder';
import { canonicalPath } from './upload-check';

/**
 * 저장소 폴더와 내 폴더의 대조 — 플랫폼 import 가 없는 순수 함수(app/test 가 node 에서 바로 불러 검사한다).
 * 견주는 규칙은 folder-compare.ts 머리말. 앱은 folder-compare.ts 가 다시 내보내는 것을 쓴다.
 */

export interface RepoFile extends FileEntry {
  /** 견주는 저장소 폴더 안의 경로. */
  relativePath: string;
}

export interface Match {
  key: string;
  repo: RepoFile[];
  local: LocalEntry[];
  /** 저장소와 내 폴더에 크기가 같은 쌍이 하나도 없다. */
  sizeDiffers: boolean;
}

export interface Comparison {
  both: Match[];
  repoOnly: RepoFile[];
  localOnly: LocalEntry[];
  /** 이름만 견줄 때 같은 이름이 여러 곳에 있어 한데 묶인 이름 수. */
  groupedNames: number;
}

/**
 * 결과 정렬 순서. 로케일·옵션을 준 localeCompare 는 비교할 때마다 Collator 를 새로 만들어 파일 수천 개에서
 * 수십 배 느리다 — 하나를 만들어 두고 쓴다. 순서는 예전 localeCompare(…, 'ko', { numeric: true }) 와 같다.
 */
const pathOrder = new Intl.Collator('ko', { numeric: true });

export function compareFolder(repoFiles: RepoFile[], localEntries: LocalEntry[], byName: boolean): Comparison {
  // 올릴 때 서버가 쓰는 모양으로 견준다 — NFC 만 맞추면 이름 앞뒤 공백처럼 올리며 달라지는 파일이 올린 뒤에도 늘 한쪽에만 있다.
  const keyOfRepo = (file: RepoFile) => canonicalPath(byName ? file.name : file.relativePath);
  const keyOfLocal = (entry: LocalEntry) => canonicalPath(byName ? entry.name : entry.relativePath);

  const repoByKey = new Map<string, RepoFile[]>();
  for (const file of repoFiles) {
    const key = keyOfRepo(file);
    repoByKey.set(key, [...(repoByKey.get(key) ?? []), file]);
  }
  const localByKey = new Map<string, LocalEntry[]>();
  for (const entry of localEntries) {
    const key = keyOfLocal(entry);
    localByKey.set(key, [...(localByKey.get(key) ?? []), entry]);
  }

  const both: Match[] = [];
  const repoOnly: RepoFile[] = [];
  let groupedNames = 0;
  for (const [key, repo] of repoByKey) {
    const local = localByKey.get(key);
    if (!local) {
      repoOnly.push(...repo);
      continue;
    }
    const localSizes = new Set(local.map((entry) => entry.size));
    // 크기를 모르는 파일은 다르다고 하지 않는다.
    const sizeDiffers = !local.some((entry) => entry.unreadable) && !repo.some((file) => localSizes.has(file.size));
    both.push({ key, repo, local, sizeDiffers });
    if (repo.length > 1 || local.length > 1) groupedNames += 1;
  }
  const localOnly = localEntries.filter((entry) => !repoByKey.has(keyOfLocal(entry)));

  const byPath = <T extends { relativePath: string }>(a: T, b: T) => pathOrder.compare(a.relativePath, b.relativePath);
  both.sort((a, b) => pathOrder.compare(a.key, b.key));
  repoOnly.sort(byPath);
  localOnly.sort(byPath);
  return { both, repoOnly, localOnly, groupedNames };
}
