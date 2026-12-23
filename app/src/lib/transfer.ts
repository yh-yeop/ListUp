import { File } from 'expo-file-system';
import { ApiError, api, currentApiBaseUrl, type UploadSource } from '../api/client';
import { desktopBridge } from './desktop';
import {
  forgetUpload,
  forgetUploadedBlobs,
  rememberUpload,
  rememberUploadedBlobs,
  rememberedBlobs,
  rememberedUpload,
} from './upload-sessions';
import type { UploadSession, UploadedBlob } from '@listup/shared';
import { FileUnreadable, readPiece, readSlice } from './pure/chunk-reader';
import { commitUploaded, type CommittedUpload } from './pure/commit-upload';
import { isConnectionLoss } from './pure/request-retry';
import type { UploadItem } from './pure/transfer-plan';
import type { TransferPhase } from './pure/transfer-report';
import { runUploadQueue, type UploadFailureKind } from './pure/upload-queue';
import { blobKey, sessionKey } from './pure/upload-sessions';

export { SAME_SIZE_HINT, knownHashes, overwritesOf, remoteFilesOf, splitUnchanged, type RemoteFiles, type UploadItem } from './pure/transfer-plan';

/**
 * 파일 올리기 — 나눠 올리기 세션으로 조각씩 보낸다(서버 routes/uploads.ts).
 *
 * - 한 요청이 프록시 한도(Cloudflare 100MB)를 넘지 않는다.
 * - 끊기면(프록시·터널의 502·503·504·52x 포함) 5분 동안 서버에 받은 위치를 물어 거기서부터 다시 보낸다. 그래도 안 되면 그만두되 서버의 세션은
 *   남기고 기기에 기억해 둔다 — 같은 파일을 다시 올리면 받은 데서 이어 간다(lib/upload-sessions.ts, 20시간).
 * - 조각 안에서도 보낸 바이트를 알려 줘 진행률이 부드럽다.
 * - 여러 파일·폴더는 다 올린 뒤 **커밋 하나**로 반영한다 — 파일마다 스냅샷이 생기지 않게. 커밋도 끊기면 같은 창에서
 *   다시 보내고(pure/commit-upload), 끝내 못 하면 올린 내용을 기억해 다음에는 커밋부터 해 본다.
 */

export interface UploadProgress {
  /** 지금까지 보낸 바이트 (모든 파일 합) */
  sentBytes: number;
  totalBytes: number;
  /** 다 올린 파일 수 */
  doneFiles: number;
  totalFiles: number;
  /** 지금 함께 올리는 파일 수(작은 파일만 여럿 — pure/upload-queue). 없으면 하나 */
  activeFiles?: number;
  /** 지금 올리는 파일 이름 */
  current: string;
  /** 보내는 중·서버에서 마무리하는 중·커밋(제안) 만드는 중 — 카드 제목과 멈추기 버튼이 따른다(pure/transfer-report). */
  phase: TransferPhase;
}

/** uploadInChunks 가 알리는 단계 — 파일 하나 안에서는 보내는 중이거나 마무리하는 중이다. */
export type ChunkPhase = Extract<TransferPhase, 'sending' | 'finishing'>;

/** 연결이 끊긴 뒤 다시 이어 보려고 기다리는 시간. 넘으면 TransferOffline 으로 그만둔다. */
export const RETRY_WINDOW_MS = 5 * 60_000;

/** n 번째(0부터) 다시 시도 전에 기다리는 시간 — 1·2·4·8·15·15…초. */
const retryDelay = (attempt: number) => Math.min(1000 * 2 ** attempt, 15_000);

/**
 * 소스에서 offset 부터 length 바이트까지 읽는다. 조각 하나만 메모리에 올린다. 못 읽으면 FileUnreadable —
 * 연결이 끊긴 것과 달리 그 파일만 실패한다(pure/chunk-reader).
 */
interface ChunkReader {
  read(offset: number, length: number): Promise<Uint8Array>;
  close(): void;
}

