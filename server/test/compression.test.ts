import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { acceptsGzip } from '../src/lib/compress.ts';
import { auth, createHarness, createRepo, signup, uploadFile, type Harness, type Session } from './helpers.ts';

const GZIP = { 'accept-encoding': 'gzip, deflate, br' };

describe('응답 압축 — API', () => {
  let h: Harness;
  let owner: Session;
  let repoId: string;
  // 내려받는 파일이 JSON 이어도(Content-Type 이 압축 대상) 본문은 그대로 나가야 한다.
  const JSON_FILE = JSON.stringify({ rows: Array.from({ length: 400 }, (_, i) => ({ id: i, name: `행 ${i}` })) });

  before(async () => {
    h = await createHarness();
    owner = await signup(h.app, '주인');
    repoId = await createRepo(h.app, owner, '압축');
    // 목록 응답이 1KB 를 넘도록 파일 여럿.
    for (let i = 0; i < 12; i += 1) {
      const res = await uploadFile(h.app, owner, repoId, `문서/하위/파일-${i}.txt`, `내용 ${i}`);
      assert.equal(res.statusCode, 201, res.body);
    }
    assert.ok(Buffer.byteLength(JSON_FILE) > 4096);
    assert.equal((await uploadFile(h.app, owner, repoId, '자료/큰.json', JSON_FILE)).statusCode, 201);
  });
  after(async () => {
    await h.close();
  });

  const listUrl = () => `/api/repos/${repoId}/files?recursive=1`;
  const rawUrl = () => `/api/repos/${repoId}/raw?path=${encodeURIComponent('자료/큰.json')}`;

  it('gzip 을 받는 요청에는 큰 JSON 을 압축해 주고, 풀면 그대로다', async () => {
    const plain = await h.app.inject({ method: 'GET', url: listUrl(), headers: auth(owner) });
    assert.equal(plain.statusCode, 200);
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.ok(plain.rawPayload.length > 1024, '시험 전제: 목록이 1KB 를 넘는다');
    // 압축하지 않고 보낼 때도 캐시에게 "받는 쪽에 따라 다르다"고 알린다.
    assert.match(String(plain.headers.vary), /accept-encoding/i);

    const zipped = await h.app.inject({ method: 'GET', url: listUrl(), headers: { ...auth(owner), ...GZIP } });
    assert.equal(zipped.statusCode, 200);
    assert.equal(zipped.headers['content-encoding'], 'gzip');
    assert.match(String(zipped.headers['content-type']), /application\/json/);
    assert.match(String(zipped.headers.vary), /accept-encoding/i);
    assert.equal(Number(zipped.headers['content-length']), zipped.rawPayload.length);
    assert.ok(zipped.rawPayload.length < plain.rawPayload.length);
    assert.equal(gunzipSync(zipped.rawPayload).toString('utf8'), plain.body);
  });

  it('작은 응답은 압축하지 않는다', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/health', headers: GZIP });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(res.json().ok, true);
  });

  it('gzip 을 거절한 요청(q=0)에는 그대로 준다', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: listUrl(),
      headers: { ...auth(owner), 'accept-encoding': 'gzip;q=0, identity' },
    });
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(res.statusCode, 200);
    assert.equal(typeof res.json(), 'object');
  });

  it('HEAD 와 오류 응답은 건드리지 않는다', async () => {
    const head = await h.app.inject({ method: 'HEAD', url: listUrl(), headers: { ...auth(owner), ...GZIP } });
    assert.equal(head.headers['content-encoding'], undefined);
    const denied = await h.app.inject({ method: 'GET', url: listUrl(), headers: GZIP });
    assert.equal(denied.statusCode, 401);
    assert.equal(denied.headers['content-encoding'], undefined);
  });

  it('파일 내려받기는 JSON 파일이어도 압축하지 않는다 — 길이·ETag·이어받기 그대로', async () => {
    const full = await h.app.inject({ method: 'GET', url: rawUrl(), headers: { ...auth(owner), ...GZIP } });
    assert.equal(full.statusCode, 200);
    assert.match(String(full.headers['content-type']), /application\/json/, '시험 전제: 압축 대상 형식');
    assert.equal(full.headers['content-encoding'], undefined);
    assert.equal(full.headers['content-length'], String(Buffer.byteLength(JSON_FILE)));
    assert.equal(full.headers['accept-ranges'], 'bytes');
    assert.match(String(full.headers.etag), /^"[0-9a-f]{64}"$/);
    assert.equal(full.body, JSON_FILE);

    const part = await h.app.inject({
      method: 'GET',
      url: rawUrl(),
      headers: { ...auth(owner), ...GZIP, range: 'bytes=10-29' },
    });
    assert.equal(part.statusCode, 206);
    assert.equal(part.headers['content-encoding'], undefined);
    assert.equal(part.headers['content-length'], '20');
    assert.equal(part.body, Buffer.from(JSON_FILE).subarray(10, 30).toString());

    const same = await h.app.inject({
      method: 'GET',
      url: rawUrl(),
      headers: { ...auth(owner), ...GZIP, 'if-none-match': String(full.headers.etag) },
    });
    assert.equal(same.statusCode, 304);
    assert.equal(same.headers['content-encoding'], undefined);
  });

  it('다운로드 링크(파일·zip)도 압축하지 않는다', async () => {
    const link = async (payload: Record<string, unknown>) => {
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/repos/${repoId}/download-link`,
        headers: auth(owner),
        payload,
      });
      assert.equal(res.statusCode, 200, res.body);
      return (res.json() as { url: string }).url;
    };
    const file = await h.app.inject({ method: 'GET', url: await link({ path: '자료/큰.json' }), headers: GZIP });
    assert.equal(file.statusCode, 200);
    assert.equal(file.headers['content-encoding'], undefined);
    assert.equal(file.headers['content-length'], String(Buffer.byteLength(JSON_FILE)));
    assert.equal(file.body, JSON_FILE);

    const zip = await h.app.inject({
      method: 'GET',
      url: await link({ path: '자료', archive: true }),
      headers: GZIP,
    });
    assert.equal(zip.statusCode, 200);
    assert.equal(zip.headers['content-type'], 'application/zip');
    assert.equal(zip.headers['content-encoding'], undefined);
    assert.equal(Number(zip.headers['content-length']), zip.rawPayload.length);
  });

  it('올리기는 압축을 받는 요청에서도 그대로 된다', async () => {
    const res = await uploadFile(h.app, owner, repoId, '올림/새.txt', 'x'.repeat(4000));
    assert.equal(res.statusCode, 201);
    const got = await h.app.inject({
      method: 'GET',
      url: `/api/repos/${repoId}/raw?path=${encodeURIComponent('올림/새.txt')}`,
      headers: { ...auth(owner), ...GZIP },
    });
    assert.equal(got.headers['content-encoding'], undefined);
    assert.equal(got.body, 'x'.repeat(4000));
  });
});

describe('응답 압축 — 웹 정적 파일', () => {
  const BUNDLE = `console.log(${JSON.stringify('가나다 '.repeat(2000))});`;
  const INDEX_HTML = '<!doctype html><title>ListUp</title><div id="root"></div>';
  const FONT = Buffer.alloc(8000, 7);
  let h: Harness;
  let webDir: string;

  before(async () => {
    webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'listup-web-'));
    fs.writeFileSync(path.join(webDir, 'index.html'), INDEX_HTML);
    fs.mkdirSync(path.join(webDir, '_expo', 'static', 'js', 'web'), { recursive: true });
    fs.writeFileSync(path.join(webDir, '_expo', 'static', 'js', 'web', 'entry-abc123.js'), BUNDLE);
    fs.mkdirSync(path.join(webDir, 'assets', 'fonts'), { recursive: true });
    fs.writeFileSync(path.join(webDir, 'assets', 'fonts', 'Ionicons.b4eb097d.ttf'), FONT);
    fs.writeFileSync(path.join(webDir, 'assets', 'logo.0a1b2c3d.png'), Buffer.alloc(4000, 1));
    h = await createHarness({ webDir });
  });
  after(async () => {
    await h.close();
    fs.rmSync(webDir, { recursive: true, force: true });
  });

  const bundleUrl = '/_expo/static/js/web/entry-abc123.js';

  it('번들은 gzip 으로 주고, 풀면 파일 그대로다', async () => {
    const res = await h.app.inject({ method: 'GET', url: bundleUrl, headers: GZIP });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.match(String(res.headers.vary), /accept-encoding/i);
    // 원본 길이가 남아 있으면 브라우저가 응답을 잘린 것으로 본다.
    assert.notEqual(res.headers['content-length'], String(Buffer.byteLength(BUNDLE)));
    assert.equal(res.headers['accept-ranges'], undefined);
    assert.ok(res.rawPayload.length < Buffer.byteLength(BUNDLE));
    assert.equal(gunzipSync(res.rawPayload).toString('utf8'), BUNDLE);
    // 캐시·보호 헤더는 그대로.
    assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  });

  it('Accept-Encoding 이 없으면 그대로 준다', async () => {
    const res = await h.app.inject({ method: 'GET', url: bundleUrl });
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(res.headers['content-length'], String(Buffer.byteLength(BUNDLE)));
    assert.equal(res.body, BUNDLE);
  });

  it('재검증(304)·Range(206)·HEAD 는 건드리지 않는다', async () => {
    const first = await h.app.inject({ method: 'GET', url: bundleUrl, headers: GZIP });
    const etag = String(first.headers.etag);
    assert.match(etag, /^W\//, '약한 태그라 압축본과 원본이 같은 태그를 써도 된다');
    const same = await h.app.inject({ method: 'GET', url: bundleUrl, headers: { ...GZIP, 'if-none-match': etag } });
    assert.equal(same.statusCode, 304);
    assert.equal(same.headers['content-encoding'], undefined);
    assert.equal(same.body, '');

    const part = await h.app.inject({ method: 'GET', url: bundleUrl, headers: { ...GZIP, range: 'bytes=0-9' } });
    assert.equal(part.statusCode, 206);
    assert.equal(part.headers['content-encoding'], undefined);
    assert.equal(part.rawPayload.length, 10);

    const head = await h.app.inject({ method: 'HEAD', url: bundleUrl, headers: GZIP });
    assert.equal(head.statusCode, 200);
    assert.equal(head.headers['content-encoding'], undefined);
  });

  it('작은 index.html(SPA 폴백 포함)은 압축하지 않는다', async () => {
    for (const url of ['/', '/repo/abc']) {
      const res = await h.app.inject({ method: 'GET', url, headers: GZIP });
      assert.equal(res.statusCode, 200, url);
      assert.equal(res.headers['content-encoding'], undefined, url);
      assert.equal(res.body, INDEX_HTML, url);
    }
  });

  it('assets 의 글꼴은 압축하고 영구 캐시한다. 그림은 압축하지 않는다', async () => {
    const font = await h.app.inject({ method: 'GET', url: '/assets/fonts/Ionicons.b4eb097d.ttf', headers: GZIP });
    assert.equal(font.statusCode, 200);
    assert.equal(font.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(font.headers['content-encoding'], 'gzip');
    assert.deepEqual(gunzipSync(font.rawPayload), FONT);

    const png = await h.app.inject({ method: 'GET', url: '/assets/logo.0a1b2c3d.png', headers: GZIP });
    assert.equal(png.statusCode, 200);
    assert.equal(png.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(png.headers['content-encoding'], undefined);
    assert.equal(png.rawPayload.length, 4000);
  });
});

describe('CORS 사전 요청', () => {
  let h: Harness;
  before(async () => {
    h = await createHarness();
  });
  after(async () => {
    await h.close();
  });

  it('사전 요청 결과를 10분 기억하게 한다', async () => {
    const res = await h.app.inject({
      method: 'OPTIONS',
      url: '/api/repos',
      headers: {
        origin: 'http://localhost:8081',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization',
      },
    });
    assert.equal(res.statusCode, 204);
    assert.equal(res.headers['access-control-max-age'], '600');
  });
});

describe('acceptsGzip', () => {
  it('gzip·* 는 받고, q=0·없음은 받지 않는다', () => {
    assert.equal(acceptsGzip('gzip, deflate, br'), true);
    assert.equal(acceptsGzip('br;q=1.0, GZIP;q=0.8'), true);
    assert.equal(acceptsGzip('*'), true);
    assert.equal(acceptsGzip('gzip;q=0'), false);
    // 이름으로 거절한 gzip 은 `*` 가 있어도 보내지 않는다(순서와 무관).
    assert.equal(acceptsGzip('gzip;q=0, *'), false);
    assert.equal(acceptsGzip('*, gzip;q=0'), false);
    assert.equal(acceptsGzip('*;q=0, gzip'), true);
    assert.equal(acceptsGzip('br, deflate'), false);
    assert.equal(acceptsGzip('identity'), false);
    assert.equal(acceptsGzip(undefined), false);
  });
});
