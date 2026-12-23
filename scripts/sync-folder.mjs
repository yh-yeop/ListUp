/**
 * 로컬 폴더를 ListUp 저장소에 맞춘다. 폴더 구조를 그대로 살려 올린다.
 *
 *   node scripts/sync-folder.mjs <폴더> --repo <저장소ID> [옵션]
 *
 * 옵션
 *   --server <URL>    서버 주소 (기본 http://localhost:4000)
 *   --repo <id>       올릴 저장소. --repo-name 으로 이름을 줘도 된다(없으면 만든다)
 *   --repo-name <이름>
 *   --ext mp3,lrc     이 확장자만 (기본: 전부)
 *   --dry-run         무엇을 할지만 보여주고 아무것도 바꾸지 않는다
 *
 * 로그인은 환경변수로 준다.
 *   LISTUP_EMAIL / LISTUP_PASSWORD   또는   LISTUP_TOKEN
 *
 * **다시 돌려도 된다.** 서버에 있는 파일과 해시를 견주어 새 파일과 바뀐 파일만 올린다.
 * 서버에만 있는 파일은 건드리지 않는다 (지우려면 앱에서 직접).
 *
 * 파일은 조각으로 나눠 올리고(한 요청이 프록시 한도를 넘지 않게, 끊기면 이어서) 200개마다 커밋
 * 하나로 반영한다 — 파일마다 스냅샷을 만들지 않는다.
 *
 * 처음에 본 서버 목록과 견주어 반영하므로, 올리는 사이 다른 사람이 바꾼 파일은 덮지 않고 알린다.
 * 실패했거나 그렇게 남겨 둔 파일이 있으면 끝날 때 종료 코드가 1 이다.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { tsImport } from 'tsx/esm/api';

// 경로 규칙은 서버와 같은 것을 쓴다 — 따로 흉내 내면 서버가 고쳐 적은 이름을 매번 새 파일로 보고 다시 올린다.
const { normalizePath } = await tsImport('../shared/index.ts', import.meta.url);

// ---------------------------------------------------------------------------
// 인자
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
function flag(name, fallback = undefined) {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
}
const has = (name) => argv.includes(`--${name}`);

/** 플래그와 그 값을 뺀 나머지 중 첫 번째가 폴더다. */
const VALUE_FLAGS = new Set(['--server', '--repo', '--repo-name', '--ext']);
const positional = [];
for (let i = 0; i < argv.length; i += 1) {
  if (VALUE_FLAGS.has(argv[i])) {
    i += 1; // 이 플래그의 값은 건너뛴다
    continue;
  }
  if (argv[i].startsWith('--')) continue;
  positional.push(argv[i]);
}
const root = positional[0] ? path.resolve(positional[0]) : null;
const server = (flag('server') ?? 'http://localhost:4000').replace(/\/+$/, '');
const repoId = flag('repo');
const repoName = flag('repo-name');
const extFilter = flag('ext')
  ? new Set(
      flag('ext')
        .split(',')
        .map((e) => e.trim().toLowerCase().replace(/^\./, ''))
        .filter(Boolean),
    )
  : null;
const dryRun = has('dry-run');