function openReader(source: UploadSource): ChunkReader {
  if (source.kind === 'web') {
    return {
      read: (offset, length) => readSlice(source.file, offset, length),
      close: () => {},
    };
  }
  if (source.kind === 'desktop') {
    const folders = desktopBridge()?.folders;
    if (!folders) throw new ApiError(0, 'internal', 'PC 앱에서만 올릴 수 있는 파일입니다.');
    return {
      read: (offset, length) => readPiece(() => folders.read(source.root, source.relativePath, offset, length)),
      close: () => {},
    };
  }
  // 네이티브: 파일 전체를 메모리로 읽지 않고 조각만 읽는다.
  let handle: ReturnType<File['open']>;
  try {
    handle = new File(source.uri).open();
  } catch {
    throw new FileUnreadable();
  }
  return {
    read: (offset, length) =>
      readPiece(async () => {
        if (handle.offset !== offset) handle.offset = offset;
        return handle.readBytes(length);
      }),
    close: () => handle.close(),
  };
}

/** 사용자가 멈췄다. 실패가 아니므로 실패 목록에 넣지 않는다. */
export class TransferCancelled extends Error {
  constructor() {
    super('멈췄습니다.');
    this.name = 'TransferCancelled';
  }
}

/**
 * 서버가 바뀌었거나 로그아웃해서(또는 401 로 세션이 끊겨서) 그만둔 전송의 signal. 사용자가 멈춘 것과 달리 그때까지 올린 파일도
 * 반영하지 않는다 — 요청이 이제 다른 서버(또는 토큰 없이)로 가기 때문이다. abort(reason) 은 플랫폼마다
 * 지원이 달라(RN 의 AbortController) reason 대신 따로 적어 둔다.
 */
const abandonedSignals = new WeakSet<AbortSignal>();

/** 전송을 그만둔다 — 멈춤처럼 끊되, 올린 파일을 반영하지 않게 표시한다(lib/transfer-store.ts). */
export function abandonTransfer(controller: AbortController): void {
  abandonedSignals.add(controller.signal);
  controller.abort();
}

/** signal 이 서버 전환·로그아웃으로 끊겼는지. */
export const isAbandoned = (signal?: AbortSignal) => !!signal && abandonedSignals.has(signal);

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new TransferCancelled();
}

/** ms 만큼 기다린다. 멈추면 바로 끝난다. */
const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done);
  });

/**
 * 연결이 끊긴 채 다시 이어 보는 창(RETRY_WINDOW_MS)을 넘겼다. 서버의 세션과 기기의 기억은 남아 있어, 연결된
 * 뒤 같은 파일을 다시 올리면 받은 데서 이어 간다. 여러 파일이면 나머지도 보내지 않는다(uploadMany).
 */
export class TransferOffline extends Error {
  constructor() {
    super('연결이 끊겼습니다.');
    this.name = 'TransferOffline';
  }
}

/**
 * 끊긴 뒤 다시 시도하는 창. 처음 끊긴 때부터 5분 안이면 1·2·4·8·15·15…초 기다리고, 넘으면 TransferOffline.
 * 요청이 하나라도 되면 reset 으로 창을 새로 연다.
 */
class RetryWindow {
  private since: number | null = null;
  private attempt = 0;

  constructor(private readonly signal?: AbortSignal) {}

  async wait(): Promise<void> {
    const now = Date.now();
    if (this.since === null) this.since = now;
    if (now - this.since >= RETRY_WINDOW_MS) throw new TransferOffline();
    await wait(retryDelay(this.attempt), this.signal);
    this.attempt += 1;
    throwIfCancelled(this.signal);
  }

  reset(): void {
    this.since = null;
    this.attempt = 0;
  }
}

/**
 * 연결이 끊긴 것 — 응답이 없음·타임아웃, 그리고 프록시·터널의 일시 오류(502 따위). 서버를 다시 켜는 몇 초 동안 나는
 * 502 를 파일의 실패로 보면 남은 파일이 모두 몇 초 만에 실패한다. complete 의 5xx 는 서버가 이미 끝냈을 수도 있지만
 * 10분 동안 같은 결과를 주므로 다시 불러도 된다.
 */
const isOffline = (err: unknown) => err instanceof ApiError && isConnectionLoss(err.status);

/** 서버가 받은 위치를 알려 준 409 — 앞선 응답을 못 받았거나, 조각이 겹쳤거나, 다른 요청을 받는 중. */
function receivedOf(err: unknown): number | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const received = (err.details as { received?: unknown } | undefined)?.received;
  return typeof received === 'number' ? received : null;
}

/** 지금 서버·저장소에 이 파일을 올리는 세션의 기억 키. 고른 서버가 없거나 고친 시각을 모르면 null. */
function rememberKey(repoId: string, source: UploadSource): string | null {
  const baseUrl = currentApiBaseUrl();
  return baseUrl === null ? null : sessionKey(baseUrl, repoId, source);
}

