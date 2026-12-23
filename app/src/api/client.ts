import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { MAX_COMMIT_MESSAGE_LENGTH, MAX_FILE_SIZE, MAX_PROPOSAL_TITLE_LENGTH } from '@listup/shared';
import { CONNECTION_FAILED, NO_RESPONSE } from '../lib/connection-error';
import { recordCaughtError } from '../lib/telemetry';
import { fitMessage } from '../lib/pure/fit-message';
import { peekPendingInvite } from '../lib/pure/pending-invite';
import { PerServer } from '../lib/pure/per-server';
import { retryDelayMs, shouldRetryRequest } from '../lib/pure/request-retry';
import type {
  ApiErrorBody,
  ApiErrorCode,
  CommitResult,
  DeviceLinkIssued,
  DeviceLinkStatus,
  DownloadLink,
  InboxNote,
  FileVersion,
  TrashEntry,
  UploadSession,
  UploadedBlob,
  Invite,
  InvitePreview,
  Member,
  MyProposal,
  Proposal,
  ProposalDetail,
  RecoveryCodesIssued,
  RecoveryCodesStatus,
  RepoEvent,
  RepoSummary,
  ResetPasswordResponse,
  Role,
  SignupPolicy,
  Snapshot,
  TreeListing,
  User,
} from '@listup/shared';

/**
 * 기본 서버 주소 결정 순서:
 *   1) EXPO_PUBLIC_LISTUP_API_URL 환경변수
 *   2) app.json 의 extra.listupApiUrl
 *   3) Expo 개발 서버의 호스트 (실기기에서 localhost 는 기기 자신을 가리키므로,
 *      개발 중에는 PC 의 LAN IP 를 자동으로 알아낸다)
 *
 * 사용자가 더한 서버는 서버 목록(state/servers.ts)에 저장되고, 어느 서버를 쓸지는
 * auth 가 setApiTarget 으로 주소와 토큰을 함께 적용한다.
 */
function resolveBaseUrl(): string {
  const fromEnv = process.env.EXPO_PUBLIC_LISTUP_API_URL;
  if (fromEnv) return fromEnv.replace(/\/$/, '');

  const hostUri = Constants.expoConfig?.hostUri ?? Constants.expoGoConfig?.debuggerHost;
  if (hostUri && Platform.OS !== 'web') {
    const host = hostUri.split(':')[0];
    if (host) return `http://${host}:4000`;
  }

  const fromConfig = (Constants.expoConfig?.extra as { listupApiUrl?: string } | undefined)
    ?.listupApiUrl;
  return (fromConfig ?? 'http://localhost:4000').replace(/\/$/, '');
}

export const DEFAULT_API_BASE_URL = resolveBaseUrl();

/**
 * 설치형 클라이언트로 빌드됐는지.
 *
 * 설치형에는 "이 앱을 준 서버"가 없다 — 서버가 꺼져 있어도 켜지고, 서버 목록에서 들어갈 서버를
 * 고른다. 그래서 기본 서버를 두지 않는다.
 *   - 릴리스 네이티브 빌드 (APK)
 *   - EXPO_PUBLIC_LISTUP_CLIENT=1 로 만든 웹 빌드 (PC 앱)
 * 서버가 서빙하는 웹과 개발 중(Expo Go)은 서버 모드다 — 기본 주소가 뜻이 있다.
 */
export const IS_CLIENT_BUILD =
  process.env.EXPO_PUBLIC_LISTUP_CLIENT === '1' || (Platform.OS !== 'web' && !__DEV__);

/** 요청을 보낼 서버. null 이면 아직 고른 서버가 없다(클라이언트 모드). */
let apiBaseUrl: string | null = IS_CLIENT_BUILD ? null : DEFAULT_API_BASE_URL;
let authToken: string | null = null;
/**
 * 지금 요청을 보내는 서버 주소(서버가 주는 웹이면 빈 문자열). 고른 서버가 없으면 null.
 * 끊긴 올리기 세션을 서버마다 따로 기억하는 데 쓴다(lib/transfer.ts).
 */
export function currentApiBaseUrl(): string | null {
  return apiBaseUrl;
}

/** setApiTarget 을 지켜보는 쪽(onApiTargetChange). */
const targetListeners = new Set<(change: ApiTargetChange) => void>();

/**
 * 요청을 보낼 서버와 그 서버에서 받은 토큰을 함께 바꾼다.
 * 주소와 토큰은 짝이다 — 따로 바꾸면 그 사이에 나간 요청이 한 서버의 토큰을 다른 서버로
 * 보낸다. 그래서 둘을 바꾸는 길은 이 함수 하나뿐이고, 동기 함수라 중간에 끼어들 틈이 없다.
 */
export function setApiTarget(url: string | null, token: string | null): void {
  const nextUrl = url === null ? null : url.replace(/\/+$/, '');
  const serverChanged = nextUrl !== apiBaseUrl;
  // 업로드 한도는 서버마다 다르므로 주소가 바뀌면 다시 받아온다.
  if (serverChanged) serverLimitsCache.clear();
  apiBaseUrl = nextUrl;
  authToken = token;
  for (const listener of targetListeners) listener({ serverChanged, token });
}

