/**
 * 내 파일함의 「새로 옴」 판정 — 이 기기가 마지막으로 본 뒤에 다른 기기가 넣은 것만 새것이다.
 * 플랫폼 import 가 없는 순수 함수(app/test 가 node 에서 검사한다). 저장은 lib/inbox-seen.ts 가 맡는다.
 *
 * 시각은 두 시계가 섞인다 — 파일·메모의 시각은 서버 시계, "지금"은 이 기기 시계다. 그래서 본 시각을 올릴 때는
 * 화면에서 본 가장 새 것의 시각보다 뒤로 잡고(advanceSeen), 이 기기가 올린 파일은 시각이 아니라 내용(blobHash)으로
 * 가린다(recordOwnUploads).
 */

/** 저장소 하나(서버 · 사용자 · 저장소)에 대해 이 기기가 기억하는 것. */
export interface InboxSeen {
  /** 마지막으로 본 시각. 이보다 뒤에 바뀐 것이 새로 온 것이다. */
  seenAt: number;
  /** 이 기기가 마지막으로 올린 시각 — 저장소 목록의 카드가 내 올리기를 새 소식으로 알리지 않게. */
  ownAt: number;
  /** 본 뒤에 이 기기가 올린 파일(경로 → blobHash). 같은 경로에 다른 기기가 다른 내용을 올리면 새로 온 것이다. */
  own: Record<string, string>;
}

export type InboxSeenStore = Record<string, InboxSeen>;

/** 판정에 쓰는 파일의 모양(FileEntry 의 일부). */
export interface SeenFile {
  path: string;
  blobHash: string;
  updatedAt: number;
}

/** 기억하는 내 올리기 수 — 본 시각이 올라가면 비워지므로 한 번 머무는 동안 올린 만큼만 쌓인다. */
export const MAX_OWN_UPLOADS = 500;
/** 기억하는 저장소 수(서버 · 계정을 바꿔 가며 쓴 흔적). 넘치면 오래 안 본 것부터 버린다. */
export const MAX_SEEN_ENTRIES = 50;

/**
 * 저장 키 — 서버(목록의 id) · 사용자 · 저장소. 같은 기기에서 계정을 바꾸면 따로 센다.
 * id 에 들어갈 수 없는 글자로 잇는다.
 */
export function inboxSeenKey(serverId: string, userId: string, repoId: string): string {
  return `${serverId}\n${userId}\n${repoId}`;
}

function isSeen(value: unknown): value is InboxSeen {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.seenAt === 'number' &&
    Number.isFinite(v.seenAt) &&
    typeof v.ownAt === 'number' &&
    Number.isFinite(v.ownAt) &&
    typeof v.own === 'object' &&
    v.own !== null &&
    !Array.isArray(v.own) &&
    Object.values(v.own).every((hash) => typeof hash === 'string')
  );
}

/** 저장된 글을 읽는다. 깨졌거나 모양이 다른 항목은 버린다 — 그 저장소는 처음 보는 것으로 돌아간다. */
export function parseInboxSeenStore(raw: string | null | undefined): InboxSeenStore {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
  const store: InboxSeenStore = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (isSeen(value)) store[key] = { seenAt: value.seenAt, ownAt: value.ownAt, own: { ...value.own } };
  }
  return store;
}

export function serializeInboxSeenStore(store: InboxSeenStore): string {
  return JSON.stringify(store);
}

/** 항목 하나를 바꿔 넣은 새 목록. 너무 많으면 오래 안 본 저장소부터 버린다. */
export function putInboxSeen(store: InboxSeenStore, key: string, seen: InboxSeen): InboxSeenStore {
  const next: InboxSeenStore = { ...store, [key]: seen };
  const keys = Object.keys(next);
  if (keys.length <= MAX_SEEN_ENTRIES) return next;
  const drop = keys
    .filter((k) => k !== key)
    .sort((a, b) => Math.max(next[a].seenAt, next[a].ownAt) - Math.max(next[b].seenAt, next[b].ownAt))
    .slice(0, keys.length - MAX_SEEN_ENTRIES);
  for (const k of drop) delete next[k];
  return next;
}