/**
 * 올릴 세션을 연다. 기억해 둔 세션이 있고 서버에 그대로(같은 이름·크기) 있으면 거기서 이어 가고(resumed),
 * 없거나 다르면 잊고 새로 만든다. 연결이 끊겨 있으면 창 안에서 다시 묻는다 — 끊겼다고 기억을 버리지 않는다.
 */
async function openSession(
  repoId: string,
  source: UploadSource,
  key: string | null,
  retry: RetryWindow,
  signal?: AbortSignal,
): Promise<{ upload: UploadSession; resumed: boolean }> {
  const remembered = key ? await rememberedUpload(key) : null;
  if (key && remembered) {
    for (;;) {
      try {
        const { upload } = await api.getUpload(remembered);
        retry.reset();
        if (upload.repoId === repoId && upload.name === source.name && upload.size === source.size) {
          return { upload, resumed: true };
        }
        break;
      } catch (err) {
        // 그만둔 전송(이 물음이 401 을 받아 세션이 끊긴 경우 포함)은 기억을 지우지 않는다 — 세션이 사라진
        // 것이 아니라 로그인이 풀린 것이라, 다시 로그인하면 이어 갈 수 있다.
        throwIfCancelled(signal);
        if (!isOffline(err)) break;
        await retry.wait();
      }
    }
    await forgetUpload(key);
  }
  return { upload: await startSession(repoId, source, key, retry, signal), resumed: false };
}

/** 새 세션을 만들고 기억한다. 연결이 끊겨 있으면 창 안에서 다시. */
async function startSession(
  repoId: string,
  source: UploadSource,
  key: string | null,
  retry: RetryWindow,
  signal?: AbortSignal,
): Promise<UploadSession> {
  for (;;) {
    try {
      const { upload } = await api.startUpload(repoId, { name: source.name, size: source.size });
      retry.reset();
      if (key) void rememberUpload(key, upload.id);
      return upload;
    } catch (err) {
      // 그만둔 전송의 실패(401 등)는 파일의 실패가 아니다 — 멈춘 것으로 끝낸다.
      throwIfCancelled(signal);
      if (!isOffline(err)) throw err;
      await retry.wait();
    }
  }
}

/**
 * 파일 하나를 나눠 올려 blob 을 받는다. onSent 에는 이 파일에서 보낸 바이트와 단계를 알려 준다 — 마지막 조각을
 * 보낸 뒤 complete 를 기다리는 동안은 finishing(큰 파일은 서버가 해시를 맞춰 보느라 시간이 걸린다).
 *
 * - 같은 파일(경로·크기·고친 시각, pure/upload-sessions)을 올리다 끊긴 세션이 기억돼 있으면 거기서 이어 간다.
 *   이어 간 세션이 첫 요청부터 막히면(서버에서 세션 파일만 사라졌다든지) 버리고 새 세션으로 한 번 더.
 * - 연결이 끊기면 5분 창 안에서 받은 위치를 물어 이어 가고, 넘으면 TransferOffline(세션·기억은 남긴다).
 * - complete 의 응답을 못 받았으면 창 안에서 다시 부른다 — 서버가 10분 동안 같은 결과를 준다.
 * - signal 로 멈추면 보내던 조각을 끊고 TransferCancelled 를 던진다. 서버의 세션을 치우는 것은 멈췄을 때와
 *   다시 해도 소용없는 실패(4xx·파일을 못 읽음)일 때뿐이다 — 끊김·서버 오류(5xx)에는 남겨 이어 갈 수 있게.
 */
