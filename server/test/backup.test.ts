import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { openDb, type Db } from '../src/db/index.ts';
import { copyBlobs, runBackup } from '../src/services/backup.ts';
import { createHarness, createRepo, signup, uploadFile } from './helpers.ts';

let dir: string;
let blobs: string;
let out: string;

const hashOf = (n: number) => n.toString(16).padStart(64, '0').replace(/^00/, 'ab');
const blobPath = (root: string, hash: string) => path.join(root, hash.slice(0, 2), hash.slice(2, 4), hash);
function put(root: string, hash: string, content: string): string {
  const file = blobPath(root, hash);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}
const names = (root: string) =>
  (fs.readdirSync(root, { recursive: true, withFileTypes: true }) as fs.Dirent[]).filter((e) => e.isFile()).map((e) => e.name).sort();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'listup-backup-'));
  blobs = path.join(dir, 'data', 'blobs');
  out = path.join(dir, 'out');
  fs.mkdirSync(blobs, { recursive: true });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('blob 복사', () => {
  test('지난 백업이 끊겨 반쪽만 남은 파일은 다시 담는다', async () => {
    put(blobs, hashOf(1), '온전한 내용');
    put(blobs, hashOf(2), '이미 담긴 것');
    put(out, hashOf(1), '온전');
    const kept = put(out, hashOf(2), '이미 담긴 것');
    fs.utimesSync(kept, 1000, 1000);
    assert.deepEqual(await copyBlobs(blobs, out), { copied: 1, kept: 1, gone: 0 });
    assert.equal(fs.readFileSync(blobPath(out, hashOf(1)), 'utf8'), '온전한 내용');
    assert.equal(fs.statSync(kept).mtimeMs, 1_000_000, '같은 크기면 다시 쓰지 않는다');
  });

  test('tmp/ 는 담지 않고, 끊긴 복사가 남긴 .part 는 지운다', async () => {
    put(blobs, hashOf(1), 'a');
    fs.mkdirSync(path.join(blobs, 'tmp'));
    fs.writeFileSync(path.join(blobs, 'tmp', 'session_x'), '올리는 중');
    fs.writeFileSync(`${put(out, hashOf(9), '예전 것')}.part`, '반쪽');
    fs.mkdirSync(path.dirname(blobPath(out, hashOf(1))), { recursive: true });
    fs.writeFileSync(`${blobPath(out, hashOf(1))}.part`, '반쪽');
    await copyBlobs(blobs, out);
    assert.deepEqual(names(out), [hashOf(1), hashOf(9)].sort(), '예전 백업의 파일은 지우지 않는다');
  });

  test('복사하는 동안 GC 가 지운 파일은 건너뛰고 센다', async () => {
    for (let i = 0; i < 30; i += 1) put(blobs, hashOf(i), `내용 ${i}`);
    const copying = copyBlobs(blobs, out);
    // 목록을 읽은 뒤 뒤쪽 파일이 사라진다.
    await new Promise((r) => setTimeout(r, 1));
    for (let i = 0; i < 30; i += 1) if (!fs.existsSync(blobPath(out, hashOf(i)))) fs.rmSync(blobPath(blobs, hashOf(i)), { force: true });
    const result = await copying;
    assert.equal(names(out).length, result.copied);
    assert.ok(names(out).every((n) => !n.endsWith('.part')));
  });

  test('이벤트 루프를 막지 않는다 — 켜 둔 서버가 그동안 응답해야 한다', async () => {
    for (let i = 0; i < 50; i += 1) put(blobs, hashOf(i), 'x'.repeat(1000));
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 1);
    await copyBlobs(blobs, out);
    clearInterval(timer);
    assert.ok(ticks > 0);
  });
});

