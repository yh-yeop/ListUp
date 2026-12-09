import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  advanceSeen,
  inboxSeenKey,
  parseInboxSeenStore,
  putInboxSeen,
  recordOwnUploads,
  serializeInboxSeenStore,
  type InboxSeen,
} from './pure/inbox-seen';

export {
  folderHasNew,
  inboxHasNew,
  inboxSeenKey,
  isNewFile,
  isNewNote,
  newFilesOf,
  noteUrl,
  type InboxSeen,
} from './pure/inbox-seen';

/**
 * 내 파일함을 이 기기가 마지막으로 본 시각 — 기기마다 따로다(서버에 두지 않는다: "이 기기가 봤는지"가 뜻이라
 * 폰에서 봤다고 PC 의 「새로 옴」이 사라지면 안 된다). 판정은 lib/pure/inbox-seen.ts.
 */
const KEY = 'listup.inboxSeen';

/**
 * 읽고-고쳐-쓰기를 한 줄로 세운다 — 화면을 떠나며 본 시각을 올리는 것과, 그 무렵 끝난 올리기를 적는 것이
 * 겹치면 뒤에 쓴 쪽이 앞의 것을 덮는다.
 */
let queue: Promise<unknown> = Promise.resolve();

function update(key: string, change: (seen: InboxSeen | null) => InboxSeen): Promise<InboxSeen | null> {
  const run = queue.then(async () => {
    const store = parseInboxSeenStore(await AsyncStorage.getItem(KEY));
    const next = change(store[key] ?? null);
    await AsyncStorage.setItem(KEY, serializeInboxSeenStore(putInboxSeen(store, key, next)));
    return next;
  });
  // 저장소를 못 쓰는 기기(사생활 보호 모드 등)에서는 표시만 못 할 뿐이다 — 화면을 막지 않는다.
  const safe = run.catch(() => null);
  queue = safe;
  return safe;
}

/** 저장된 값. 처음 보는 저장소거나 못 읽으면 null. */
export async function readInboxSeen(key: string): Promise<InboxSeen | null> {
  // 줄 선 쓰기가 끝난 뒤의 값을 읽는다 — 방금 화면을 떠나며 올린 본 시각을 목록이 놓치지 않게.
  await queue;
  try {
    return parseInboxSeenStore(await AsyncStorage.getItem(KEY))[key] ?? null;
  } catch {
    return null;
  }
}

/**
 * 봤다 — 본 시각을 `at`(목록을 받은 때, 이 기기 시계)과 화면에서 본 가장 새 시각 `newest`(서버 시계) 가운데 뒤로 올린다.
 * 올린 뒤의 값을 돌려준다.
 */
export function markInboxSeen(key: string, newest: number, at: number): Promise<InboxSeen | null> {
  return update(key, (seen) => advanceSeen(seen, at, newest));
}

/** 이 기기가 올린 파일을 적는다 — 「새로 옴」에서 뺀다. 올린 뒤의 값을 돌려준다. */
export function markOwnUploads(
  key: string,
  uploads: readonly { path: string; blobHash: string }[],
): Promise<InboxSeen | null> {
  return update(key, (seen) => recordOwnUploads(seen, uploads, Date.now()));
}

/** 서버 · 사용자 · 저장소를 다 알 때만 키를 만든다. */
export function inboxSeenKeyFor(
  serverId: string | null | undefined,
  userId: string | null | undefined,
  repoId: string | null | undefined,
): string | null {
  return serverId && userId && repoId ? inboxSeenKey(serverId, userId, repoId) : null;
}