if (!root || !fs.existsSync(root)) {
  console.error('폴더를 지정해 주세요. 예: node scripts/sync-folder.mjs "C:\\\\Users\\\\나\\\\Music" --repo repo_xxx');
  process.exit(1);
}
if (!repoId && !repoName) {
  console.error('--repo <저장소ID> 또는 --repo-name <이름> 중 하나가 필요합니다.');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
let token = process.env.LISTUP_TOKEN ?? null;

/** 서버가 거절한 요청. details 에 `stale`(그 사이 바뀐 경로) 같은 덧붙은 정보가 온다. */
class ApiError extends Error {
  constructor(message, status, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/** 앞단 프록시·터널이 서버에 닿지 못했을 때의 응답 — 끊긴 연결과 같이 잠시 뒤 다시 하면 된다. */
const GATEWAY_ERRORS = new Set([502, 503, 504]);
/** 서버의 답을 받지 못했다. 요청이 처리됐는지는 모른다. (fetch 는 연결 실패를 TypeError 로 던진다) */
const isDropped = (err) => err instanceof TypeError || GATEWAY_ERRORS.has(err.status);
/** 계속해도 소용없는 오류 — 로그인·권한, 용량 한도. */
const isFatal = (err) => err.status === 401 || err.status === 403 || /한도|too large|payload/i.test(err.message);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(pathname, options = {}) {
  const res = await fetch(`${server}${pathname}`, {
    ...options,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.body && !(options.body instanceof FormData)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...options.headers,
    },
    body: options.body instanceof FormData ? options.body : options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // JSON 이 아닌 응답 (프록시 오류 등)
  }
  if (!res.ok) {
    const message = json?.error?.message ?? `${res.status} ${text.slice(0, 120)}`;
    throw new ApiError(message, res.status, json?.error?.details);
  }
  return json;
}

async function login() {
  if (token) return;
  const email = process.env.LISTUP_EMAIL;
  const password = process.env.LISTUP_PASSWORD;
  if (!email || !password) {
    console.error('LISTUP_EMAIL 과 LISTUP_PASSWORD 환경변수를 지정하거나 LISTUP_TOKEN 을 주세요.');
    process.exit(1);
  }
  const result = await api('/api/auth/login', { method: 'POST', body: { email, password } });
  token = result.token;
}

/** 저장소의 모든 파일을 경로 → 해시 로 모은다. 폴더를 재귀로 훑는다. */
async function serverManifest(id) {
  const manifest = new Map();
  const walk = async (dir) => {
    const query = dir ? `?path=${encodeURIComponent(dir)}` : '';
    const { tree } = await api(`/api/repos/${id}/files${query}`);
    for (const file of tree.files) manifest.set(file.path, file.blobHash);
    for (const sub of tree.dirs) await walk(sub.path);
  };
  await walk('');
  return manifest;
}

// ---------------------------------------------------------------------------
// 로컬
// ---------------------------------------------------------------------------
/** 올리지 못한 것과 그 이유. 하나라도 있으면 종료 코드가 1 이다. */
const failures = [];
function fail(rel, reason) {
  failures.push(rel);
  console.log(`\n  실패  ${rel} — ${reason}`);
}

function localFiles(dir, base = dir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    // 맨 위 폴더를 못 읽으면 할 일이 없지만, 하위 폴더 하나 때문에 나머지까지 멈추지는 않는다.
    if (dir === base) throw err;
    fail(`${path.relative(base, dir)}${path.sep}`, `폴더를 읽지 못했습니다 (${err.code})`);
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...localFiles(full, base));
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).slice(1).toLowerCase();
    if (extFilter && !extFilter.has(ext)) continue;
    // 저장소 경로는 항상 `/` 를 쓴다. 맞춰 적기(NFC·이름 앞뒤 공백)는 repoPaths 가 한다.
    out.push({ full, raw: path.relative(base, full).split(path.sep).join('/') });
  }
  return out;
}

/**
 * 기기의 경로를 서버가 적을 경로로 바꾼다. 서버가 받지 않는 이름과, 바꾸고 나면 같아지는 이름은 뺀다 —
 * 한 자리에 두 파일을 올리면 하나가 조용히 사라진다(원래 그 이름인 파일이 있으면 그것만 올린다).
 */