/** 요청 대상이 바뀐 것 — serverChanged 는 주소가 달라졌는지, token 은 새 토큰(null 이면 로그아웃·세션 끊김). */
export interface ApiTargetChange {
  serverChanged: boolean;
  token: string | null;
  /** 서버가 토큰을 거절해(401) 세션이 끊긴 것이면 'unauthorized'. setApiTarget 으로 바꾼 것에는 없다. */
  reason?: 'unauthorized';
}

/**
 * setApiTarget 이 불릴 때와 401 로 세션이 끊길 때(dropSession) 알림을 받는다. 화면 밖에서 이어지는 전송(lib/transfer-store.ts)이 서버가 바뀌거나
 * 로그아웃하면 그만두는 데 쓴다 — 안 그러면 옛 서버의 업로드 id 로 새 서버에 커밋을 보낸다. 해지 함수를 돌려준다.
 */
export function onApiTargetChange(listener: (change: ApiTargetChange) => void): () => void {
  targetListeners.add(listener);
  return () => {
    targetListeners.delete(listener);
  };
}

/** 서버가 알려준 한도. 서버마다 다르므로 물어본 주소와 함께 적고, 주소가 바뀌면 비운다(setApiTarget). */
const serverLimitsCache = new PerServer<ServerLimits>();

/** 서버 설정의 업로드 한도. */
export interface ServerLimits {
  /** 파일 하나의 한도(바이트, LISTUP_MAX_UPLOAD_MB). */
  maxUploadBytes: number;
  /** 저장소 하나의 용량 한도(바이트, LISTUP_MAX_REPO_MB). 알려 주지 않는 서버(API_LEVEL 6 미만)·연결 실패면 null. */
  maxRepoBytes: number | null;
  /** 서버의 API 수준(health `apiLevel`, 없는 서버는 1). 서버에 닿지 못했으면 null — 모른다. */
  apiLevel: number | null;
  /** 누가 가입할 수 있는지(API_LEVEL 9 미만 서버는 누구나 — null). */
  signup: SignupPolicy | null;
}

/**
 * 서버의 업로드 한도. 실제 한도는 서버 설정이므로 서버(/api/health)에 물어보고, 응답에 값이 없거나 서버에
 * 닿지 못하면 파일 하나는 공용 기본값으로 거르고 저장소 용량은 보지 않는다(null). 최종 판정은 어차피 서버(413)가 한다.
 */
export async function getServerLimits(): Promise<ServerLimits> {
  const asked = apiBaseUrl;
  const cached = serverLimitsCache.get(asked);
  if (cached !== null) return cached;
  try {
    // 올리기 직전에 묻는다 — 닿지 않으면 기본값으로 가면 되므로 다시 보내며 기다리지 않는다.
    const health = await request<{ maxUploadBytes?: unknown; maxRepoBytes?: unknown; apiLevel?: unknown; signup?: unknown }>('/api/health', {
      retry: false,
    });
    if (typeof health.maxUploadBytes === 'number' && health.maxUploadBytes > 0) {
      const limits: ServerLimits = {
        maxUploadBytes: health.maxUploadBytes,
        maxRepoBytes: typeof health.maxRepoBytes === 'number' && health.maxRepoBytes > 0 ? health.maxRepoBytes : null,
        apiLevel: typeof health.apiLevel === 'number' ? health.apiLevel : 1,
        signup: health.signup === 'invite' || health.signup === 'open' ? health.signup : null,
      };
      serverLimitsCache.set(asked, limits);
      return limits;
    }
  } catch {
    // 일시적 연결 실패 — 기본값으로 진행하고 다음 기회에 다시 물어본다.
  }
  return { maxUploadBytes: MAX_FILE_SIZE, maxRepoBytes: null, apiLevel: null, signup: null };
}

/** 파일 하나의 업로드 한도(바이트) — {@link getServerLimits} 의 한 부분. */
export async function getMaxUploadBytes(): Promise<number> {
  return (await getServerLimits()).maxUploadBytes;
}

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly details?: unknown;
  /**
   * 서버 오류(5xx)일 때 서버가 준 번호 — 서버 로그의 reqId 와 같다. 사용자가 알려 줄 수 있게 메시지 끝에도
   * "(오류 번호 …)" 로 붙는다(토스트·ErrorNotice 가 모두 message 를 보인다).
   */
  readonly requestId?: string;

  constructor(status: number, code: ApiErrorCode, message: string, details?: unknown, requestId?: string) {
    super(requestId ? `${message} (오류 번호 ${requestId})` : message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }

  /** 병합 충돌 시 서버가 알려주는 경로 목록. */
  get conflicts(): string[] {
    const details = this.details as { conflicts?: unknown } | undefined;
    return Array.isArray(details?.conflicts) ? (details!.conflicts as string[]) : [];
  }
}

/** 오류 응답의 requestId — 서버 오류(5xx)에만. 4xx 는 사용자가 고칠 일이라 번호를 붙이지 않는다. */
function serverRequestId(status: number, parsed: ApiErrorBody | null): string | undefined {
  if (status < 500) return undefined;
  const id = parsed?.requestId;
  return typeof id === 'string' && id ? id : undefined;
}

/** 토큰이 더는 유효하지 않을 때 무효가 된 그 토큰으로 호출된다 (자동 로그아웃). */
let onUnauthorized: ((token: string) => void) | null = null;

