/**
 * 끌어다 놓기 · 붙여넣기로 들어온 것을 어떻게 올릴지 정하는 순수 판정 (lib/file-drop.ts 가 DOM 에서 모아 넘긴다).
 * 올리기 자체는 화면의 기존 「파일 올리기」/「폴더 올리기」 경로가 한다 — 여기서는 어느 쪽으로 보낼지만 가른다.
 */

/** 놓인 파일 하나. path 는 놓은 것의 맨 위부터의 경로('a.txt', '폴더/하위/a.txt'). */
export interface DroppedFile {
  path: string;
}

export type DropPlan<T extends DroppedFile> =
  /** 올릴 파일이 없다 — 빈 폴더만 놓았으면 folderName 이 그 이름. */
  | { kind: 'empty'; folderName: string | null }
  /** 낱개 파일들 → 「파일 올리기」 경로(지금 폴더 바로 아래). */
  | { kind: 'files'; items: T[] }
  /** 폴더 하나 → 「폴더 올리기」 경로(구조 그대로). truncated 면 한도에서 잘랐다. */
  | { kind: 'folder'; folderName: string; items: T[]; truncated: boolean }
  /** 폴더 여럿, 또는 폴더와 낱개 파일이 섞임 — 받지 않는다(이유는 planDrop 주석). */
  | { kind: 'mixed' };

/** DataTransfer.types 에 파일이 들어 있는지 — 글자 · 링크 끌기는 건드리지 않으려고. */
export function isFileDrag(types: ArrayLike<string> | null | undefined): boolean {
  if (!types) return false;
  for (let i = 0; i < types.length; i += 1) if (types[i] === 'Files') return true;
  return false;
}

/**
 * FileSystemEntry.fullPath('/폴더/a.txt') 를 올릴 때 쓰는 상대 경로로. 역슬래시는 / 로, 빈 마디는 뺀다.
 * '.'·'..' 마디가 있으면 null — 지금 폴더 밖으로 나가는 경로는 만들지 않는다(서버도 다시 거른다).
 */
export function dropPath(fullPath: string): string | null {
  const parts = fullPath.replace(/\\/g, '/').split('/').filter((part) => part !== '');
  if (parts.length === 0 || parts.some((part) => part === '.' || part === '..')) return null;
  return parts.join('/');
}

/**
 * 놓인 것을 올리기 경로로 가른다.
 * - `folders`: 맨 위에 놓인 폴더 이름(빈 폴더 포함). `files` 의 path 첫 마디가 여기 있으면 그 폴더 안 파일이다.
 * - `more`: 모으다가 한도(`maxFiles`)를 넘어 그만 읽었으면 true.
 *
 * 폴더는 한 번에 하나만 받는다 — 「폴더 올리기」가 폴더 하나를 전제로 이미 올라간 파일 대조 · 확인 문구를 만들기 때문에,
 * 여럿을 한 번에 받으려면 그 경로를 따로 만들어야 한다(새 올리기 경로는 만들지 않기로 했다).
 */
export function planDrop<T extends DroppedFile>(
  files: T[],
  options: { folders: string[]; maxFiles: number; more?: boolean },
): DropPlan<T> {
  const folders = [...new Set(options.folders)];
  const inFolder = (file: T) => file.path.includes('/') && folders.includes(file.path.split('/')[0]);
  const loose = files.filter((file) => !inFolder(file));

  if (folders.length === 0) {
    return loose.length === 0 ? { kind: 'empty', folderName: null } : { kind: 'files', items: loose };
  }
  if (folders.length > 1 || loose.length > 0) return { kind: 'mixed' };

  const inside = files.filter(inFolder);
  if (inside.length === 0) return { kind: 'empty', folderName: folders[0] };
  // 폴더 선택 입력(pickFolderOnWeb)과 같은 규칙 — 저장소 파일 수 한도에서 자르고 잘랐다고 알린다.
  const items = inside.slice(0, options.maxFiles);
  return {
    kind: 'folder',
    folderName: folders[0],
    items,
    truncated: options.more === true || inside.length > items.length,
  };
}

/**
 * 붙여넣은 파일의 이름. 화면 캡처처럼 클립보드의 그림은 브라우저가 늘 'image.png' 로 주므로, 그대로 올리면
 * 붙여넣을 때마다 같은 파일을 덮어쓴다 — 그때만 시각을 붙인 이름으로 바꾼다. 탐색기에서 복사한 파일은 제 이름 그대로.
 */
export function pastedFileName(name: string, mimeType: string, now: Date): string {
  if (name !== '' && name !== 'image.png') return name;
  const two = (value: number) => String(value).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}` +
    `-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  const subtype = /^image\/([a-z0-9]+)/i.exec(mimeType)?.[1]?.toLowerCase();
  const ext = subtype === 'jpeg' ? 'jpg' : (subtype ?? (name === '' ? 'bin' : 'png'));
  return `붙여넣기-${stamp}.${ext}`;
}

/** 같은 순간에 그림 여러 장을 붙여넣어도 이름이 겹치지 않게 뒤에 번호를 붙인다(첫 것은 그대로). */
export function dedupeNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const count = seen.get(name) ?? 0;
    seen.set(name, count + 1);
    if (count === 0) return name;
    const dot = name.lastIndexOf('.');
    return dot > 0 ? `${name.slice(0, dot)} (${count + 1})${name.slice(dot)}` : `${name} (${count + 1})`;
  });
}
