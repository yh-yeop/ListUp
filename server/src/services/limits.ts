import { MAX_FILES_PER_REPO } from '@listup/shared';
import type { Config } from '../config.ts';
import { conflict, tooLarge } from '../lib/errors.ts';
import type { EntryRow } from './snapshots.ts';

export interface RepoSize {
  files: number;
  bytes: number;
}

/** 파일 목록의 개수와 크기 합. */
export function repoSize(manifest: Map<string, EntryRow>): RepoSize {
  let bytes = 0;
  for (const entry of manifest.values()) bytes += entry.size;
  return { files: manifest.size, bytes };
}

/**
 * 저장소 한도 — 업로드·커밋·제안 생성·병합이 같은 판정을 쓴다. 넘으면 파일 수는 409, 용량은 413.
 * **넘었더라도 전보다 늘지 않으면 통과시킨다.** 이미 꽉 찼거나 한도를 낮춘 저장소에서 지우기·작은 파일로 바꾸기까지
 * 막으면 치울 방법이 없다.
 */
export function assertRepoLimits(config: Config, before: RepoSize, after: RepoSize): void {
  if (after.files > MAX_FILES_PER_REPO && after.files > before.files) {
    throw conflict(`저장소당 파일은 최대 ${MAX_FILES_PER_REPO}개입니다.`);
  }
  if (after.bytes > config.maxRepoBytes && after.bytes > before.bytes) {
    throw tooLarge(`저장소 용량 한도(${Math.floor(config.maxRepoBytes / 1024 / 1024)}MB)를 넘습니다.`);
  }
}