export async function uploadInChunks(
  repoId: string,
  source: UploadSource,
  onSent: (bytes: number, phase: ChunkPhase) => void,
  signal?: AbortSignal,
): Promise<UploadedBlob> {
  throwIfCancelled(signal);
  const key = rememberKey(repoId, source);
  const retry = new RetryWindow(signal);
  const reader = openReader(source);
  let upload: UploadSession | null = null;
  let finished = false;
  /** 세션을 서버에서 치우고 기억에서 지운다 — 멈춤·4xx·파일을 못 읽음. 끊김·5xx 는 남긴다. */
  let discard = false;
  try {
    const opened = await openSession(repoId, source, key, retry, signal);
    upload = opened.upload;
    let offset = upload.received;
    // 이어 간 세션의 첫 응답을 아직 못 받았다 — 이때 막히면 그 세션은 버린다.
    let firstOfResumed = opened.resumed;
    if (offset > 0) onSent(offset, 'sending');
    for (;;) {
      throwIfCancelled(signal);
      try {
        if (offset < upload.size) {
          const length = Math.min(upload.chunkSize, upload.size - offset);
          const bytes = await reader.read(offset, length);
          const base = offset;
          const { upload: next } = await api.putChunk(
            upload.id,
            offset,
            bytes,
            (loaded) => onSent(base + loaded, 'sending'),
            signal,
          );
          offset = next.received;
          onSent(offset, 'sending');
        } else {
          // 다 보냈다 — 서버가 맞춰 보는 동안 멈추기는 (마지막 파일이면) 숨는다.
          onSent(upload.size, 'finishing');
          const { blob } = await api.completeUpload(upload.id);
          finished = true;
          if (key) void forgetUpload(key);
          return blob;
        }
        firstOfResumed = false;
        retry.reset();
      } catch (err) {
        // 멈춰서 끊긴 것은 다시 보내지 않는다.
        throwIfCancelled(signal);
        const received = receivedOf(err);
        if (received !== null) {
          firstOfResumed = false;
          if (received === offset || (offset >= upload.size && received >= upload.size)) {
            // 이 세션에 다른 요청(끊긴 앞 요청·앞선 complete)을 받는 중이다 — 끝나기를 기다렸다 다시.
            await retry.wait();
          } else {
            // 서버가 받은 위치가 다르다(앞선 응답을 못 받았거나, complete 했는데 덜 받았다) — 거기서 다시.
            offset = received;
          }
          continue;
        }
        if (isOffline(err)) {
          // 연결이 끊긴 것이면 잠시 뒤 받은 위치를 물어 이어 간다. 다 보낸 뒤였다면 complete 를 다시 부른다.
          await retry.wait();
          if (offset < upload.size) {
            try {
              offset = (await api.getUpload(upload.id)).upload.received;
            } catch {
              // 아직도 닿지 않으면 다음 번에 다시 묻는다.
            }
          }
          continue;
        }
        if (firstOfResumed && err instanceof ApiError) {
          // 기억해 둔 세션이 받은 위치는 알려 주면서 조각·완료는 못 받는다 — 버리고 처음부터 한 번 더.
          firstOfResumed = false;
          void api.cancelUpload(upload.id).catch(() => {});
          if (key) await forgetUpload(key);
          upload = await startSession(repoId, source, key, retry, signal);
          offset = upload.received;
          onSent(offset, 'sending');
          continue;
        }
        // 다시 해도 소용없는 실패면 세션을 치운다. 서버 오류(5xx)는 남겨 다음에 이어 갈 수 있게.
        discard = !(err instanceof ApiError) || (err.status >= 400 && err.status < 500);
        throw err;
      }
    }
  } catch (err) {
    if (err instanceof TransferCancelled) discard = true;
    throw err;
  } finally {
    reader.close();
    // 서버를 바꿨거나 로그아웃해 그만둔 것이면 치울 수도 없다(요청이 이제 다른 서버로 간다) — 서버 GC 몫.
    if (upload && !finished && discard && !isAbandoned(signal)) {
      void api.cancelUpload(upload.id).catch(() => {});
      if (key) void forgetUpload(key);
    }
  }
}

export interface UploadOutcome {
  /** 올린 파일 (커밋·제안에 담는다) */
  uploaded: { item: UploadItem; blob: UploadedBlob }[];
  /** 올리지 못한 파일과 이유 */
  failures: { item: UploadItem; message: string }[];
  /** 사용자가 도중에 멈췄다. 멈춘 뒤의 파일은 uploaded 에도 failures 에도 없다. */
  cancelled: boolean;
  /**
   * 연결이 오래 끊겨 그만뒀다(TransferOffline). 끊긴 파일과 그 뒤의 파일은 failures 에 있고, 끊긴 파일의 세션은
   * 남아 있어 같은 파일을 다시 올리면 이어 간다.
   */
  offline: boolean;
}

/** 올리지 못한 까닭 — 나머지 파일을 어떻게 할지는 pure/upload-queue 가 정한다. */
function classifyFailure(err: unknown): { kind: UploadFailureKind; message: string } {
  if (err instanceof TransferCancelled) return { kind: 'cancelled', message: err.message };
  if (err instanceof TransferOffline) return { kind: 'offline', message: err.message };
  const denied = err instanceof ApiError && (err.code === 'forbidden' || err.status === 401);
  return {
    kind: denied ? 'denied' : 'failed',
    message: err instanceof ApiError || err instanceof FileUnreadable ? err.message : '올리지 못했습니다.',
  };
}

