import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  forgetBlobs,
  forgetSession,
  lookupBlobs,
  lookupSession,
  parseBlobs,
  parseSessions,
  pruneSessions,
  rememberBlobs,
  rememberSession,
  type SessionMemo,
} from './pure/upload-sessions';

/**
 * 끊긴 나눠 올리기 세션을 기기에 기억한다(웹은 localStorage, 앱은 AsyncStorage). 규칙은 pure/upload-sessions.ts.
 * 기억을 못 읽거나 못 써도 올리기는 그대로 간다 — 이어 가지 못하고 처음부터 보낼 뿐이다.
 */

const KEY = 'listup.uploadSessions';

/** 읽고-고치고-쓰기를 한 줄로 세운다. 겹치면 앞의 쓰기가 뒤의 것에 덮여 사라진다. */
let queue: Promise<void> = Promise.resolve();

async function load(): Promise<SessionMemo> {
  return parseSessions(await AsyncStorage.getItem(KEY).catch(() => null));
}

function update(change: (memo: SessionMemo, now: number) => SessionMemo): Promise<void> {
  queue = queue
    .then(async () => {
      const next = change(await load(), Date.now());
      await AsyncStorage.setItem(KEY, JSON.stringify(next));
    })
    .catch(() => undefined);
  return queue;
}

/** 이 키로 기억한 세션 id. 없으면 null. */
export async function rememberedUpload(key: string): Promise<string | null> {
  await queue;
  return lookupSession(await load(), key, Date.now());
}

/** 세션을 기억한다 — 시작했을 때. 오래된 것은 이때 같이 잊는다. */
export function rememberUpload(key: string, uploadId: string): Promise<void> {
  return update((memo, now) => rememberSession(memo, key, uploadId, now));
}

/** 세션을 잊는다 — 다 올렸거나, 멈췄거나, 다시 쓸 수 없을 때. */
export function forgetUpload(key: string): Promise<void> {
  return update((memo, now) => pruneSessions(forgetSession(memo, key), now));
}

/** 다 올렸지만 커밋하지 못한 파일의 해시 — 세션과 수명은 같고, 수가 많아 따로 둔다. */
const BLOBS_KEY = 'listup.uploadedBlobs';

function updateBlobs(change: (memo: ReturnType<typeof parseBlobs>, now: number) => ReturnType<typeof parseBlobs>): Promise<void> {
  queue = queue
    .then(async () => {
      const memo = parseBlobs(await AsyncStorage.getItem(BLOBS_KEY).catch(() => null));
      await AsyncStorage.setItem(BLOBS_KEY, JSON.stringify(change(memo, Date.now())));
    })
    .catch(() => undefined);
  return queue;
}

/** 이 키들 가운데 이미 다 올려 둔 것(키 → 해시). */
export async function rememberedBlobs(keys: readonly string[]): Promise<Map<string, string>> {
  await queue;
  const raw = await AsyncStorage.getItem(BLOBS_KEY).catch(() => null);
  return raw ? lookupBlobs(parseBlobs(raw), keys, Date.now()) : new Map();
}

/** 다 올린 파일들을 한 번에 기억한다 — 파일마다 쓰면 폴더가 클수록 느려진다. */
export function rememberUploadedBlobs(blobs: readonly [key: string, hash: string][]): Promise<void> {
  return updateBlobs((memo, now) => rememberBlobs(memo, blobs, now));
}

/** 반영했거나 서버에 없는 것을 잊는다. */
export function forgetUploadedBlobs(keys: readonly string[]): Promise<void> {
  return updateBlobs((memo) => forgetBlobs(memo, keys));
}
