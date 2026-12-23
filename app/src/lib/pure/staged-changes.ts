import { normalizePath } from '@listup/shared';

/**
 * 변경 제안 만들기 화면에서 담아 둔 변경의 겹침 처리.
 *
 * 서버는 제안 안에 같은 경로가 두 번 있으면 400 으로 거절한다(routes/proposals.ts — normalizePath 한 값이
 * 같으면 같은 경로: NFC·역슬래시·중복 `/`·이름 앞뒤 공백만 맞추고 **대소문자는 구분한다**). 화면은 제출 때에야
 * 그 사실을 알렸는데, 가장 흔한 경우(고친 파일을 다시 담기)는 물을 것 없이 새 파일로 바꾸면 되고, 경로 칸을
 * 고쳐 생긴 겹침은 그 줄에서 바로 보여야 고칠 수 있다. 여기 검사는 편의용이고 판정은 서버가 한다.
 */

/** 화면에서 준비 중인 변경 한 건. */
export interface StagedChange {
  key: string;
  /** 사용자가 고칠 수 있는 경로 — 정규화 전 값이다(고치는 중에는 올바르지 않을 수 있다). */
  path: string;
  /** null 이면 삭제 제안. */
  blobHash: string | null;
  size: number;
  originalName: string;
}

export interface MergeResult {
  staged: StagedChange[];
  /** 새 파일로 바뀐 기존 줄의 경로(정규화한 값, 바뀐 차례대로) — 알림에 쓴다. */
  replacedPaths: string[];
}

/**
 * 새로 담은 것(added)을 담아 둔 목록(prev)에 합친다.
 * - 정규화한 경로가 같은 기존 줄은 **그 자리에서** 새 것으로 바꾼다(삭제 줄이었으면 올림으로 바뀐다).
 *   경로 칸을 고쳐 이미 같은 경로가 여러 줄이었다면 첫 줄만 바꾸고 나머지는 뺀다.
 * - added 안에서 경로가 같으면 마지막 것만 남긴다.
 * - 경로가 올바르지 않은(정규화가 null) 줄은 겹침으로 보지 않는다 — 고치다 만 줄을 말없이 지우지 않는다.
 */
export function mergeStaged(prev: readonly StagedChange[], added: readonly StagedChange[]): MergeResult {
  // 경로 → 그 경로에 마지막으로 담은 것. 올바르지 않은 경로는 그대로 뒤에 붙인다.
  const incoming = new Map<string, StagedChange>();
  const invalid: StagedChange[] = [];
  for (const change of added) {
    const normalized = normalizePath(change.path);
    if (normalized === null) {
      invalid.push(change);
      continue;
    }
    // 다시 넣어 차례를 마지막 것 기준으로 맞춘다.
    incoming.delete(normalized);
    incoming.set(normalized, change);
  }

  const staged: StagedChange[] = [];
  const replacedPaths: string[] = [];
  const used = new Set<string>();
  for (const change of prev) {
    const normalized = normalizePath(change.path);
    const replacement = normalized === null ? undefined : incoming.get(normalized);
    if (normalized === null || replacement === undefined) {
      staged.push(change);
      continue;
    }
    if (used.has(normalized)) continue; // 같은 경로의 둘째 줄부터는 뺀다
    used.add(normalized);
    staged.push(replacement);
    replacedPaths.push(normalized);
  }
  for (const [normalized, change] of incoming) {
    if (!used.has(normalized)) staged.push(change);
  }
  staged.push(...invalid);
  return { staged, replacedPaths };
}

/**
 * 다른 줄과 경로가 같은 줄의 key 들 — 경로 칸을 고쳐 생긴 겹침을 그 줄에 표시하고 제출을 미리 막는 데 쓴다.
 * 경로가 올바르지 않은 줄은 넣지 않는다(그것은 제출 때의 다른 안내다).
 */
export function duplicateKeys(staged: readonly StagedChange[]): Set<string> {
  const byPath = new Map<string, string[]>();
  for (const change of staged) {
    const normalized = normalizePath(change.path);
    if (normalized === null) continue;
    const keys = byPath.get(normalized);
    if (keys) keys.push(change.key);
    else byPath.set(normalized, [change.key]);
  }
  const duplicated = new Set<string>();
  for (const keys of byPath.values()) {
    if (keys.length > 1) for (const key of keys) duplicated.add(key);
  }
  return duplicated;
}

/** 담긴 경로들(정규화한 것) — 목록의 줄마다 담겼는지 볼 때 줄마다 전체를 훑지 않게 한 번만 만든다. */
export function stagedPathSet(staged: readonly StagedChange[]): Set<string> {
  const paths = new Set<string>();
  for (const change of staged) {
    const normalized = normalizePath(change.path);
    if (normalized !== null) paths.add(normalized);
  }
  return paths;
}

/**
 * 그 경로가 이미 담겨 있는지 — 「삭제 담기」를 막는 데 쓴다. 예전에는 글자 그대로 비교해, 올림 줄의 경로를
 * `a//b.txt` 처럼 적어 두면 같은 파일을 삭제로도 담을 수 있었다.
 */
export function isPathStaged(staged: readonly StagedChange[], path: string): boolean {
  const target = normalizePath(path);
  if (target === null) return false;
  return staged.some((change) => normalizePath(change.path) === target);
}
