import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import Database from 'better-sqlite3';
import type { Db } from '../db/index.ts';
import { DISK_RESERVE_BYTES } from '../lib/storage.ts';

/**
 * 백업 — DB 사본과 blob 파일을 한 폴더에 담는다. PC 앱의 서버 프로세스(desktop/src/server-entry.ts)와 `npm run backup`(src/backup.ts)이 쓴다.
 *
 * blob 은 내용 주소라 이름이 같으면 내용도 같다 — 같은 폴더에 다시 담으면 새 파일만 복사한다.
 */

/** 복사하는 동안의 이름. 다 쓴 뒤에야 진짜 이름이 되므로, 이 꼴로 남은 것은 끊긴 복사다. */
const PART_SUFFIX = '.part';

export interface BlobCopyResult {
  copied: number;
  /** 이미 같은 크기로 담겨 있던 것. */
  kept: number;
  /** 훑는 사이 없어진 것 (서버의 GC 가 지웠다). */
  gone: number;
}

export interface BackupResult extends BlobCopyResult {
  file: string;
  /** DB 사본이 가리키는데 담지 못한 blob — 서버 데이터에 이미 없던 것이다. */
  missing: number;
}

const isGone = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';

/** 폴더 안의 항목. 없는 폴더면 null. */
async function list(dir: string): Promise<fs.Dirent[] | null> {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (isGone(err)) return null;
    throw err;
  }
}

/** 다른 프로그램(Windows 의 백신·동기화)이 방금 쓴 파일을 잠깐 붙들면 이름을 못 바꾼다 — 조금씩 쉬며 다시 해 본다. */
async function renameSoon(from: string, to: string): Promise<void> {
  for (const wait of [50, 150, 300, 500, 1000]) {
    try {
      return await fsp.rename(from, to);
    } catch (err) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
      await sleep(wait);
    }
  }
  await fsp.rename(from, to);
}