export function setUnauthorizedHandler(handler: ((token: string) => void) | null): void {
  onUnauthorized = handler;
}

/**
 * 서버가 토큰을 거절했다(401) — 세션을 지우고 알린다. request 와 sendBytes 가 함께 쓴다.
 *
 * 판정은 "그 요청에 쓴 서버와 토큰" 기준이다. 요청이 돌아오는 사이 새로 로그인했거나 다른 서버로 옮겼다면
 * 늦게 온 401 이 지금 세션을 지우면 안 된다.
 *
 * 전송 스토어(onApiTargetChange)에 먼저 알린다. 예전에는 토큰만 지우고 onUnauthorized 만 불러, 올리던
 * 전송이 그만두지 않고 토큰 없이 커밋을 시도하거나 이어 올리기 기억을 지웠다(401 을 "다시 해도 소용없는
 * 실패"로 봐서). 알림이 동기라 이 함수가 끝나기 전에 전송의 signal 이 끊긴다.
 */
function dropSession(usedBaseUrl: string | null, usedToken: string | null): void {
  if (!usedToken || authToken !== usedToken || apiBaseUrl !== usedBaseUrl) return;
  authToken = null;
  for (const listener of targetListeners) listener({ serverChanged: false, token: null, reason: 'unauthorized' });
  onUnauthorized?.(usedToken);
}

export function authHeaders(): Record<string, string> {
  return authToken ? { Authorization: `Bearer ${authToken}` } : {};
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** FormData 를 보낼 때는 Content-Type 을 브라우저/RN 이 정하게 둔다. */
  formData?: FormData;
  signal?: AbortSignal;
  /** 이 요청만 기다리는 시간을 바꾼다(ms). 서버가 오래 걸리는 일(업로드 완료 재해시)에 쓴다. */
  timeoutMs?: number;
  /**
   * false 면 실패해도 자동으로 다시 보내지 않는다(GET 만 해당 — 다른 메서드는 원래 다시 보내지 않는다).
   * 자기 재시도 창이 있는 올리기와, 늦어지면 안 되는 시작 때의 확인에 쓴다.
   */
  retry?: boolean;
}

/** 서버 응답을 기다리는 최대 시간. 파일 업로드(FormData)에는 적용하지 않는다. */
const REQUEST_TIMEOUT_MS = 30_000;

/** 여러 파일 커밋을 기다리는 시간. */
const COMMIT_TIMEOUT_MS = 2 * 60_000;

/** 제안 목록을 한 번에 받는 수. 변경 이력(서버 기본 30)과 같게. */
const PROPOSAL_PAGE_SIZE = 30;

/** 내 제안을 받는 최대 수 — 서버가 허락하는 가장 큰 값(정하지 않으면 50). 이만큼 오면 화면이 더 있을 수 있다고 알린다. */
export const MY_PROPOSALS_LIMIT = 100;

/** 응답을 기다리다 시간이 다 돼 난 오류 — 연결 실패와 상태(0)가 같아, 다시 보낼지 정할 때 이것으로 가른다. */
const timedOutErrors = new WeakSet<ApiError>();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 요청을 보낸다. 조회(GET)가 연결 실패나 프록시·터널의 일시 오류(502·503·504·52x)로 실패하면 짧게 기다렸다 두 번까지 다시
 * 보낸다(판정은 lib/pure/request-retry — 바꾸는 요청·호출자가 signal 을 준 요청·시간 초과는 다시 보내지 않는다).
 *
 * 요청 실패(ApiError — 연결 끊김·시간 초과는 0, 그 밖은 HTTP 상태)를 실행 기록의 잡힌 예외로 센다 —
 * 다시 보내 성공한 것은 사용자가 본 실패가 아니라 세지 않고, 마지막 실패만 센다.
 * 종류 이름은 `ApiError.<상태>` 뿐이고 주소·메시지는 남기지 않는다(lib/telemetry.ts).
 */
async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  // 기다리는 사이 서버를 바꾸거나 로그아웃·로그인했으면 다시 보내지 않는다 — 옛 화면의 요청이 새 서버로 간다.
  const usedBaseUrl = apiBaseUrl;
  const usedToken = authToken;
  const startedAt = Date.now();
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await sendRequest<T>(path, options);
    } catch (err) {
      if (
        err instanceof ApiError &&
        // 고른 서버가 없으면 요청이 나가지도 않는다 — 다시 해도 같은 안내라, 기다리게 하지 않고 바로 알린다.
        usedBaseUrl !== null &&
        shouldRetryRequest({
          method: options.method,
          attempt,
          status: err.status,
          timedOut: timedOutErrors.has(err),
          hasCallerSignal: options.signal !== undefined,
          hasBody: options.body !== undefined || options.formData !== undefined,
          optedOut: options.retry === false,
          elapsedMs: Date.now() - startedAt,
        })
      ) {
        await sleep(retryDelayMs(attempt));
        if (apiBaseUrl === usedBaseUrl && authToken === usedToken) continue;
      }
      if (err instanceof ApiError) recordCaughtError(err, `ApiError.${err.status}`);
      throw err;
    }
  }
}