/**
 * 새로 온 파일인가. 처음 보는 저장소(seen 없음)에서는 아무것도 새것이 아니다 — 방금 연결한 기기가 쌓여 있던
 * 파일 전부를 "새로 옴"으로 보고 한꺼번에 받지 않게.
 */
export function isNewFile(file: SeenFile, seen: InboxSeen | null): boolean {
  if (!seen) return false;
  if (file.updatedAt <= seen.seenAt) return false;
  return seen.own[file.path] !== file.blobHash;
}

/** 목록에서 새로 온 파일만, 목록 순서대로. */
export function newFilesOf<T extends SeenFile>(files: readonly T[], seen: InboxSeen | null): T[] {
  return files.filter((file) => isNewFile(file, seen));
}

/** 새로 온 파일이 들어 있는 폴더인가 — 폴더 줄에도 표시해 안쪽을 놓치지 않게. */
export function folderHasNew(folderPath: string, newPaths: Iterable<string>): boolean {
  const prefix = `${folderPath}/`;
  for (const path of newPaths) if (path.startsWith(prefix)) return true;
  return false;
}

/** 새로 온 메모인가. 이 화면에서 방금 보낸 메모(ownIds)는 아니다. */
export function isNewNote(
  note: { id: string; createdAt: number },
  seen: InboxSeen | null,
  ownIds?: ReadonlySet<string>,
): boolean {
  if (!seen) return false;
  if (ownIds?.has(note.id)) return false;
  return note.createdAt > seen.seenAt;
}

/**
 * 저장소 목록의 카드에 「새로 옴」을 붙일까 — 저장소가 마지막으로 바뀐 시각을 본 시각 · 내가 올린 시각과 견준다.
 * 목록에는 파일별 내용이 없어 시각으로만 본다(안에 들어가면 파일마다 정확히 가린다).
 */
export function inboxHasNew(repoUpdatedAt: number, seen: InboxSeen | null): boolean {
  if (!seen) return false;
  return repoUpdatedAt > seen.seenAt && repoUpdatedAt > seen.ownAt;
}

/**
 * 봤다 — 본 시각을 올린다. `newest` 는 화면에서 본 것 가운데 가장 새 시각(서버 시계)이다. 이 기기 시계가 서버보다
 * 느리면 "지금"으로만 올려서는 방금 본 파일이 계속 새것으로 남으므로 둘 중 뒤로 잡는다. 뒤로 돌아가지는 않는다.
 * 내 올리기 기록은 비운다 — 본 시각보다 앞선 파일은 어차피 새것이 아니다.
 */
export function advanceSeen(seen: InboxSeen | null, now: number, newest = 0): InboxSeen {
  return {
    seenAt: Math.max(seen?.seenAt ?? 0, now, newest),
    ownAt: seen?.ownAt ?? 0,
    own: {},
  };
}

/**
 * 이 기기가 올렸다 — 그 파일은 새로 온 것이 아니다. 화면을 떠난 뒤에 끝난 올리기도 여기로 온다.
 * 처음 보는 저장소면 지금을 본 시각으로 삼는다(첫 방문과 같은 뜻: 그 전 것은 새것이 아니다).
 */
export function recordOwnUploads(
  seen: InboxSeen | null,
  uploads: readonly { path: string; blobHash: string }[],
  now: number,
): InboxSeen {
  const base: InboxSeen = seen ?? { seenAt: now, ownAt: 0, own: {} };
  if (uploads.length === 0) return base;
  const own: Record<string, string> = { ...base.own };
  for (const upload of uploads) {
    // 다시 올린 경로는 뒤로 보낸다 — 넘칠 때 오래된 것부터 버리게.
    delete own[upload.path];
    own[upload.path] = upload.blobHash;
  }
  const paths = Object.keys(own);
  for (const path of paths.slice(0, Math.max(0, paths.length - MAX_OWN_UPLOADS))) delete own[path];
  return { seenAt: base.seenAt, ownAt: Math.max(base.ownAt, now), own };
}

/** 메모가 통째로 http(s) 주소 하나면 그 주소 — 「열기」를 붙일지. 글 속에 섞인 주소는 열지 않는다(복사해서 쓴다). */
export function noteUrl(body: string): string | null {
  const text = body.trim();
  if (!/^https?:\/\/\S+$/i.test(text)) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' ? text : null;
  } catch {
    return null;
  }
}