describe('백업', () => {
  let db: Db;
  const a = hashOf(1);
  const b = hashOf(2);

  beforeEach(() => {
    db = openDb(path.join(dir, 'data', 'listup.db'));
    db.pragma('foreign_keys = OFF');
    const now = Date.now();
    const blob = db.prepare(`INSERT INTO blobs (hash, size, created_at) VALUES (?, ?, ?)`);
    blob.run(a, 1, now);
    blob.run(b, 1, now);
    const file = db.prepare(
      `INSERT INTO repo_files (repo_id, path, blob_hash, size, mime_type, updated_at) VALUES ('r', ?, ?, 1, 'text/plain', ?)`,
    );
    file.run('a.txt', a, now);
    file.run('b.txt', b, now);
    put(blobs, a, 'a');
    put(blobs, b, 'b');
  });
  afterEach(() => db.close());

  test('DB 사본과 그것이 가리키는 파일이 모두 담긴다', async () => {
    const result = await runBackup(db, blobs, out);
    assert.deepEqual({ ...result, file: path.basename(result.file).replace(/\d/g, '9') }, {
      file: 'listup-99999999-999999.db', copied: 2, kept: 0, gone: 0, missing: 0,
    });
    assert.deepEqual(names(out), [a, b, path.basename(result.file)].sort(), 'wal·part 같은 찌꺼기가 없다');
    const copy = new Database(result.file, { readonly: true });
    assert.equal(copy.prepare('SELECT count(*) FROM repo_files').pluck().get(), 2);
    copy.close();
  });

  test('DB 사본을 뜨자마자 GC 가 지운 파일도 담겨 있다', async () => {
    const original = db.backup.bind(db);
    // DB 사본이 나온 직후 저장소가 지워지고 GC 가 돌았다.
    const racing = Object.assign(Object.create(db) as Db, {
      backup: async (dest: string) => {
        const done = await original(dest);
        fs.rmSync(blobPath(blobs, a));
        return done;
      },
    });
    const result = await runBackup(racing, blobs, out);
    assert.equal(result.missing, 0);
    assert.equal(fs.readFileSync(blobPath(path.join(out, 'blobs'), a), 'utf8'), 'a');
  });

  test('서버 데이터에 이미 없던 파일은 빠졌다고 알린다', async () => {
    fs.rmSync(blobPath(blobs, b));
    assert.equal((await runBackup(db, blobs, out)).missing, 1);
  });

  test('그만두면 .db 로 끝나는 사본이 남지 않고, 다음 백업이 찌꺼기를 치운다', async () => {
    const stop = new AbortController();
    const racing = Object.assign(Object.create(db) as Db, {
      backup: async (dest: string) => {
        fs.writeFileSync(dest, '반쪽 DB');
        stop.abort(new Error('그만'));
      },
    });
    await assert.rejects(runBackup(racing, blobs, out, stop.signal), /그만/);
    assert.deepEqual(names(out), [a, b].sort());
    fs.writeFileSync(path.join(out, 'listup-20260101-000000.db.part'), '강제로 꺼졌다');
    const result = await runBackup(db, blobs, out);
    assert.deepEqual(names(out), [a, b, path.basename(result.file)].sort());
  });

  test('서버의 파일 폴더와 겹치는 곳에는 담지 않는다', async () => {
    const data = path.dirname(blobs);
    const link = path.join(dir, 'link');
    fs.symlinkSync(data, link, 'junction');
    const before = names(data);
    for (const dest of [data, blobs, path.join(blobs, 'backup'), link]) {
      await assert.rejects(runBackup(db, blobs, dest), /파일을 두는 폴더/, dest);
    }
    assert.deepEqual(names(data), before);
    assert.equal((await runBackup(db, blobs, path.join(data, 'backups'))).copied, 2, '데이터 폴더 안의 다른 폴더는 된다');
  });

  test('자리가 모자라면 아무것도 담지 않는다 — 서버와 같은 디스크를 채우지 않게', async () => {
    const free = (bytes: number) => mock.method(fsp, 'statfs', async () => ({ bavail: bytes, bsize: 1 }) as unknown as fs.StatsFs);
    free(200 * 1024 * 1024);
    try {
      await assert.rejects(runBackup(db, blobs, out), /자리가 모자랍니다/);
      assert.deepEqual(names(out), []);
      mock.restoreAll();
      free(201 * 1024 * 1024);
      assert.equal((await runBackup(db, blobs, out)).copied, 2);
    } finally {
      mock.restoreAll();
    }
  });

  test('다른 프로그램이 잠깐 붙들어 이름을 못 바꾸면 다시 해 본다', async () => {
    const real = fsp.rename;
    let refused = 0;
    mock.method(fsp, 'rename', async (from: string, to: string) => {
      if (refused < 2) {
        refused += 1;
        throw Object.assign(new Error('붙들렸다'), { code: 'EPERM' });
      }
      return real(from, to);
    });
    try {
      assert.equal((await runBackup(db, blobs, out)).copied, 2);
    } finally {
      mock.restoreAll();
    }
  });
});

describe('npm run backup', () => {
  const run = (data: string, ...args: string[]) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'src/backup.ts', ...args], {
      cwd: path.resolve(import.meta.dirname, '..'),
      env: { ...process.env, LISTUP_DATA_DIR: data, INIT_CWD: data },
      encoding: 'utf8',
    });

  test('폴더를 적으면 파일 내용까지 담고, 그 백업으로 서버를 열면 그대로 받아진다', async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'listup-cli-'));
    try {
      const h = await createHarness({ dbPath: path.join(data, 'listup.db'), blobDir: path.join(data, 'blobs') });
      const user = await signup(h.app, '주인');
      const repoId = await createRepo(h.app, user, '저장소');
      await uploadFile(h.app, user, repoId, '사진.txt', '소중한 내용');
      const done = run(data, 'out');
      assert.equal(done.status, 0, done.stderr);
      assert.equal(run(data, 'thin', '--db-only').status, 0);
      assert.equal(fs.existsSync(path.join(data, 'thin', 'blobs')), false);
      assert.equal(run(data, 'x', '--dbonly').status, 1, '모르는 옵션은 조용히 넘기지 않는다');
      await h.close();

      const out = path.join(data, 'out');
      const copy = fs.readdirSync(out).find((name) => name.endsWith('.db'))!;
      const restored = await createHarness({ dbPath: path.join(out, copy), blobDir: path.join(out, 'blobs') });
      const token = (await restored.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: user.email, password: 'password1234' } })).json().token;
      const raw = await restored.app.inject({ url: `/api/repos/${repoId}/raw?path=${encodeURIComponent('사진.txt')}`, headers: { authorization: `Bearer ${token}` } });
      assert.equal(raw.body, '소중한 내용');
      await restored.close();
    } finally {
      fs.rmSync(data, { recursive: true, force: true });
    }
  });
});
