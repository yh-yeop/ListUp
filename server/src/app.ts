import { createHmac, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { API_LEVEL, API_VERSION, type ApiErrorBody, type HealthResponse } from '@listup/shared';
import type { AppContext } from './context.ts';
import { registerCompression } from './lib/compress.ts';
import { ApiError, StalledUpload, diskFull, isDiskFull } from './lib/errors.ts';
import { tokenHash, verifyToken } from './lib/auth.ts';
import type { AuthUser } from './lib/request.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerRepoRoutes } from './routes/repos.ts';
import { registerFileRoutes } from './routes/files.ts';
import { registerInviteRoutes } from './routes/invites.ts';
import { registerProposalRoutes } from './routes/proposals.ts';
import { registerUploadRoutes } from './routes/uploads.ts';
import { registerDownloadRoutes } from './routes/downloads.ts';
import { registerInboxRoutes } from './routes/inbox.ts';
import { InviteCodes } from './services/invites.ts';
import serverPackage from '../package.json' with { type: 'json' };

/**
 * 서버 버전. health 로 알려준다 — 사람이 "어느 버전 서버인지" 볼 수 있게.
 * 파일로 읽지 않고 import 한다 — PC 앱은 서버를 한 파일로 묶어 넣으므로 상대 경로가 달라진다.
 */
const SERVER_VERSION = serverPackage.version;

export interface BuildOptions {
  logger?: boolean | FastifyServerOptions['logger'];
}

/**
 * 요청 id — 로그의 reqId 이자 500 응답의 requestId(앱이 "오류 번호"로 보인다).
 * fastify 기본(`req-<36진 카운터>`)은 서버를 다시 켜면 처음부터 매겨져, 파일로 남는 server.log 에서 같은 번호가
 * 여러 번 나온다. 무작위 10자 16진수(40비트)면 재시작해도 사실상 겹치지 않고, 사람이 불러 주기에도 짧다.
 */
export function newRequestId(): string {
  return randomBytes(5).toString('hex');
}

/** 경로 어딘가에 `.` 으로 시작하는 이름(.env, .git/…)이 있으면 웹 앱 라우트로 보지 않는다. */
function hasDotSegment(url: string): boolean {
  const pathname = url.split('?')[0];
  return pathname.split('/').some((segment) => segment.startsWith('.'));
}

export async function buildApp(ctx: AppContext, options: BuildOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
    trustProxy: ctx.config.trustProxy,
    bodyLimit: 1024 * 1024, // JSON 본문은 작다. 파일은 multipart 로 따로 제한.
    // 요청 헤더(request-id 등)로 온 id 는 믿지 않는다 — 남이 로그 줄을 흉내 내거나 같은 번호를 겹치게 할 수 있다.
    // fastify 5 의 기본도 false 지만 기본값이 바뀌어도 그대로이도록 적어 둔다.
    requestIdHeader: false,
    genReqId: () => newRequestId(),
  });

  const corsOrigins = ctx.config.corsOrigin
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  await app.register(cors, {
    // 인증은 Bearer 헤더로만 하므로 쿠키용 credentials 는 열지 않는다.
    origin: ctx.config.corsOrigin.trim() === '*' ? true : corsOrigins,
    exposedHeaders: ['Content-Disposition'],
    // 사전 요청(OPTIONS) 결과를 10분 기억시킨다. 없으면 브라우저 기본(5초)이 지날 때마다 같은 URL 에도
    // OPTIONS 가 한 번 더 나간다 — 다른 오리진에서 Authorization 을 붙이는 PC 앱·클라이언트 모드 웹이 그렇다.
    // 600초는 Chromium 이 받아 주는 상한(2시간)·Firefox 상한(24시간) 안이고, CORS 설정을 바꿔도 10분이면 반영된다.
    maxAge: 600,
  });

  await app.register(multipart, {
    limits: {
      fileSize: ctx.config.maxUploadBytes,
      files: 1,
      fields: 10,
    },
  });

  // 응답 gzip 압축(API JSON·웹 번들). 아래 보호 헤더 훅과 같은 이유로 라우트들보다 먼저 건다.
  registerCompression(app);

  // 웹 응답(정적 파일·SPA 폴백)에 붙는 브라우저 보호 헤더.
  // 훅은 등록된 뒤에 만들어지는 라우트에만 붙으므로 정적 서빙보다 먼저 건다.
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/')) return;
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
  });

  // ---------------------------------------------------------------------
  // 웹 정적 빌드 서빙: 빌드 결과물이 있으면 API 와 같은 오리진에서 함께 서빙한다.
  // EXPO_PUBLIC_LISTUP_API_URL=/ 로 빌드한 웹 번들은 상대 경로로 API 를 부르므로
  // 도메인이 무엇이든 재빌드 없이 동작한다.
  // ---------------------------------------------------------------------
  const webRoot = ctx.config.webDir;
  const serveWeb = webRoot !== null && existsSync(path.join(webRoot, 'index.html'));
  if (serveWeb) {
    const staticRoot: string = webRoot;
    await app.register(fastifyStatic, {
      root: staticRoot,
      // .env 같은 숨김 파일은 없는 것처럼 다룬다.
      dotfiles: 'ignore',
      // send 가 붙이는 Cache-Control 이 setHeaders 값을 덮어쓰므로 끄고, 아래에서 경로별로 정한다.
      cacheControl: false,
      setHeaders(res, filePath) {
        const relative = path.relative(staticRoot, filePath).split(path.sep).join('/');
        let cache = 'public, max-age=0';
        if (relative.startsWith('_expo/') || relative.startsWith('assets/')) {
          // Expo 웹 번들(_expo)과 글꼴·그림(assets)은 파일명에 내용 해시가 들어가므로 영원히 캐시해도 된다.
          // assets 를 빼 두면 아이콘 글꼴마다 화면을 열 때 재검증 요청이 한 번씩 나간다.
          cache = 'public, max-age=31536000, immutable';
        } else if (relative === 'index.html') {
          // 번들 이름이 바뀌면 index.html 이 새로 내려가야 하므로 매번 재검증한다.
          cache = 'no-cache';
        }
        res.setHeader('Cache-Control', cache);
      },
    });
  }

  // ---------------------------------------------------------------------
  // 인증: 토큰이 있으면 사용자로 해석하고, 없으면 그냥 통과시킨다.
  // 실제 권한 검사는 각 라우트에서 requireUser 로 한다.
  // ---------------------------------------------------------------------
  app.decorateRequest('user', null);

  app.addHook('onRequest', async (req) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return;
    const token = header.slice(7).trim();
    const claims = verifyToken(token, ctx.config.authSecret);
    if (!claims) return;
    const row = ctx.db
      .prepare<[string], { id: string; email: string; display_name: string; token_epoch: number }>(
        `SELECT id, email, display_name, token_epoch FROM users WHERE id = ?`,
      )
      .get(claims.userId);
    if (!row) return;
    // 비밀번호를 바꾸면 세대가 올라간다 — 그 전에 나간 토큰은 서명이 맞아도 받지 않는다.
    if (row.token_epoch !== claims.epoch) return;
    // 로그아웃한 토큰 — 서명·세대가 맞아도 받지 않는다.
    const hash = tokenHash(token);
    if (ctx.db.prepare<[string], { ok: 1 }>(`SELECT 1 AS ok FROM revoked_tokens WHERE token_hash = ?`).get(hash)) return;
    const user: AuthUser = {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      token: { hash, exp: claims.exp },
    };
    req.user = user;
  });

  // ---------------------------------------------------------------------
  // 에러 응답 통일
  // ---------------------------------------------------------------------
  app.setErrorHandler((err: Error & { code?: string; statusCode?: number }, req, reply) => {
    let error = err;
    if (isDiskFull(err)) {
      req.log.error({ err }, 'disk full');
      error = diskFull();
    }
    if (error instanceof ApiError) {
      const payload: ApiErrorBody = {
        error: { code: error.code, message: error.message, details: error.details },
      };
      // 멈춰서 받다 만 본문이 남은 연결은 다시 쓸 수 없다 — 그 위로 온 다음 요청이 답을 못 받고 걸리지 않게 닫는다.
      if (error instanceof StalledUpload) reply.header('Connection', 'close');
      return reply.code(error.statusCode).send(payload);
    }

    // multipart 등 fastify 계열 에러 매핑
    const code = (error as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') {
      return reply.code(413).send({
        error: {
          code: 'payload_too_large',
          message: `파일이 너무 큽니다. 최대 ${Math.floor(ctx.config.maxUploadBytes / 1024 / 1024)}MB.`,
        },
      } satisfies ApiErrorBody);
    }
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({
        error: {
          // JSON 본문 한도 초과(413) 도 앱이 용량 문제로 구분할 수 있게 한다.
          code: error.statusCode === 413 ? 'payload_too_large' : 'bad_request',
          message: error.message,
        },
      } satisfies ApiErrorBody);
    }

    req.log.error({ err: error }, 'unhandled error');
    // requestId 는 로그의 reqId 와 같다 — 사용자가 알려주면 로그에서 바로 찾을 수 있다.
    const payload: ApiErrorBody & { requestId: string } = {
      error: { code: 'internal', message: '서버 오류가 발생했습니다.' },
      requestId: req.id,
    };
    return reply.code(500).send(payload);
  });

  app.setNotFoundHandler((req, reply) => {
    // SPA 라우팅: /api 밖의 GET 은 웹 앱(index.html)이 처리하게 넘긴다.
    // 숨김 파일 경로(/.env 등)는 정적 서빙이 무시한 것이므로 앱으로 넘기지 않고 404 다.
    if (
      serveWeb &&
      (req.method === 'GET' || req.method === 'HEAD') &&
      !req.url.startsWith('/api/') &&
      !hasDotSegment(req.url)
    ) {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({
      error: { code: 'not_found', message: '요청한 경로가 없습니다.' },
    } satisfies ApiErrorBody);
  });

  // 이 서버를 가리키는 값. 앱은 한 서버의 주소를 여럿(공유기 안 주소·터널 주소) 기억했다가 바꿔 붙는데,
  // 그 주소에 다른 서버가 있을 수 있으므로(같은 사설 IP 를 쓰는 남의 집) 토큰을 보내기 전에 이 값을 견준다.
  // 인증 비밀에서 한 방향(HMAC)으로 만들어 비밀이 아니고, 재시작·업데이트·주소 변경에도 같다. 한 번만 계산한다.
  const instanceId = createHmac('sha256', ctx.config.authSecret)
    .update('listup-instance-id')
    .digest('hex')
    .slice(0, 16);

  app.get('/api/health', async (): Promise<HealthResponse> => ({
    ok: true,
    time: Date.now(),
    // 앱이 업로드 사전 검사에 쓰는 값. 서버 설정(LISTUP_MAX_UPLOAD_MB)을 따른다.
    maxUploadBytes: ctx.config.maxUploadBytes,
    // 저장소 하나의 용량 한도(LISTUP_MAX_REPO_MB). 앱이 올리기 전에 넘칠지 미리 본다(API_LEVEL 6).
    maxRepoBytes: ctx.config.maxRepoBytes,
    // 설치형 클라이언트가 들어오기 전에 견주는 값.
    apiVersion: API_VERSION,
    apiLevel: API_LEVEL,
    version: SERVER_VERSION,
    // 앱이 서버를 더할 때 이름 칸에 미리 넣는다. 주인이 정하지 않았으면 null.
    serverName: ctx.config.serverName,
    instanceId,
    // 가입 화면이 초대 코드 칸을 미리 보여 주게(LISTUP_SIGNUP).
    signup: ctx.config.signup,
  }));

  await app.register(async (api) => {
    const inviteCodes = new InviteCodes(ctx.db, ctx.config);
    await registerAuthRoutes(api, ctx, inviteCodes);
    await registerRepoRoutes(api, ctx);
    await registerFileRoutes(api, ctx);
    await registerInviteRoutes(api, ctx, inviteCodes);
    await registerProposalRoutes(api, ctx);
    await registerUploadRoutes(api, ctx);
    await registerDownloadRoutes(api, ctx);
    await registerInboxRoutes(api, ctx);
  }, { prefix: '/api' });

  return app;
}
