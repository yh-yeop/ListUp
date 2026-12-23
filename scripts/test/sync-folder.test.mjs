import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auth, createHarness, createRepo, signup, uploadFile } from '../../server/test/helpers.ts';

/** 실제 서버(임시 DB)를 포트로 띄우고 `node scripts/sync-folder.mjs` 를 그대로 돌린다. */

const SCRIPT = fileURLToPath(new URL('../sync-folder.mjs', import.meta.url));

let h;
let baseUrl;
let owner;
let repoId;
let dir;
/** 서버로 들어온 요청을 먼저 본다. true 를 돌려주면 서버에 넘기지 않는다. */
let intercept = null;

before(async () => {
  h = await createHarness({ maxUploadBytes: 40 * 1024 * 1024 });
  const [handler] = h.app.server.listeners('request');
  h.app.server.removeAllListeners('request');
  h.app.server.on('request', async (req, res) => {
    if (intercept && (await intercept(req, res))) return;
    handler(req, res);
  });
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  baseUrl = `http://127.0.0.1:${h.app.server.address().port}`;
  owner = await signup(h.app, '주인');
});
after(() => h.close());

beforeEach(async () => {
  repoId = await createRepo(h.app, owner, `동기화 ${Math.random()}`);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'listup-sync-'));
});
afterEach(() => {
  intercept = null;
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(rel, content) {
  const file = path.join(dir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function sync(...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, dir, '--server', baseUrl, '--repo', repoId, ...args], {
      env: { ...process.env, LISTUP_TOKEN: owner.token },
    });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (out += chunk));
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, out }));
  });
}

/** 저장소의 지금 파일 — 경로 → 내용. */
async function remote() {
  const res = await h.app.inject({ url: `/api/repos/${repoId}/files?recursive=1`, headers: auth(owner) });
  const files = {};
  for (const { path: p } of res.json().tree.files) {
    const raw = await h.app.inject({ url: `/api/repos/${repoId}/raw?path=${encodeURIComponent(p)}`, headers: auth(owner) });
    files[p] = raw.body;
  }
  return files;
}

const isCommit = (req) => req.method === 'POST' && req.url.endsWith('/files/commit');