/**
 * 파일 여러 개를 올린다 — 작은 파일은 몇 개를 함께, 큰 파일은 하나씩(pure/upload-queue). 권한이 없거나 연결이 끊겨
 * 그만뒀으면 나머지도 같은 이유로 안 되므로 거기서 멈춘다. signal 로 멈추면 올리던 파일을 끊고, 그때까지 다 올린 파일만
 * 돌려준다.
 */
export async function uploadMany(
  repoId: string,
  items: UploadItem[],
  onProgress: (progress: UploadProgress) => void,
  signal?: AbortSignal,
): Promise<UploadOutcome> {
  const { uploaded, failures, cancelled, offline } = await runUploadQueue({
    items,
    describe: (item) => ({ name: item.source.name, size: item.source.size }),
    upload: (item, onSent) => uploadInChunks(repoId, item.source, onSent, signal),
    classify: classifyFailure,
    isCancelled: () => signal?.aborted === true,
    onProgress,
  });
  onProgress({ ...committingProgress(items), phase: 'sending' });
  return { uploaded: uploaded.map(({ item, result }) => ({ item, blob: result })), failures, cancelled, offline };
}

/** 다 올린 뒤 커밋·제안을 만드는 중이라고 알릴 진행 정보 — 이때는 멈추기가 없다. */
export function committingProgress(items: UploadItem[]): UploadProgress {
  const totalBytes = items.reduce((sum, item) => sum + item.source.size, 0);
  return { sentBytes: totalBytes, totalBytes, doneFiles: items.length, totalFiles: items.length, current: '', phase: 'committing' };
}

/**
 * 다 올린 파일을 커밋(제안)하지 못했다. 올린 blob 은 서버에 남지만 저장소에는 없으므로, 몇 개가 반영되지
 * 않았는지 알릴 수 있게 그 수를 같이 들고 간다(pure/transfer-report describeCommitFailure).
 */
export class CommitFailed extends Error {
  /** 서버가 돌려준 오류(대개 ApiError) */
  readonly error: unknown;
  /** 다 올렸지만 반영되지 않은 파일 수 */
  readonly uploaded: number;

  constructor(error: unknown, uploaded: number) {
    super(error instanceof Error ? error.message : '반영하지 못했습니다.');
    this.name = 'CommitFailed';
    this.error = error;
    this.uploaded = uploaded;
  }
}

export interface CommitOptions {
  /**
   * 올리기로 했을 때 본 저장소의 내용(경로 → 해시). 주면 그 사이 바뀐 파일을 말없이 덮지 않는다(expect — API_LEVEL 7
   * 서버가 보고, 옛 서버는 무시한다). 모르면 null.
   */
  known: ReadonlyMap<string, string> | null;
  /** 그 사이 다른 사람이 바꾼 파일을 덮어쓸지, 그 파일만 뺄지. */
  askStale(paths: string[]): Promise<'overwrite' | 'skip'>;
}

/** 409 의 details.stale. */
function staleOf(err: unknown): string[] | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const stale = (err.details as { stale?: unknown } | undefined)?.stale;
  return Array.isArray(stale) ? stale.filter((path): path is string => typeof path === 'string') : null;
}

/** 저장소의 지금 내용(경로 → 해시). 전체 목록을 주지 않는 옛 서버면 null. */
async function currentHashes(repoId: string): Promise<Map<string, string> | null> {
  const { tree } = await api.listFiles(repoId, '', undefined, { recursive: true });
  return tree.recursive ? new Map(tree.files.map((file) => [file.path, file.blobHash])) : null;
}

/**
 * 파일 여러 개를 올려 커밋 하나로 반영한다. 하나도 못 올렸으면 커밋하지 않는다.
 * 도중에 멈춰도 그때까지 다 올린 파일은 반영한다 — 큰 폴더를 멈췄을 때 올린 만큼은 남게.
 *
 * 앞서 다 올렸지만 커밋하지 못한 파일(기억해 둔 해시)은 다시 보내지 않고 커밋에 바로 담는다. 서버가 그 내용을 이미
 * 치웠으면(400) 그때 진짜로 올려 다시 커밋한다. leftOut 은 다른 사람이 바꿔 빼고 반영한 경로 — uploaded 에는 없다.
 */
