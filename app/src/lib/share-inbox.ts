import * as LegacyFileSystem from 'expo-file-system/legacy';
import type { UploadSource } from '../api/client';
import { measureFile } from './files';
import { appendShared, staleShareFolders, type SharedFile } from './pure/share-intent';

/**
 * 「공유」로 받은 파일을 내 파일함 화면에 넘긴다.
 *
 * 올리기(용량 검사·덮어쓰기 확인·진행 표시)는 저장소 화면이 이미 한다 — 여기서는 받은 파일을 앱 캐시에 복사해
 * 올리기 원본으로 만들고, 내 파일함 화면이 열릴 때 가져가게 잠깐 둔다(화면 사이라 모듈에 둔다, lib/landing.ts 와 같다).
 * 복사하는 이유: 보낸 앱이 준 주소(content://)의 읽기 권한은 잠깐이고, 나눠 올리기는 파일을 위치로 읽는다.
 */

let pending: UploadSource[] = [];

/** 올릴 것을 더한다 — 앞서 공유한 것이 아직 남아 있으면 그 뒤에 잇는다. */
export function addPendingShare(sources: UploadSource[]): void {
  pending = appendShared(pending, sources);
}

/** 들고 있는 파일을 꺼낸다 — 한 번 꺼내면 비운다. */
export function takePendingShare(): UploadSource[] {
  const out = pending;
  pending = [];
  return out;
}

export function hasPendingShare(): boolean {
  return pending.length > 0;
}

/** 받은 파일을 캐시에 복사해 올리기 원본으로. 못 읽은 파일은 failed 에 이름을 담는다. */
export async function copySharedFiles(
  files: readonly SharedFile[],
): Promise<{ sources: UploadSource[]; failed: string[] }> {
  const root = `${LegacyFileSystem.cacheDirectory}shared/`;
  // 지난 공유의 사본을 치운다. 올리기는 사본을 조각씩 읽으므로, 최근 것은 아직 올리는 중일 수 있어 남긴다.
  const old = await LegacyFileSystem.readDirectoryAsync(root).catch((): string[] => []);
  for (const name of staleShareFolders(old, Date.now())) {
    await LegacyFileSystem.deleteAsync(`${root}${name}`, { idempotent: true }).catch(() => undefined);
  }
  const dir = `${root}${Date.now()}/`;
  await LegacyFileSystem.makeDirectoryAsync(dir, { intermediates: true });

  const sources: UploadSource[] = [];
  const failed: string[] = [];
  for (const [index, file] of files.entries()) {
    // 이름이 같아도 겹치지 않게 번호 폴더에 담는다. 올라가는 이름은 file.name 이다.
    const target = `${dir}${index}/`;
    try {
      await LegacyFileSystem.makeDirectoryAsync(target, { intermediates: true });
      const to = `${target}${encodeURIComponent(file.name)}`;
      await LegacyFileSystem.copyAsync({ from: file.uri, to });
      const size = measureFile(to);
      if (size === null) throw new Error('크기를 알 수 없다');
      sources.push({
        kind: 'native',
        uri: to,
        name: file.name,
        size,
        mimeType: file.mimeType,
      });
    } catch {
      failed.push(file.name);
    }
  }
  return { sources, failed };
}