async function sendRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  if (apiBaseUrl === null) {
    throw new ApiError(0, 'internal', '들어갈 서버를 먼저 골라 주세요.');
  }
  const headers: Record<string, string> = { ...authHeaders() };
  let body: BodyInit | undefined;

  if (options.formData) {
    body = options.formData as unknown as BodyInit;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  // 401 판정은 "이 요청에 쓴 서버와 토큰" 기준으로 한다. 요청이 돌아오는 사이 새로
  // 로그인했거나 다른 서버로 옮겼다면, 늦게 온 401 이 지금 세션을 지우면 안 된다.
  const usedBaseUrl = apiBaseUrl;
  const usedToken = authToken;

  // 호출자가 signal 을 주지 않은 일반 요청에는 타임아웃을 건다.
  // (Hermes 에는 AbortSignal.timeout 이 없어 setTimeout + abort 로 만든다.)
  let signal = options.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  if (!signal && !options.formData) {
    const controller = new AbortController();
    signal = controller.signal;
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  }
  const timeoutError = () => {
    const error = new ApiError(0, 'internal', `${NO_RESPONSE} 잠시 후 다시 시도해 주세요.`);
    timedOutErrors.add(error);
    return error;
  };

  try {
    let response: Response;
    try {
      response = await fetch(`${apiBaseUrl}${path}`, {
        method: options.method ?? 'GET',
        headers,
        body,
        signal,
      });
    } catch (err) {
      if (timedOut) throw timeoutError();
      throw new ApiError(
        0,
        'internal',
        `${CONNECTION_FAILED} (${apiBaseUrl})\n서버가 켜져 있는지 확인해 주세요.`,
        err,
      );
    }

    if (response.status === 401) dropSession(usedBaseUrl, usedToken);

    if (!response.ok) {
      let parsed: ApiErrorBody | null = null;
      try {
        parsed = (await response.json()) as ApiErrorBody;
      } catch {
        // 본문이 JSON 이 아닌 경우 (프록시 오류 등)
      }
      throw new ApiError(
        response.status,
        parsed?.error?.code ?? 'internal',
        parsed?.error?.message ?? `요청이 실패했습니다. (HTTP ${response.status})`,
        parsed?.error?.details,
        serverRequestId(response.status, parsed),
      );
    }

    if (response.status === 204) return undefined as T;
    try {
      return (await response.json()) as T;
    } catch (err) {
      // 본문을 받는 도중 타임아웃이 걸린 경우
      if (timedOut) throw timeoutError();
      throw err;
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 업로드용 파일 소스 — 웹에서는 File, 네이티브에서는 uri 기반.
 * relativePath 는 폴더를 통째로 고른 경우 그 폴더 안에서의 경로(맨 위 폴더 이름 포함, 예: `사진/여름/a.jpg`).
 * lastModified 는 기기에서 마지막으로 고친 때(ms). 모르면 없다 — 이미 올린 파일을 건너뛸 때 쓴다.
 */
export type UploadSource =
  | { kind: 'web'; file: File; name: string; size: number; relativePath?: string; lastModified?: number }
  | {
      kind: 'native';
      uri: string;
      name: string;
      size: number;
      mimeType: string;
      relativePath?: string;
      lastModified?: number;
    }
  /**
   * PC 앱에서 고른 폴더 안의 파일 — 창은 직접 못 읽고 PC 앱(main)이 조각을 읽어 준다. 나눠 올리기로만.
   * lastModified 는 끊긴 올리기를 이어 갈 때 같은 파일인지 보는 데만 쓴다(1.9 PC 앱은 주지 않는다).
   */
  | { kind: 'desktop'; root: string; relativePath: string; name: string; size: number; lastModified?: number };

/** 조각 하나를 보내는 동안 기다리는 최대 시간. 느린 모바일 망에서 8MB 가 넉넉히 들어가게. */
const CHUNK_TIMEOUT_MS = 120_000;

/**
 * 바이트를 그대로 보내고 JSON 응답을 받는다 — 나눠 올리기 조각용. 보낸 양을 onProgress 로 알려 준다.
 * fetch 는 올리는 진행률을 주지 않아 XMLHttpRequest 를 쓴다(웹·네이티브 모두 있다).
 * 401 처리는 request 와 같다(dropSession) — 이 요청에 쓴 서버·토큰이 지금과 같을 때만 세션을 지운다.
 * 조각은 다시 보내지 않는다 — 끊기면 lib/transfer.ts 가 서버에 받은 위치를 물어 이어 간다.
 */
function sendBytes<T>(
  method: 'PUT' | 'POST',
  path: string,
  bytes: Uint8Array,
  onProgress?: (loaded: number) => void,
  signal?: AbortSignal,
): Promise<T> {
  if (apiBaseUrl === null) return Promise.reject(new ApiError(0, 'internal', '들어갈 서버를 먼저 골라 주세요.'));
  if (signal?.aborted) return Promise.reject(new ApiError(0, 'internal', '멈췄습니다.'));
  const usedBaseUrl = apiBaseUrl;
  const usedToken = authToken;
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    // 멈추면 보내던 조각을 바로 끊는다. 부른 쪽이 signal.aborted 로 멈춘 것을 알아본다.
    const onAbort = () => xhr.abort();
    signal?.addEventListener('abort', onAbort);
    const settle = () => signal?.removeEventListener('abort', onAbort);
    xhr.onabort = () => {
      settle();
      reject(new ApiError(0, 'internal', '멈췄습니다.'));
    };
    xhr.open(method, `${usedBaseUrl}${path}`);
    xhr.timeout = CHUNK_TIMEOUT_MS;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    if (usedToken) xhr.setRequestHeader('Authorization', `Bearer ${usedToken}`);
    if (onProgress) xhr.upload.onprogress = (event) => onProgress(event.loaded);
    const networkError = () => {
      settle();
      reject(new ApiError(0, 'internal', `${CONNECTION_FAILED} (${usedBaseUrl})\n연결을 확인해 주세요.`));
    };
    xhr.onerror = networkError;
    xhr.ontimeout = networkError;
    xhr.onload = () => {
      // settle 로 abort 리스너를 뗀 뒤라, dropSession 이 전송을 그만두게 해도 이 xhr 을 다시 끊지 않는다.
      settle();
      if (xhr.status === 401) dropSession(usedBaseUrl, usedToken);
      let parsed: unknown = null;
      try {
        parsed = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        // 본문이 JSON 이 아닌 경우 (프록시 오류 등)
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(parsed as T);
        return;
      }
      const error = (parsed as ApiErrorBody | null)?.error;
      reject(
        new ApiError(
          xhr.status,
          error?.code ?? 'internal',
          error?.message ?? `요청이 실패했습니다. (HTTP ${xhr.status})`,
          error?.details,
          serverRequestId(xhr.status, parsed as ApiErrorBody | null),
        ),
      );
    };
    // RN 의 XMLHttpRequest 는 Uint8Array 가 아니라 ArrayBuffer 를 받는다. 더 큰 버퍼의 일부를 가리키는
    // 배열이면 그 구간만 떼어 보낸다.
    const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
    xhr.send((whole ? bytes.buffer : bytes.slice().buffer) as ArrayBuffer);
  });
}

/** 서버가 준 경로(/api/…)를 지금 서버 주소가 붙은 전체 주소로. 이미 전체 주소면 그대로. */
export function resolveApiUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return `${apiBaseUrl ?? ''}${pathOrUrl}`;
}

