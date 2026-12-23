import type { ApiErrorCode } from '@listup/shared';

const STATUS: Record<ApiErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  payload_too_large: 413,
  too_many_requests: 429,
  internal: 500,
};

/** 클라이언트에 그대로 전달해도 되는 에러. */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.statusCode = STATUS[code];
    this.details = details;
  }
}

/** 보내던 쪽이 멈춰 받기를 그만둔 직접 올리기. 본문이 남아 있어 응답 뒤 연결을 닫는다(app.ts). */
export class StalledUpload extends ApiError {
  constructor() {
    super('bad_request', '파일을 보내던 연결이 멈춰 받기를 그만뒀습니다. 다시 올려 주세요.');
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new ApiError('bad_request', message, details);
export const unauthorized = (message = '로그인이 필요합니다.') =>
  new ApiError('unauthorized', message);
export const forbidden = (message = '권한이 없습니다.') => new ApiError('forbidden', message);
export const notFound = (message = '대상을 찾을 수 없습니다.') => new ApiError('not_found', message);
export const conflict = (message: string, details?: unknown) =>
  new ApiError('conflict', message, details);
export const tooLarge = (message: string) => new ApiError('payload_too_large', message);
/**
 * 서버 디스크가 찼을 때. 500("서버 오류")이면 사용자가 할 일을 모르고 다시 올리기만 한다. 앱이 용량 문제로 다루게
 * 한도 초과와 같은 코드(413)를 쓴다.
 */
export const diskFull = () =>
  tooLarge('서버 컴퓨터의 저장 공간이 부족합니다. 서버 주인에게 공간을 비워 달라고 알려 주세요.');

/** 쓰다가 디스크가 찼다는 오류인지 — 파일(ENOSPC·EDQUOT)과 DB(SQLITE_FULL). */
export function isDiskFull(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 'ENOSPC' || code === 'EDQUOT' || code === 'SQLITE_FULL';
}

export const tooManyRequests = (message: string, details?: unknown) =>
  new ApiError('too_many_requests', message, details);