function repoPaths(files) {
  const byPath = new Map();
  const skipped = [];
  for (const file of files) {
    // 윈도우 밖에서는 `\\` 도 이름에 쓸 수 있는데 서버는 폴더 구분자로 읽는다.
    const rel = file.raw.includes('\\') ? null : normalizePath(file.raw);
    if (!rel) skipped.push({ raw: file.raw, reason: '서버가 받지 않는 이름' });
    else byPath.set(rel, [...(byPath.get(rel) ?? []), file]);
  }
  const usable = [];
  for (const [rel, group] of byPath) {
    const keep = group.length === 1 ? group[0] : group.find((file) => file.raw === rel);
    if (keep) usable.push({ ...keep, rel });
    for (const file of group) {
      if (file !== keep) skipped.push({ raw: file.raw, reason: `다른 파일과 같은 이름이 됨 (${rel})` });
    }
  }
  return { usable, skipped };
}

/** 파일을 통째로 메모리에 올리지 않고 해시한다. */
function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)}MB`;

// ---------------------------------------------------------------------------
// 실행
// ---------------------------------------------------------------------------
await login();

let targetRepo = repoId;
if (!targetRepo) {
  const { repos } = await api('/api/repos');
  const found = repos.find((r) => r.name === repoName);
  if (found) {
    targetRepo = found.id;
    console.log(`저장소 "${repoName}" 를 찾았습니다 (${targetRepo}).`);
  } else if (dryRun) {
    console.log(`저장소 "${repoName}" 가 없습니다. 실제로 돌리면 새로 만듭니다.`);
  } else {
    const created = await api('/api/repos', { method: 'POST', body: { name: repoName } });
    targetRepo = created.repo.id;
    console.log(`저장소 "${repoName}" 를 만들었습니다 (${targetRepo}).`);
  }
}

console.log(`\n로컬 폴더를 훑는 중… ${root}`);
const { usable: files, skipped } = repoPaths(localFiles(root));
console.log(`  대상 ${files.length}개`);
if (skipped.length > 0) {
  console.log(`  건너뜀 ${skipped.length}개 — 이름을 바꾸면 올릴 수 있습니다`);
  for (const { raw, reason } of skipped) console.log(`    ${JSON.stringify(raw)} — ${reason}`);
}

console.log('서버 목록을 받는 중…');
// --dry-run 인데 저장소가 아직 없으면 견줄 것도 없다.
const remote = targetRepo ? await serverManifest(targetRepo) : new Map();
console.log(`  서버에 ${remote.size}개`);

console.log('견주는 중… (해시 계산)');
const todo = [];
let same = 0;
for (const file of files) {
  let hash;
  let size;
  try {
    hash = await sha256(file.full);
    size = fs.statSync(file.full).size;
  } catch (err) {
    fail(file.rel, `읽지 못했습니다 (${err.code ?? err.message})`);
    continue;
  }
  const remoteHash = remote.get(file.rel) ?? null;
  if (remoteHash === hash) {
    same += 1;
    continue;
  }
  todo.push({ ...file, hash, size, expect: remoteHash, kind: remoteHash ? '수정' : '추가' });
}

const todoBytes = todo.reduce((sum, f) => sum + f.size, 0);
const localPaths = new Set(files.map((f) => f.rel));
const onlyRemote = [...remote.keys()].filter((p) => !localPaths.has(p));

console.log('');
console.log(`  그대로   ${same}개`);
console.log(`  올릴 것  ${todo.length}개 · ${mb(todoBytes)}`);
if (onlyRemote.length > 0) {
  console.log(`  서버에만 ${onlyRemote.length}개 (건드리지 않습니다)`);
}

if (todo.length === 0) {
  console.log('\n올릴 것이 없습니다.');
  process.exit(failures.length > 0 ? 1 : 0);
}
if (dryRun) {
  console.log('\n--dry-run 이라 여기서 멈춥니다.');
  for (const f of todo.slice(0, 20)) console.log(`  ${f.kind}  ${f.rel}`);
  if (todo.length > 20) console.log(`  … 외 ${todo.length - 20}개`);
  process.exit(0);
}

console.log('');
let sent = 0;
/** 올리기를 마친 것(진행률용)과 저장소에 반영까지 된 것. */
let handled = 0;
let committed = 0;
/** 올리는 사이 서버에서 바뀌어 덮지 않은 경로. */
const stale = [];
const started = Date.now();

/**
 * 파일 하나를 나눠 올려 blob 해시를 받는다 — 서버의 나눠 올리기 세션을 쓴다. 한 요청이 프록시 한도
 * (Cloudflare 100MB)를 넘지 않고, 파일을 통째로 메모리에 읽지 않는다. 끊기면 받은 위치에서 다시.
 */
async function uploadInChunks(file, onSent) {
  const { upload } = await api(`/api/repos/${targetRepo}/uploads`, {
    method: 'POST',
    body: { name: path.basename(file.rel), size: file.size },
  });
  const handle = await fsp.open(file.full, 'r');
  try {
    let offset = 0;
    let retries = 0;
    let busy = 0;
    const buffer = Buffer.alloc(upload.chunkSize);
    while (offset < file.size) {
      const length = Math.min(upload.chunkSize, file.size - offset);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      // 덜 읽혔는데 그대로 보내면 버퍼에 남은 앞 조각의 내용이 파일에 섞인다.
      if (bytesRead !== length) throw new Error('올리는 사이 파일이 바뀌었습니다. 다시 돌려 주세요.');
      try {
        const res = await fetch(`${server}/api/uploads/${upload.id}?offset=${offset}`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' },
          body: buffer.subarray(0, length),
        });
        const json = await res.json().catch(() => null);
        if (res.status === 409 && typeof json?.error?.details?.received === 'number') {
          const received = json.error.details.received;
          if (received === offset) {
            // 끊긴 앞 요청을 서버가 아직 쥐고 있다(30초까지) — 바로 다시 보내면 같은 조각을 수천 번 보낸다.
            if ((busy += 1) > 40) throw new Error('서버가 이 파일을 계속 받는 중이라고 합니다. 잠시 뒤 다시 돌려 주세요.');
            await sleep(1000);
          }
          offset = received; // 서버가 받은 위치에서 다시
          continue;
        }
        if (!res.ok) throw new ApiError(json?.error?.message ?? `${res.status}`, res.status, json?.error?.details);
        offset = json.upload.received;
        retries = 0;
        busy = 0;
        onSent(length);
      } catch (err) {
        if (isDropped(err) && retries < 5) {
          // 연결이 끊겼거나 프록시가 서버에 닿지 못했다 — 잠시 뒤 받은 위치를 물어 이어 간다.
          retries += 1;
          await sleep(1000 * retries);
          const status = await api(`/api/uploads/${upload.id}`).catch(() => null);
          if (status) offset = status.upload.received;
          continue;
        }
        throw err;
      }
    }
    const { blob } = await api(`/api/uploads/${upload.id}/complete`, { method: 'POST' });
    if (blob.hash !== file.hash) throw new Error('올리는 사이 파일이 바뀌었습니다. 다시 돌려 주세요.');
    return blob.hash;
  } finally {
    await handle.close();
  }
}

/** 이만큼 올릴 때마다 커밋한다 — 파일마다 스냅샷을 만들지 않되, 중간에 끊겨도 앞부분은 반영돼 있게. */
const COMMIT_EVERY = 200;
let pending = [];

/** 저장소에 한 번에 반영한다. `expect` 가 어긋나면(그 사이 누가 바꿨으면) 서버가 통째로 거절한다. */
async function commit(items) {
  for (let tries = 0; ; tries += 1) {
    try {
      await api(`/api/repos/${targetRepo}/files/commit`, {
        method: 'POST',
        body: {
          changes: items.map((f) => ({ path: f.rel, blobHash: f.hash, expect: f.expect })),
          message: `동기화: ${items.length}개`,
        },
      });
      return;
    } catch (err) {
      if (!isDropped(err) || tries >= 3) throw err;
      await sleep(1000 * (tries + 1));
    }
  }
}

/**
 * 묶음을 반영한다. 하나가 잘못돼도 나머지는 들어가게 한다 — 그 사이 바뀐 파일은 빼고 다시, 그 밖의 거절은 반으로
 * 나눠 잘못된 것만 남을 때까지 좁힌다. 계속해도 소용없는 오류면 false.
 */
async function commitBatch(items) {
  if (items.length === 0) return true;
  try {
    await commit(items);
    committed += items.length;
    return true;
  } catch (err) {
    const changed = new Set(Array.isArray(err.details?.stale) ? err.details.stale : []);
    const rest = items.filter((f) => !changed.has(f.rel));
    if (rest.length < items.length) {
      // 답을 못 받고 다시 보낸 커밋이 실은 들어갔을 수 있다 — 지금 내용이 올린 것과 같으면 반영된 것이다.
      const now = await serverManifest(targetRepo).catch(() => null);
      for (const f of items) {
        if (!changed.has(f.rel)) continue;
        if (now?.get(f.rel) === f.hash) {
          committed += 1;
          continue;
        }
        stale.push(f.rel);
        console.log(`\n  남겨 둠  ${f.rel} — 올리는 사이 서버에서 바뀌었습니다`);
      }
      return commitBatch(rest);
    }
    if (isFatal(err) || err.status === 404 || isDropped(err) || items.length === 1) {
      for (const f of items) fail(f.rel, `반영하지 못했습니다: ${err.message}`);
      return !isFatal(err) && err.status !== 404;
    }
    const half = Math.ceil(items.length / 2);
    const first = await commitBatch(items.slice(0, half));
    const second = await commitBatch(items.slice(half));
    return first && second;
  }
}

/** 모아 둔 것을 반영한다. 먼저 비워 두어, 실패한 묶음이 다음 묶음에 끼어 또 실패하게 하지 않는다. */
async function commitPending() {
  const items = pending;
  pending = [];
  return commitBatch(items);
}

let stopped = false;
for (const file of todo) {
  try {
    await uploadInChunks(file, (bytes) => {
      sent += bytes;
    });
    pending.push(file);
  } catch (err) {
    fail(file.rel, err.message);
    stopped = isFatal(err);
  }
  if (!stopped && pending.length >= COMMIT_EVERY) stopped = !(await commitPending());
  if (stopped) break;
  handled += 1;
  const pct = Math.round((handled / todo.length) * 100);
  const speed = sent / Math.max(1, (Date.now() - started) / 1000);
  const line = `${pct}%  ${handled}/${todo.length}  ${mb(sent)} 전송  ${mb(speed)}/s`;
  if (process.stdout.isTTY) {
    // 터미널에서는 한 줄을 덮어쓴다.
    process.stdout.write(`\r  ${line}   `);
  } else if (handled === todo.length || handled % 50 === 0) {
    // 로그로 남길 때는 줄이 쌓이지 않게 가끔만.
    console.log(`  ${line}`);
  }
}
if (!(await commitPending())) stopped = true;
if (stopped) {
  console.log('\n계속해도 소용없는 오류라 멈췄습니다 (로그인·권한이나 용량 한도 — 저장소 용량은 LISTUP_MAX_REPO_MB).');
}

console.log('\n');
console.log(`올림 ${committed}개 · ${mb(sent)}${failures.length > 0 ? ` · 실패 ${failures.length}개` : ''}`);
console.log(`걸린 시간 ${Math.round((Date.now() - started) / 1000)}초`);
if (stale.length > 0) {
  console.log(`\n올리는 사이 서버에서 바뀌어 덮지 않은 파일 ${stale.length}개:`);
  for (const rel of stale) console.log(`  ${rel}`);
  console.log('서버의 내용을 확인하세요. 다시 돌리면 이 PC 의 파일로 바뀝니다(옛 내용은 이력에 남습니다).');
}
if (failures.length > 0) console.log('실패한 것은 다시 돌리면 이어서 올라갑니다.');
if (failures.length > 0 || stale.length > 0) process.exitCode = 1;
