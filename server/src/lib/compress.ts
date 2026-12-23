import { pipeline, type Readable } from 'node:stream';
import { promisify } from 'node:util';
import { createGzip, gzip } from 'node:zlib';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/**
 * 응답 gzip 압축 — API 의 JSON 과 웹 번들 정적 파일.
 *
 * 왜 서버가 직접 하나: Cloudflare 터널은 대신 압축해 주지만 Tailscale Funnel·공유기 안 직접 접속·PC 앱이 여는
 * 서버는 본문을 그대로 보낸다. 웹 번들(약 2MB)과 파일이 수천 개인 저장소의 `?recursive=1` 목록(1MB 남짓)이
 * 그대로 나가던 것을 1/4~1/6 로 줄인다.
 *
 * 왜 node:zlib 만 쓰나: PC 앱이 서버를 한 파일로 묶으므로 의존성을 더하지 않는다.
 * 왜 gzip 만 하나: brotli 는 기본 품질이 느려 매 요청 압축에는 맞지 않고, gzip 은 모든 클라이언트가 푼다.
 */

/** 이보다 작은 본문은 그대로 보낸다 — 헤더가 늘고 CPU 만 쓴다. */
export const COMPRESS_MIN_BYTES = 1024;

const gzipAsync = promisify(gzip);

/** 압축하면 줄어드는 글자 형식만. 이미지·영상·zip 은 이미 압축돼 있어 CPU 만 쓴다. */
const COMPRESSIBLE = new Set([
  'application/json',
  'application/javascript',
  'application/manifest+json',
  'application/xml',
  'image/svg+xml',
  'text/css',
  'text/html',
  'text/javascript',
  'text/plain',
  'text/xml',
  // 웹 번들의 아이콘 글꼴(ttf)은 압축되지 않은 형식이다. woff·woff2 는 이미 압축돼 있어 넣지 않는다.
  'font/ttf',
  'font/otf',
  'application/x-font-ttf',
]);

/** Accept-Encoding 이 gzip 을 받는지. `gzip;q=0` 은 "보내지 마라"다. */
export function acceptsGzip(header: string | string[] | undefined): boolean {
  const value = Array.isArray(header) ? header.join(',') : header;
  if (!value) return false;
  // gzip 을 이름으로 적은 항목이 `*` 보다 우선한다 — `gzip;q=0, *` 은 "gzip 은 빼고 나머지"다.
  let gzip: boolean | undefined;
  let star: boolean | undefined;
  for (const part of value.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    const key = name.trim();
    if (key !== 'gzip' && key !== '*') continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const ok = q === undefined || Number(q.slice(2)) > 0;
    if (key === 'gzip') gzip = ok;
    else star = ok;
  }
  return gzip ?? star ?? false;
}

function headerText(reply: FastifyReply, name: string): string {
  const value = reply.getHeader(name);
  if (value === undefined || value === null) return '';
  return Array.isArray(value) ? value.join(', ') : String(value);
}

/** 캐시가 압축본을 gzip 을 못 푸는 상대에게 주지 않도록. 이미 있는 Vary(cors 의 Origin)는 지킨다. */
export function addVary(reply: FastifyReply): void {
  const current = headerText(reply, 'vary');
  if (current === '*' || /(^|,)\s*accept-encoding\s*(,|$)/i.test(current)) return;
  reply.header('Vary', current ? `${current}, Accept-Encoding` : 'Accept-Encoding');
}

function isStream(payload: unknown): payload is Readable {
  return typeof payload === 'object' && payload !== null && typeof (payload as Readable).pipe === 'function';
}

/**
 * 압축 onSend 훅을 건다. 훅은 등록된 뒤에 만들어지는 라우트에만 붙으므로 정적 서빙·API 라우트보다 먼저 부른다.
 *
 * 건드리지 않는 것:
 * - 200 이 아닌 응답(204·206·304·오류)과 HEAD — 본문이 없거나, Content-Range·Content-Length 계약이 있다.
 * - Range 요청 — 이어받기는 원본 바이트 위치로 말한다.
 * - 이미 Content-Encoding 이 있는 응답.
 * - `/api/` 의 스트림과, Content-Disposition·Accept-Ranges 가 붙은 응답 — 파일 내려받기(raw·링크·zip)다.
 *   내려받는 파일이 .json·.js 여도 Content-Type 만으로는 구분되지 않아 응답 쪽 표식으로 한 번 더 막는다.
 *   내려받기는 Content-Length(진행률)·ETag(= blob 해시)·Range 를 클라이언트가 그대로 믿는다.
 * 요청 본문(올리기)은 onSend 와 무관하다.
 */
export function registerCompression(app: FastifyInstance): void {
  app.addHook('onSend', async (req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    if (payload === null || payload === undefined) return payload;
    if (req.method === 'HEAD' || reply.statusCode !== 200) return payload;
    if (reply.hasHeader('content-encoding')) return payload;

    const type = headerText(reply, 'content-type').split(';')[0].trim().toLowerCase();
    if (!COMPRESSIBLE.has(type)) return payload;

    const isApi = req.url.startsWith('/api/');
    if (isApi) {
      // API 에서는 직렬화된 JSON(문자열·Buffer)만. 스트림은 전부 파일 본문이다.
      if (isStream(payload)) return payload;
      if (reply.hasHeader('content-disposition') || reply.hasHeader('accept-ranges')) return payload;
    }

    // 여기부터는 "받는 쪽에 따라 본문이 달라지는" 응답이다 — 압축하지 않고 보낼 때도 알린다.
    addVary(reply);
    if (req.headers.range !== undefined) return payload;
    if (!acceptsGzip(req.headers['accept-encoding'])) return payload;

    if (typeof payload === 'string' || Buffer.isBuffer(payload)) {
      // 글자 수가 아니라 바이트 수로 본다(한글 이름은 글자당 3바이트).
      if (Buffer.byteLength(payload) < COMPRESS_MIN_BYTES) return payload;
      // 동기 gzip 은 큰 목록에서 이벤트 루프를 멈춘다 — 스레드 풀에서 돈다.
      const compressed = await gzipAsync(payload);
      reply.header('Content-Encoding', 'gzip');
      reply.header('Content-Length', compressed.length);
      return compressed;
    }

    if (isStream(payload)) {
      // 정적 파일(@fastify/static). 크기는 미리 실린 Content-Length 로 안다 — 모르면 압축하는 쪽으로.
      const length = Number(headerText(reply, 'content-length'));
      if (Number.isFinite(length) && headerText(reply, 'content-length') !== '' && length < COMPRESS_MIN_BYTES) {
        return payload;
      }
      reply.header('Content-Encoding', 'gzip');
      // 압축 뒤 길이는 다 보내 봐야 안다 — 원본 길이를 그대로 두면 응답이 잘린다.
      reply.removeHeader('content-length');
      // 압축본에서는 원본 바이트 위치가 뜻이 없다. (Range 를 단 요청은 위에서 원본 그대로 나간다)
      reply.removeHeader('accept-ranges');
      // @fastify/static 의 ETag 는 약한 태그(W/)라 표현(압축 여부)이 달라도 같은 태그로 재검증해도 된다.
      const out = createGzip();
      // pipe 가 아니라 pipeline — 파일 읽기가 실패하면 압축 스트림도 닫혀 응답이 걸려 있지 않는다.
      pipeline(payload, out, (err) => {
        if (err) req.log.warn({ err }, 'compress stream failed');
      });
      return out;
    }

    return payload;
  });
}
