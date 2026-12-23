/**
 * 받은 파일을 폴더 안에 둘 때 쓰는 이름 장부 — 플랫폼 import 가 없는 순수 코드(app/test 가 검사한다). 쓰는 곳은
 * lib/save-folder.ts·lib/local-folder.ts(안드로이드).
 *
 * 안드로이드의 폴더(SAF) 목록은 느리다. 파일마다 하위 폴더를 찾고 겹치는 이름을 보려고 폴더 전체를 다시 훑으면, 수천 개를
 * 받을 때 갈수록 느려졌다. 받기 한 번 동안 폴더마다 목록을 **한 번만** 읽고, 그 뒤로는 우리가 넣은 것을 적어 간다.
 */

export interface FolderOps<D> {
  /** 폴더 안의 항목. 하위 폴더면 dir 이 있다. 못 읽으면 빈 목록(이름이 겹치면 쓰기가 실패한다) */
  list(dir: D): { name: string; dir: D | null }[];
  create(parent: D, name: string): D;
}

/** 폴더 하나 — 받기 한 번 동안 쓴다. */
export class SaveSlot<D> {
  private entries: { names: Set<string>; dirs: Map<string, D> } | null = null;
  private readonly children = new Map<string, SaveSlot<D>>();

  constructor(
    readonly dir: D,
    private readonly ops: FolderOps<D>,
  ) {}

  private read() {
    if (this.entries === null) {
      this.entries = { names: new Set(), dirs: new Map() };
      for (const { name, dir } of this.ops.list(this.dir)) {
        this.entries.names.add(name);
        if (dir !== null) this.entries.dirs.set(name, dir);
      }
    }
    return this.entries;
  }

  /** 아래 폴더를 찾거나 만든다. */
  folder(segments: readonly string[]): SaveSlot<D> {
    if (segments.length === 0) return this;
    const [name, ...rest] = segments;
    let child = this.children.get(name);
    if (!child) {
      const { names, dirs } = this.read();
      child = new SaveSlot(dirs.get(name) ?? this.ops.create(this.dir, name), this.ops);
      names.add(name);
      this.children.set(name, child);
    }
    return child.folder(rest);
  }

  /** 겹치지 않는 이름을 정해 적어 둔다 — `이름 (1).확장자`. 저장하지 못했으면 release 로 돌려놓는다. */
  claim(name: string): string {
    const { names } = this.read();
    const free = uniqueName(name, names);
    names.add(free);
    return free;
  }

  release(name: string): void {
    this.entries?.names.delete(name);
  }
}

/** 이미 있는 이름이면 `이름 (1).확장자`, `이름 (2).확장자` … */
export function uniqueName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; ; i += 1) {
    const candidate = `${stem} (${i})${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}