function toFormData(source: UploadSource): FormData {
  const form = new FormData();
  if (source.kind === 'web') {
    form.append('file', source.file, source.name);
  } else if (source.kind === 'desktop') {
    throw new ApiError(0, 'internal', 'PC 앱 폴더의 파일은 나눠 올리기로만 올립니다.');
  } else {
    // RN 의 FormData 는 {uri, name, type} 형태를 파일로 인식한다.
    form.append('file', {
      uri: source.uri,
      name: source.name,
      type: source.mimeType,
    } as unknown as Blob);
  }
  return form;
}

/**
 * 연결 코드를 **그 주소의 서버**에서 토큰으로 바꾼다 — 아직 고르지 않은 서버일 수 있어 요청 대상(setApiTarget)을
 * 거치지 않고 직접 보낸다. 토큰은 보내지 않는다. 받은 토큰을 어디에 넣을지는 부른 쪽(state/auth)이 정한다.
 */
export async function redeemDeviceLinkAt(baseUrl: string, code: string): Promise<{ token: string; user: User }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/auth/device-links/redeem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
        signal: controller.signal,
      });
    } catch {
      throw new ApiError(0, 'internal', `${CONNECTION_FAILED} 서버가 켜져 있는지 확인해 주세요.`);
    }
    const body = (await response.json().catch(() => null)) as
      | ({ token?: unknown; user?: unknown } & Partial<ApiErrorBody>)
      | null;
    if (!response.ok) {
      // 옛 서버(API_LEVEL 8 미만)에는 이 경로가 없다.
      if (response.status === 404) {
        throw new ApiError(404, 'not_found', '이 서버는 기기 연결을 지원하지 않습니다. 서버를 업데이트해 주세요.');
      }
      throw new ApiError(
        response.status,
        body?.error?.code ?? 'internal',
        body?.error?.message ?? '기기를 연결하지 못했습니다.',
        body?.error?.details,
      );
    }
    if (!body || typeof body.token !== 'string' || !body.user) {
      throw new ApiError(0, 'internal', '서버 응답을 읽지 못했습니다.');
    }
    return { token: body.token, user: body.user as User };
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  // 인증 ------------------------------------------------------------------
  /**
   * 들고 있는 초대 코드가 이 서버의 것이면 늘 함께 보낸다 — 초대받은 사람만 받는 서버(health `signup: 'invite'`)는 이것이
   * 있어야 받아 주고, 다른 서버는 무시한다. 코드는 가입에 쓰이지 않고 남아, 가입 뒤 참여에 쓰인다.
   */
  signup: (payload: { email: string; password: string; displayName: string }) => {
    const inviteCode = peekPendingInvite(apiBaseUrl);
    return request<{ token: string; user: User }>('/api/auth/signup', {
      method: 'POST',
      body: inviteCode ? { ...payload, inviteCode } : payload,
    });
  },

  login: (payload: { email: string; password: string }) =>
    request<{ token: string; user: User }>('/api/auth/login', { method: 'POST', body: payload }),

  /**
   * 재설정 코드(운영자) 또는 복구 코드(본인, apiLevel 7)로 새 비밀번호를 정한다. 성공하면 바로 로그인된다.
   * 복구 코드면 아이디를 비워도 된다 — 응답의 user.email 이 아이디다.
   */
  resetPassword: (payload: { email?: string; code: string; newPassword: string }) =>
    request<ResetPasswordResponse>('/api/auth/reset', { method: 'POST', body: payload }),

  /** 내 복구 코드가 몇 개 남았나 (apiLevel 7). 옛 서버는 404. */
  recoveryCodes: () => request<RecoveryCodesStatus>('/api/auth/recovery-codes'),

  /** 복구 코드를 새로 만든다 — 이전 것은 모두 못 쓰게 된다. 원문은 이 응답에서 한 번만 (apiLevel 7). */
  issueRecoveryCodes: (payload: { currentPassword: string }) =>
    request<RecoveryCodesIssued>('/api/auth/recovery-codes', { method: 'POST', body: payload }),

  // 앱을 켤 때 부른다(state/auth) — 서버가 꺼져 있으면 저장해 둔 사용자로 바로 시작하게 다시 보내지 않는다.
  me: () => request<{ user: User }>('/api/auth/me', { retry: false }),

  updateProfile: (payload: { displayName: string }) =>
    request<{ user: User }>('/api/auth/me', { method: 'PATCH', body: payload }),

  /** 성공하면 새 토큰을 준다 — 서버가 이전 토큰을 전부 끊으므로 이 값으로 갈아 끼워야 한다. */
  changePassword: (payload: { currentPassword: string; newPassword: string }) =>
    request<{ ok: true; token: string }>('/api/auth/password', { method: 'POST', body: payload }),

  /** 이 토큰을 서버에서 끊는다 (apiLevel 5). 옛 서버는 404 — 그때는 기기에서만 지운다. */
  logout: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST' }),

  /** 다른 기기 모두 로그아웃 (apiLevel 5). 새 토큰으로 이 기기의 세션을 갈아 끼워야 한다. */
  logoutOthers: () => request<{ token: string }>('/api/auth/logout-others', { method: 'POST' }),

  // 기기 연결 · 내 파일함 (apiLevel 8) --------------------------------------
  /** 다른 기기를 내 계정에 잇는 일회용 코드를 만든다. 앞서 만든 코드는 못 쓰게 된다. 옛 서버는 404. */
  createDeviceLink: () => request<DeviceLinkIssued>('/api/auth/device-links', { method: 'POST' }),

  /** 만든 코드를 다른 기기가 썼는지. */
  deviceLinkStatus: (id: string) => request<DeviceLinkStatus>(`/api/auth/device-links/${encodeURIComponent(id)}`),

  /** 연결 코드로 토큰을 받는다 — 로그인 전에, 코드가 가리키는 서버를 지금 서버로 고른 뒤 부른다. */
  redeemDeviceLink: (code: string) =>
    request<{ token: string; user: User }>('/api/auth/device-links/redeem', { method: 'POST', body: { code } }),

  /** 내 파일함 — 없으면 만든다. 옛 서버는 404. */
  ensureInbox: () => request<{ repo: RepoSummary }>('/api/inbox', { method: 'POST' }),

  listNotes: () => request<{ notes: InboxNote[] }>('/api/inbox/notes'),

  addNote: (body: string) => request<{ note: InboxNote }>('/api/inbox/notes', { method: 'POST', body: { body } }),

  deleteNote: (noteId: string) =>
    request<{ ok: true }>(`/api/inbox/notes/${encodeURIComponent(noteId)}`, { method: 'DELETE' }),

  // 저장소 ----------------------------------------------------------------
  listRepos: () => request<{ repos: RepoSummary[] }>('/api/repos'),

  createRepo: (payload: { name: string; description?: string }) =>
    request<{ repo: RepoSummary }>('/api/repos', { method: 'POST', body: payload }),

  getRepo: (repoId: string) => request<{ repo: RepoSummary }>(`/api/repos/${repoId}`),

  updateRepo: (repoId: string, payload: { name?: string; description?: string }) =>
    request<{ repo: RepoSummary }>(`/api/repos/${repoId}`, { method: 'PATCH', body: payload }),

  deleteRepo: (repoId: string) =>
    request<{ ok: true }>(`/api/repos/${repoId}`, { method: 'DELETE' }),

  listMembers: (repoId: string) => request<{ members: Member[] }>(`/api/repos/${repoId}/members`),

  setMemberRole: (repoId: string, userId: string, role: Role) =>
    request<{ members: Member[] }>(`/api/repos/${repoId}/members/${userId}`, {
      method: 'PATCH',
      body: { role },
    }),

  removeMember: (repoId: string, userId: string) =>
    request<{ ok: true }>(`/api/repos/${repoId}/members/${userId}`, { method: 'DELETE' }),

  transferOwnership: (repoId: string, userId: string) =>
    request<{ repo: RepoSummary }>(`/api/repos/${repoId}/transfer`, {
      method: 'POST',
      body: { userId },
    }),

  /** 활동 기록 — 멤버·초대 변화 (소유자, apiLevel 5). 옛 서버는 404. */
  repoEvents: (repoId: string, before?: number | null) => {
    const params = new URLSearchParams({ limit: '30' });
    if (before != null) params.set('before', String(before));
    return request<{ events: RepoEvent[]; next: { before: number } | null }>(
      `/api/repos/${repoId}/events?${params.toString()}`,
    );
  },

  /** 변경 이력. `cursor` 는 이전 응답의 `next` 를 그대로 넘긴다 (더 보기). */
  history: (repoId: string, cursor?: { before: number; beforeId: string } | null) => {
    const params = new URLSearchParams();
    if (cursor) {
      params.set('before', String(cursor.before));
      params.set('beforeId', cursor.beforeId);
    }
    const qs = params.toString();
    return request<{
      snapshots: Snapshot[];
      /** 더 볼 게 있으면 다음 요청에 넘길 커서, 없으면 null. */
      next: { before: number; beforeId: string } | null;
    }>(`/api/repos/${repoId}/history${qs ? `?${qs}` : ''}`);
  },

  /** 파일 하나의 버전 (서버 1.5.0+, apiLevel 3). 옛 서버는 404. */
  fileVersions: (repoId: string, path: string, cursor?: { before: number; beforeId: string } | null) => {
    const params = new URLSearchParams({ path });
    if (cursor) {
      params.set('before', String(cursor.before));
      params.set('beforeId', cursor.beforeId);
    }
    return request<{ versions: FileVersion[]; next: { before: number; beforeId: string } | null }>(
      `/api/repos/${repoId}/files/versions?${params.toString()}`,
    );
  },

  /** 휴지통 (서버 1.5.0+, apiLevel 3). 옛 서버는 404. */
  trash: (repoId: string) => request<{ entries: TrashEntry[] }>(`/api/repos/${repoId}/trash`),

  // 파일 ------------------------------------------------------------------
  listFiles: (repoId: string, path = '', snapshotId?: string, options: { recursive?: boolean } = {}) => {
    const params = new URLSearchParams();
    if (path) params.set('path', path);
    if (snapshotId) params.set('snapshot', snapshotId);
    if (options.recursive) params.set('recursive', '1');
    const qs = params.toString();
    return request<{ tree: TreeListing }>(`/api/repos/${repoId}/files${qs ? `?${qs}` : ''}`);
  },

  uploadFile: (repoId: string, path: string, source: UploadSource) =>
    request<{ file: { path: string; size: number }; snapshotId: string; unchanged: boolean }>(
      `/api/repos/${repoId}/files?path=${encodeURIComponent(path)}`,
      { method: 'POST', formData: toFormData(source) },
    ),

  deletePath: (repoId: string, path: string) =>
    request<{ removed: string[]; snapshotId: string }>(
      `/api/repos/${repoId}/files?path=${encodeURIComponent(path)}`,
      { method: 'DELETE' },
    ),

  movePath: (repoId: string, from: string, to: string) =>
    request<{ moved: number; snapshotId: string }>(`/api/repos/${repoId}/files/move`, {
      method: 'POST',
      body: { from, to },
    }),

  // 나눠 올리기 (lib/transfer.ts 가 쓴다) ----------------------------------
  startUpload: (repoId: string, payload: { name: string; size: number }) =>
    request<{ upload: UploadSession }>(`/api/repos/${repoId}/uploads`, { method: 'POST', body: payload }),

  // 올리기에는 자기 재시도 창(lib/transfer.ts RetryWindow)이 있다 — 여기서도 다시 보내면 이중으로 기다리고,
  // 그 사이에는 멈추기가 먹지 않는다.
  getUpload: (uploadId: string) => request<{ upload: UploadSession }>(`/api/uploads/${uploadId}`, { retry: false }),

  putChunk: (
    uploadId: string,
    offset: number,
    bytes: Uint8Array,
    onProgress?: (loaded: number) => void,
    signal?: AbortSignal,
  ) => sendBytes<{ upload: UploadSession }>('PUT', `/api/uploads/${uploadId}?offset=${offset}`, bytes, onProgress, signal),

  completeUpload: (uploadId: string) =>
    // 서버가 조립한 파일을 처음부터 다시 해시한다(최대 2GB) — 30초로는 모자랄 수 있어 길게 기다린다.
    request<{ blob: UploadedBlob }>(`/api/uploads/${uploadId}/complete`, {
      method: 'POST',
      timeoutMs: 10 * 60_000,
    }),

  cancelUpload: (uploadId: string) =>
    request<{ ok: true }>(`/api/uploads/${uploadId}`, { method: 'DELETE' }),

  /**
   * 올려 둔 파일 여러 개를 스냅샷 하나로. blobHash 가 null 이면 삭제. 설명은 여기서 한도에 맞춘다 — 경로가 긴 파일도
   * 지우고 옮기고 되돌릴 수 있게(lib/pure/fit-message). `expect` 는 그 경로의 지금 내용이 이 해시일 때만(null 이면 비어 있을 때만) — 옛 목록으로 만든
   * 커밋이 그 사이 바뀐 파일을 되돌리지 않게(apiLevel 7, 옛 서버는 무시). 어긋나면 409 `details.stale`.
   */
  commitFiles: (
    repoId: string,
    changes: { path: string; blobHash: string | null; expect?: string | null }[],
    message?: string,
  ) =>
    request<CommitResult>(`/api/repos/${repoId}/files/commit`, {
      method: 'POST',
      // 파일 수천 개짜리 커밋은 느린 서버에서 30초를 넘긴다 — 다 올린 것을 시간 초과로 버리지 않게.
      timeoutMs: COMMIT_TIMEOUT_MS,
      body: { changes, ...(message ? { message: fitMessage(message, MAX_COMMIT_MESSAGE_LENGTH) } : {}) },
    }),

  /** 로그인 헤더 없이 받을 수 있는 짧게 사는 링크. archive 면 폴더를 zip 으로. */
  downloadLink: (repoId: string, payload: { path: string; snapshot?: string; archive?: boolean }) =>
    request<DownloadLink>(`/api/repos/${repoId}/download-link`, { method: 'POST', body: payload }),

  /** 제안에 담을 파일을 미리 올린다. 저장소 내용은 아직 바뀌지 않는다. */
  uploadBlob: (repoId: string, source: UploadSource) =>
    request<{ blob: { hash: string; size: number; mimeType: string; name: string } }>(
      `/api/repos/${repoId}/blobs`,
      { method: 'POST', formData: toFormData(source) },
    ),

  fileUrl: (repoId: string, path: string, options: { snapshotId?: string; inline?: boolean } = {}) => {
    const params = new URLSearchParams({ path });
    if (options.snapshotId) params.set('snapshot', options.snapshotId);
    if (options.inline) params.set('inline', '1');
    return `${apiBaseUrl ?? ''}/api/repos/${repoId}/raw?${params.toString()}`;
  },

  proposalFileUrl: (proposalId: string, path: string, inline = false) => {
    const params = new URLSearchParams({ path });
    if (inline) params.set('inline', '1');
    return `${apiBaseUrl ?? ''}/api/proposals/${proposalId}/raw?${params.toString()}`;
  },

  // 초대 ------------------------------------------------------------------
  listInvites: (repoId: string) => request<{ invites: Invite[] }>(`/api/repos/${repoId}/invites`),

  createInvite: (repoId: string, payload: { role?: Role; expiresInDays?: number | null; maxUses?: number | null }) =>
    request<{ invite: Invite }>(`/api/repos/${repoId}/invites`, { method: 'POST', body: payload }),

  revokeInvite: (inviteId: string) =>
    request<{ ok: true }>(`/api/invites/${inviteId}`, { method: 'DELETE' }),

  previewInvite: (code: string) =>
    request<{ invite: InvitePreview }>(`/api/invites/${encodeURIComponent(code)}`),

  joinInvite: (code: string) =>
    request<{ repo: RepoSummary; alreadyMember: boolean }>(
      `/api/invites/${encodeURIComponent(code)}/join`,
      { method: 'POST' },
    ),

  // 변경 제안 --------------------------------------------------------------
  /**
   * 제안 목록 한 페이지(번호 큰 것부터). apiLevel 3 이하 서버는 limit 을 모르고 전부 주며 next 가 없다 — null 로 맞춘다.
   */
  listProposals: async (
    repoId: string,
    status?: 'open' | 'merged' | 'closed',
    cursor?: { before: number } | null,
  ) => {
    const params = new URLSearchParams({ limit: String(PROPOSAL_PAGE_SIZE) });
    if (status) params.set('status', status);
    if (cursor) params.set('before', String(cursor.before));
    const page = await request<{ proposals: Proposal[]; next?: { before: number } | null }>(
      `/api/repos/${repoId}/proposals?${params.toString()}`,
    );
    return { proposals: page.proposals, next: page.next ?? null };
  },

  /** 제목은 여기서 한도에 맞춘다(커밋 설명과 같다). */
  createProposal: (
    repoId: string,
    payload: { title: string; description?: string; changes: { path: string; blobHash: string | null }[] },
  ) =>
    request<{ proposal: ProposalDetail }>(`/api/repos/${repoId}/proposals`, {
      method: 'POST',
      body: { ...payload, title: fitMessage(payload.title, MAX_PROPOSAL_TITLE_LENGTH) },
    }),

  getProposal: (proposalId: string) =>
    request<{ proposal: ProposalDetail }>(`/api/proposals/${proposalId}`),

  /** 제목·설명 고치기 — 작성자만, 열린 제안만(서버 판정). */
  updateProposal: (proposalId: string, payload: { title: string; description: string }) =>
    request<{ proposal: ProposalDetail }>(`/api/proposals/${proposalId}`, { method: 'PATCH', body: payload }),

  commentOnProposal: (proposalId: string, body: string) =>
    request<{ comments: ProposalDetail['comments'] }>(`/api/proposals/${proposalId}/comments`, {
      method: 'POST',
      body: { body },
    }),

  mergeProposal: (proposalId: string) =>
    request<{ proposal: ProposalDetail; snapshotId: string }>(
      `/api/proposals/${proposalId}/merge`,
      { method: 'POST' },
    ),

  /** 이유는 apiLevel 5 서버만 의견으로 남긴다. 옛 서버는 무시하고 닫는다. */
  closeProposal: (proposalId: string, reason?: string) =>
    request<{ proposal: ProposalDetail }>(`/api/proposals/${proposalId}/close`, {
      method: 'POST',
      body: reason ? { reason } : {},
    }),

  /** 내가 올린 제안, 저장소를 가로질러 (apiLevel 5). 옛 서버는 404. */
  myProposals: () => request<{ proposals: MyProposal[] }>(`/api/proposals/mine?limit=${MY_PROPOSALS_LIMIT}`),

  reopenProposal: (proposalId: string) =>
    request<{ proposal: ProposalDetail }>(`/api/proposals/${proposalId}/reopen`, { method: 'POST' }),
};