/** 내용을 디스크까지 내린 뒤 이름을 바꾼다 — 도중에 꺼져도 반쯤 쓴 파일이 진짜 이름으로 남지 않게. */
async function copyWhole(src: string, dest: string): Promise<void> {
  const part = `${dest}${PART_SUFFIX}`;
  try {
    await fsp.copyFile(src, part);
    const handle = await fsp.open(part, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameSoon(part, dest);
  } catch (err) {
    await fsp.rm(part, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * blob 폴더를 dest 로 복사한다. 비동기라 켜 둔 서버가 그동안에도 응답한다(예전의 cpSync 는 다 끝날 때까지 멈췄다).
 *
 * 이름이 있어도 크기가 다르면 다시 복사한다 — 지난 백업이 끊겨 반쪽만 남은 파일이다. 올리는 중인 조각(tmp/)은 담지 않고,
 * 끊긴 복사가 남긴 .part 는 지운다. 다른 파일은 dest 에서 지우지 않는다.
 */
export async function copyBlobs(from: string, dest: string, signal?: AbortSignal): Promise<BlobCopyResult> {
  const result: BlobCopyResult = { copied: 0, kept: 0, gone: 0 };
  const walk = async (src: string, out: string, top: boolean): Promise<void> => {
    const entries = await list(src);
    if (!entries) return;
    await fsp.mkdir(out, { recursive: true });
    for (const old of (await list(out)) ?? []) {
      if (old.isFile() && old.name.endsWith(PART_SUFFIX)) await fsp.rm(path.join(out, old.name), { force: true });
    }
    for (const entry of entries) {
      signal?.throwIfAborted();
      const source = path.join(src, entry.name);
      const target = path.join(out, entry.name);
      if (entry.isDirectory()) {
        if (!(top && entry.name === 'tmp')) await walk(source, target, false);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const { size } = await fsp.stat(source);
        const existing = await fsp.stat(target).catch(() => null);
        if (existing?.isFile() && existing.size === size) {
          result.kept += 1;
          continue;
        }
        await copyWhole(source, target);
        result.copied += 1;
      } catch (err) {
        // 원본이 없어진 것만 넘어간다. 받는 쪽 폴더가 사라진 것(뽑힌 외장 디스크)도 ENOENT 라 갈라 본다.
        if (!isGone(err) || fs.existsSync(source)) throw err;
        result.gone += 1;
      }
    }
  };
  await walk(from, dest, true);
  return result;
}

/** 아직 없는 폴더여도 링크까지 푼 진짜 경로 — 있는 데까지 풀고 나머지를 붙인다. */
function realPath(target: string): string {
  const absolute = path.resolve(target);
  try {
    return fs.realpathSync.native(absolute);
  } catch {
    const parent = path.dirname(absolute);
    return parent === absolute ? absolute : path.join(realPath(parent), path.basename(absolute));
  }
}

/** 같은 폴더거나 그 안인지. */
function isWithin(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** 새로 담아야 할 바이트. 이미 같은 크기로 담긴 것은 세지 않는다. */
async function bytesToCopy(from: string, dest: string, signal?: AbortSignal, top = true): Promise<number> {
  let bytes = 0;
  for (const entry of (await list(from)) ?? []) {
    signal?.throwIfAborted();
    const source = path.join(from, entry.name);
    const target = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      if (!(top && entry.name === 'tmp')) bytes += await bytesToCopy(source, target, signal, false);
    } else if (entry.isFile()) {
      const size = (await fsp.stat(source).catch(() => null))?.size ?? 0;
      if ((await fsp.stat(target).catch(() => null))?.size !== size) bytes += size;
    }
  }
  return bytes;
}

const megabytes = (bytes: number) => `${Math.ceil(bytes / 1024 / 1024).toLocaleString('en-US')}MB`;

/**
 * 담기 전에 자리를 본다. 서버와 같은 디스크에 담다가 꽉 채우면 백업만 실패하는 것이 아니라 서버도 쓰지 못하게 되므로,
 * 같은 디스크면 올리기와 같은 여유를 남긴다. 여유를 알 수 없으면(statfs 실패) 넘어간다.
 */
async function assertRoom(db: Db, blobDir: string, dir: string, signal?: AbortSignal): Promise<void> {
  const disk = await fsp.statfs(dir).catch(() => null);
  if (!disk) return;
  const dbBytes = (db.pragma('page_count', { simple: true }) as number) * (db.pragma('page_size', { simple: true }) as number);
  const needed = dbBytes + (await bytesToCopy(blobDir, path.join(dir, 'blobs'), signal));
  const source = await fsp.stat(blobDir).catch(() => null);
  const sameDisk = source !== null && source.dev === (await fsp.stat(dir)).dev;
  const free = disk.bavail * disk.bsize - (sameDisk ? DISK_RESERVE_BYTES : 0);
  if (needed <= free) return;
  throw new Error(
    `백업할 디스크에 자리가 모자랍니다 — ${megabytes(needed)} 이 필요한데 ${megabytes(Math.max(0, free))} 를 쓸 수 있습니다` +
      `${sameDisk ? '(서버가 쓸 여유는 남깁니다)' : ''}. 자리를 비우거나 다른 디스크의 폴더를 골라 주세요.`,
  );
}

/** DB 가 가리키는 blob 해시 — 지금 목록·이력(앞뒤 값)·제안. GC 가 참조로 치는 곳(services/gc.ts)과 같다. */
function referencedBlobs(file: string): string[] {
  const db = new Database(file, { fileMustExist: true });
  try {
    return db
      .prepare<[], string>(
        `SELECT blob_hash FROM repo_files WHERE blob_hash IS NOT NULL
         UNION SELECT blob_hash FROM snapshot_changes WHERE blob_hash IS NOT NULL
         UNION SELECT prev_blob_hash FROM snapshot_changes WHERE prev_blob_hash IS NOT NULL
         UNION SELECT blob_hash FROM proposal_changes WHERE blob_hash IS NOT NULL`,
      )
      .pluck()
      .all();
  } finally {
    db.close();
  }
}

/** 파일명에 쓰는 로컬 시각: YYYYMMDD-HHmmss */
function timestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/** DB 사본만 `listup-<시각>.db` 로. 다 쓴 뒤에야 그 이름이 된다. */
export async function backupDb(db: Db, dir: string): Promise<string> {
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, `listup-${timestamp(new Date())}.db`);
  const part = `${file}${PART_SUFFIX}`;
  try {
    await db.backup(part);
    await renameSoon(part, file);
  } catch (err) {
    await fsp.rm(part, { force: true }).catch(() => {});
    throw err;
  }
  return file;
}

/**
 * DB 는 온라인 백업 API 로(WAL 이라 파일 복사로는 최근 변경이 빠진다), blob 은 **앞뒤로 두 번** 담는다.
 *
 * DB 사본을 뜬 뒤에만 담으면, 복사하는 동안 저장소가 지워지고 GC 가 돌아 사본이 가리키는 파일이 먼저 사라질 수 있다.
 * 먼저 한 번 담아 두면 그런 옛 파일은 이미 들어 있고, 그 사이 올라온 새 파일은 GC 가 유예 시간 동안 지우지 않으므로
 * 두 번째에 담긴다. 두 번째는 대개 크기만 견주고 끝난다.
 *
 * DB 사본도 다 담은 뒤에야 진짜 이름이 된다 — `listup-<시각>.db` 가 있으면 끝까지 된 백업이다.
 */
export async function runBackup(db: Db, blobDir: string, dir: string, signal?: AbortSignal): Promise<BackupResult> {
  // 서버의 파일 폴더에 담으면 자기 자신과 견줘 "이미 있다"며 아무것도 담지 않거나, 담은 것을 다시 담으며 끝나지 않는다.
  const source = realPath(blobDir);
  if (isWithin(realPath(dir), source) || isWithin(realPath(path.join(dir, 'blobs')), source)) {
    throw new Error('서버가 파일을 두는 폴더에는 백업할 수 없습니다. 다른 폴더를 골라 주세요 — 다른 디스크면 더 안전합니다.');
  }
  await fsp.mkdir(dir, { recursive: true });
  for (const old of (await list(dir)) ?? []) {
    if (/^listup-\d{8}-\d{6}\.db\.part/.test(old.name)) await fsp.rm(path.join(dir, old.name), { force: true });
  }
  await assertRoom(db, blobDir, dir, signal);
  const file = path.join(dir, `listup-${timestamp(new Date())}.db`);
  const part = `${file}${PART_SUFFIX}`;
  const blobs = path.join(dir, 'blobs');
  try {
    const first = await copyBlobs(blobDir, blobs, signal);
    await db.backup(part);
    const second = await copyBlobs(blobDir, blobs, signal);

    let missing = 0;
    for (const hash of referencedBlobs(part)) {
      signal?.throwIfAborted();
      const held = await fsp.access(path.join(blobs, hash.slice(0, 2), hash.slice(2, 4), hash)).then(
        () => true,
        () => false,
      );
      if (!held) missing += 1;
    }
    await renameSoon(part, file);
    return {
      file,
      copied: first.copied + second.copied,
      kept: first.kept,
      gone: first.gone + second.gone,
      missing,
    };
  } catch (err) {
    for (const name of [part, `${part}-wal`, `${part}-shm`, `${part}-journal`]) {
      await fsp.rm(name, { force: true }).catch(() => {});
    }
    throw err;
  }
}
