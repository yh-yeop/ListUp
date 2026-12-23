import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { openDb, type Db } from '../../server/src/db/index.ts';
import { copyBlobs, runBackup } from '../src/backup.ts';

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
});