export async function uploadAndCommit(
  repoId: string,
  items: UploadItem[],
  onProgress: (progress: UploadProgress) => void,
  signal: AbortSignal | undefined,
  options: CommitOptions,
): Promise<UploadOutcome & CommittedUpload> {
  const baseUrl = currentApiBaseUrl();
  const keys = new Map(
    items.map((item) => [item, baseUrl === null ? null : blobKey(baseUrl, repoId, item.source, item.path)]),
  );
  const keysOf = (list: { item: UploadItem }[]) =>
    list.map(({ item }) => keys.get(item)).filter((key): key is string => typeof key === 'string');
  const memo = await rememberedBlobs(keysOf(items.map((item) => ({ item }))));

  const kept: UploadOutcome['uploaded'] = [];
  const toSend: UploadItem[] = [];
  for (const item of items) {
    const hash = memo.get(keys.get(item) ?? '');
    if (hash === undefined) toSend.push(item);
    else kept.push({ item, blob: { hash, size: item.source.size, name: item.source.name, mimeType: '' } });
  }

  let outcome: UploadOutcome =
    toSend.length > 0
      ? await uploadMany(repoId, toSend, onProgress, signal)
      : { uploaded: [], failures: [], cancelled: false, offline: false };
  let reused = kept;
  /** 고른 차례로 — 커밋에 담을 것 전부. */
  const ready = () => {
    const done = new Map([...reused, ...outcome.uploaded].map((entry) => [entry.item, entry]));
    return items.flatMap((item) => done.get(item) ?? []);
  };
  const remember = () =>
    rememberUploadedBlobs(
      ready().flatMap(({ item, blob }): [string, string][] => {
        const key = keys.get(item);
        return key ? [[key, blob.hash]] : [];
      }),
    );
  let remembered = kept.length > 0;

  for (;;) {
    const uploaded = ready();
    if (uploaded.length === 0) return { ...outcome, uploaded, commit: null, leftOut: [] };
    if (isAbandoned(signal)) {
      // 로그인이 풀린 것이면 다시 들어와 같은 파일을 올릴 때 이어 간다.
      void remember();
      return { ...outcome, uploaded, commit: null, leftOut: [] };
    }
    onProgress(committingProgress(items));
    // 멈춘 뒤에도 다 올린 것은 반영하므로 signal 은 넘기지 않는다. 그만둔 것은 assertAlive 가 본다.
    const retry = new RetryWindow();
    try {
      const { commit, leftOut } = await commitUploaded(
        uploaded.map(({ item, blob }) => ({
          path: item.path,
          blobHash: blob.hash,
          seen: options.known ? (options.known.get(item.path) ?? null) : undefined,
        })),
        {
          commit: (changes) => api.commitFiles(repoId, changes),
          wait: async () => {
            // 기다리는 동안 앱이 꺼져도 다음에 이어 가게, 처음 끊겼을 때 기억해 둔다.
            if (!remembered) {
              remembered = true;
              void remember();
            }
            // 올리다 이미 5분을 기다린 뒤면 또 기다리지 않는다.
            if (outcome.offline) throw new TransferOffline();
            await retry.wait();
          },
          isConnectionLoss: isOffline,
          staleOf,
          currentHashes: () => currentHashes(repoId),
          askStale: options.askStale,
          assertAlive: () => {
            if (isAbandoned(signal)) throw new TransferCancelled();
          },
        },
      );
      if (remembered) void forgetUploadedBlobs(keysOf(uploaded));
      const left = new Set(leftOut);
      return { ...outcome, uploaded: uploaded.filter(({ item }) => !left.has(item.path)), commit, leftOut };
    } catch (err) {
      if (isAbandoned(signal)) {
        void remember();
        return { ...outcome, uploaded, commit: null, leftOut: [] };
      }
      if (reused.length > 0 && err instanceof ApiError && err.status === 400) {
        // 기억해 둔 내용이 서버에 없다(GC·다른 계정) — 잊고, 그 파일들만 진짜로 올려 다시.
        void forgetUploadedBlobs(keysOf(reused));
        const again = await uploadMany(repoId, reused.map(({ item }) => item), onProgress, signal);
        reused = [];
        remembered = false;
        outcome = {
          uploaded: [...outcome.uploaded, ...again.uploaded],
          failures: [...outcome.failures, ...again.failures],
          cancelled: outcome.cancelled || again.cancelled,
          offline: outcome.offline || again.offline,
        };
        continue;
      }
      void remember();
      throw new CommitFailed(err, uploaded.length);
    }
  }
}