describe('npm run sync', () => {
  test('폴더째 올리고, 다시 돌리면 올릴 것이 없다', async () => {
    write('앨범/노래.mp3', '하나');
    write('빈 파일.txt', '');
    const big = Buffer.alloc(9 * 1024 * 1024, 'ab');
    write('큰 것.bin', big);
    const first = await sync();
    assert.equal(first.code, 0, first.out);
    const files = await remote();
    assert.equal(files['앨범/노래.mp3'], '하나');
    assert.equal(files['빈 파일.txt'], '');
    assert.equal(files['큰 것.bin'], big.toString());
    const again = await sync();
    assert.equal(again.code, 0);
    assert.match(again.out, /올릴 것이 없습니다/);
  });

  test(
    '이름 앞뒤 공백은 서버와 같게 견주고, 못 쓰는 이름·겹치는 이름은 알리고 뺀다',
    { skip: process.platform === 'win32' ? '윈도우에는 이런 이름을 만들 수 없다' : false },
    async () => {
      write(' 앞 공백.txt', '가');
      write('겹침.txt', '원래 이름');
      write('겹침.txt ', '공백 붙은 이름');
      write('둘/ x.txt', '1');
      write('둘/x.txt ', '2');
      write('보이지\u200b않는.txt', '나');
      const first = await sync();
      assert.equal(first.code, 0, first.out);
      assert.match(first.out, /건너뜀 4개/);
      assert.match(first.out, /서버가 받지 않는 이름/);
      assert.deepEqual(await remote(), { '앞 공백.txt': '가', '겹침.txt': '원래 이름' });
      assert.match((await sync()).out, /올릴 것이 없습니다/, '같은 파일을 매번 다시 올리지 않는다');
    },
  );

  test('올리는 사이 남이 바꾼 파일은 덮지 않고, 나머지는 올리고, 종료 코드 1', async () => {
    write('a.txt', '내 a');
    write('b.txt', '내 b');
    write('새것.txt', '내 새것');
    await uploadFile(h.app, owner, repoId, 'a.txt', '옛 a');
    let first = true;
    intercept = async (req) => {
      if (isCommit(req) && first) {
        first = false;
        await uploadFile(h.app, owner, repoId, 'a.txt', '남의 새 a');
        await uploadFile(h.app, owner, repoId, '새것.txt', '남의 새것');
      }
      return false;
    };
    const { code, out } = await sync();
    assert.equal(code, 1, out);
    assert.match(out, /덮지 않은 파일 2개/);
    assert.deepEqual(await remote(), { 'a.txt': '남의 새 a', 'b.txt': '내 b', '새것.txt': '남의 새것' });
  });

  test('커밋을 거절당한 파일 하나가 같은 묶음의 나머지를 막지 않는다', async () => {
    // 저장소에는 `x` 라는 파일이, 폴더에는 `x/안.txt` 가 있다 — 서버가 이름이 겹친다고 거절한다.
    await uploadFile(h.app, owner, repoId, 'x', '파일');
    write('x/안.txt', '겹침');
    for (const name of ['1', '2', '3', '4']) write(`${name}.txt`, name);
    const { code, out } = await sync();
    assert.equal(code, 1, out);
    assert.match(out, /실패 {2}x\/안\.txt/);
    assert.deepEqual(await remote(), { x: '파일', '1.txt': '1', '2.txt': '2', '3.txt': '3', '4.txt': '4' });
  });

  test('프록시가 502·503 을 주면 끊긴 연결처럼 이어 올린다', async () => {
    write('a.txt', '내용');
    const hits = { PUT: 0, commit: 0 };
    intercept = async (req, res) => {
      const kind = req.method === 'PUT' ? 'PUT' : isCommit(req) ? 'commit' : null;
      if (!kind || hits[kind]++ > 0) return false;
      req.resume();
      res.writeHead(kind === 'PUT' ? 502 : 503, { 'content-type': 'text/html' }).end('<h1>Bad Gateway</h1>');
      return true;
    };
    const { code, out } = await sync();
    assert.equal(code, 0, out);
    assert.deepEqual(await remote(), { 'a.txt': '내용' });
  });

  test('답을 못 받은 커밋이 실은 들어갔으면 남이 바꾼 것으로 보지 않는다', async () => {
    write('a.txt', '내용');
    let first = true;
    intercept = async (req, res) => {
      if (!isCommit(req) || !first) return false;
      first = false;
      // 서버는 반영했는데 답이 오는 길이 끊겼다.
      let body = '';
      for await (const chunk of req) body += chunk;
      const done = await h.app.inject({
        method: 'POST', url: req.url, headers: { ...auth(owner), 'content-type': 'application/json' }, payload: body,
      });
      assert.ok(done.statusCode < 300, done.body);
      res.writeHead(504).end();
      return true;
    };
    const { code, out } = await sync();
    assert.equal(code, 0, out);
    assert.match(out, /올림 1개/);
  });

  test('올리는 사이 짧아지거나 바뀐 파일은 섞인 내용으로 반영하지 않는다', async () => {
    const shrinking = write('줄어듦.bin', Buffer.alloc(10 * 1024 * 1024, 1));
    const changing = write('바뀜.txt', '처음');
    write('그대로.txt', '그대로');
    intercept = async (req) => {
      if (req.method === 'POST' && /\/uploads$/.test(req.url)) {
        fs.truncateSync(shrinking, 9 * 1024 * 1024);
        fs.writeFileSync(changing, '나중');
      }
      return false;
    };
    const { code, out } = await sync();
    assert.equal(code, 1, out);
    assert.match(out, /실패 2개/);
    assert.deepEqual(await remote(), { '그대로.txt': '그대로' });
  });

  test('--dry-run 은 없는 저장소를 만들지 않는다', async () => {
    write('a.txt', 'a');
    const name = `아직 없음 ${Math.random()}`;
    const child = spawn(process.execPath, [SCRIPT, dir, '--server', baseUrl, '--repo-name', name, '--dry-run'], {
      env: { ...process.env, LISTUP_TOKEN: owner.token },
    });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    const code = await new Promise((resolve) => child.on('exit', resolve));
    assert.equal(code, 0, out);
    assert.match(out, /새로 만듭니다/);
    const { repos } = (await h.app.inject({ url: '/api/repos', headers: auth(owner) })).json();
    assert.equal(repos.some((repo) => repo.name === name), false);
  });

  test('서버가 앞 조각을 아직 쥐고 있으면 쉬었다 다시 보낸다', async () => {
    write('a.txt', 'hello');
    let puts = 0;
    intercept = async (req, res) => {
      if (req.method !== 'PUT') return false;
      puts += 1;
      if (puts > 2) return false;
      req.resume();
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'conflict', message: '받는 중', details: { received: 0 } } }));
      return true;
    };
    const started = Date.now();
    const { code, out } = await sync();
    assert.equal(code, 0, out);
    assert.equal(puts, 3);
    assert.ok(Date.now() - started >= 1900, '바로 다시 보내지 않는다');
    assert.deepEqual(await remote(), { 'a.txt': 'hello' });
  });
});
