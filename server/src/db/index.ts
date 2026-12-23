import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { isDiskFull } from '../lib/errors.ts';
import { MIGRATIONS } from './schema.sql.ts';

export type Db = Database.Database;

export interface OpenOptions {
  /** 시험에서 바꾼다. */
  migrations?: typeof MIGRATIONS;
  /** 열린 DB 의 일관된 사본을 만든다. 시험에서 실패를 흉내 낼 때 바꾼다. */
  copyTo?: (db: Db, dest: string) => void;
}

/** DB 를 열고 이 코드가 아는 스키마까지 올린다. 못 여는 DB 면 닫고 사람이 읽을 오류를 던진다(PC 앱 화면에도 그대로 나온다). */
export function openDb(dbPath: string, options: OpenOptions = {}): Db {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  try {
    db.pragma('busy_timeout = 5000');
    // 무엇이든 쓰기 전에 본다.
    assertNotNewer(db, options.migrations ?? MIGRATIONS);
    db.pragma('journal_mode = WAL');
    migrate(db, dbPath, options);
    db.pragma('foreign_keys = ON');
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

const versionOf = (db: Db) => db.pragma('user_version', { simple: true }) as number;
const violationsOf = (db: Db) => db.pragma('foreign_key_check') as { table: string; parent: string }[];

/**
 * 더 새로운 서버가 만든 DB 면 멈춘다. 모르는 표·열을 무시한 채 쓰면 새 서버로 돌아갔을 때 데이터가 어긋나 있다
 * (PC 앱을 옛 버전으로 되돌려 깔았을 때).
 */
function assertNotNewer(db: Db, migrations: typeof MIGRATIONS): void {
  const current = versionOf(db);
  const latest = Math.max(...migrations.map((m) => m.version));
  if (current <= latest) return;
  throw new Error(
    `이 데이터는 더 새로운 버전의 ListUp 이 쓰던 것이라 열지 않았습니다(데이터 v${current}, 이 버전은 v${latest} 까지). ` +
      'ListUp 을 최신 버전으로 업데이트한 뒤 다시 켜 주세요. 데이터는 그대로입니다.',
  );
}

function migrate(db: Db, dbPath: string, { migrations = MIGRATIONS, copyTo = vacuumInto }: OpenOptions): void {
  const current = versionOf(db);
  const pending = migrations.filter((migration) => migration.version > current);
  if (pending.length === 0) return;
  if (current > 0 && dbPath !== ':memory:') {
    keepCopy(db, dbPath, current, pending[pending.length - 1].version, copyTo);
  }

  // 표를 다시 만드는 마이그레이션(옛 표를 지우고 새 표로 이름을 바꿈)은 외래키가 켜져 있으면 자식 행까지 지운다.
  // 트랜잭션 안에서는 이 값이 안 바뀌므로 밖에서 끄고, 대신 커밋하기 전에 어긋난 참조가 생겼는지 직접 본다.
  db.pragma('foreign_keys = OFF');
  // 전부터 어긋나 있던 행은 이번 일이 아니다 — 그것 때문에 서버가 영영 안 켜지면 안 되므로 늘었는지만 본다.
  let known = current > 0 ? violationsOf(db).length : 0;
  let vacuum = false;
  // 밀린 것 전부를 트랜잭션 하나로 — 하나씩 커밋하면 뒤의 것이 실패했을 때 중간 버전으로 남고, 다시 켤 때 그 중간 상태로
  // 사본을 덮어써 돌아갈 곳이 없어진다. 서버와 `npm run gc` 가 같이 열 때를 위해 쓰기 잠금부터 잡고 버전을 다시 본다.
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const migration of pending) {
      if (versionOf(db) >= migration.version) continue;
      if (migration.up) db.exec(migration.up);
      migration.run?.(db);
      const violations = violationsOf(db);
      if (violations.length > known) {
        const tables = [...new Set(violations.map((row) => `${row.table} → ${row.parent}`))].join(', ');
        throw new Error(
          `데이터를 새 버전(v${migration.version})으로 바꾸다 멈췄습니다 — 어긋난 참조가 생겼습니다(${tables}). 데이터는 바꾸기 전 그대로입니다.`,
        );
      }
      known = violations.length;
      // user_version 은 바인딩 파라미터를 받지 않는다. 값은 코드 상수라 안전.
      db.exec(`PRAGMA user_version = ${migration.version}`);
      vacuum ||= migration.vacuum === true;
    }
    db.exec('COMMIT');
  } catch (err) {
    // 디스크가 찬 오류는 SQLite 가 스스로 되돌린 뒤라 ROLLBACK 이 또 실패해 원래 오류를 가린다.
    if (db.inTransaction) db.exec('ROLLBACK');
    throw err;
  }
  // VACUUM 은 트랜잭션 밖에서만 된다. 새 DB 에는 치울 것이 없으니 옛 DB 를 올릴 때만.
  if (vacuum && current > 0) db.exec('VACUUM');
}

function vacuumInto(db: Db, dest: string): void {
  // 파일 복사가 아니라 VACUUM INTO — WAL 에만 있는 최근 변경까지 든 일관된 사본이고 동기로 된다.
  db.prepare('VACUUM INTO ?').run(dest);
}

/**
 * 스키마를 올리기 전에 DB 사본(`<db>.before-v<N>.bak`)을 옆에 남긴다 — 새 버전이 잘못됐을 때 돌아갈 곳. 가장 최근 것
 * 하나만 둔다. 사본을 못 만들면 올리지 않고 멈춘다.
 */
function keepCopy(
  db: Db,
  dbPath: string,
  current: number,
  version: number,
  copyTo: (db: Db, dest: string) => void,
): void {
  const dest = `${dbPath}.before-v${version}.bak`;
  const partial = `${dest}.${process.pid}.partial`;
  try {
    // 만들다 끊긴 것이 온전한 사본처럼 보이지 않게 다 쓴 뒤에 이름을 준다.
    fs.rmSync(partial, { force: true });
    copyTo(db, partial);
    // 같이 켠 다른 프로세스가 그 사이 먼저 올렸으면 이것은 올린 뒤의 사본이다 — 그쪽이 남긴 올리기 전 사본을 덮지 않는다.
    if (versionOf(db) !== current) {
      fs.rmSync(partial, { force: true });
      return;
    }
    // 비밀번호 해시가 들어 있다 — 주인이 DB 파일 권한을 좁혀 두었으면 사본도 같게.
    fs.chmodSync(partial, fs.statSync(dbPath).mode);
    const fd = fs.openSync(partial, 'r+');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(partial, dest);
  } catch (err) {
    fs.rmSync(partial, { force: true });
    const reason = isDiskFull(err)
      ? `디스크 공간이 부족합니다. ${Math.ceil(fs.statSync(dbPath).size / 1024 / 1024)}MB 이상 비운 뒤 다시 켜 주세요.`
      : (err as Error).message;
    throw new Error(
      `데이터를 새 버전으로 바꾸기 전에 사본을 만들지 못해 멈췄습니다 — ${reason} 데이터는 바꾸기 전 그대로입니다.`,
      { cause: err },
    );
  }

  const copyName = new RegExp(`^${escapeRegExp(path.basename(dbPath))}\\.before-v\\d+\\.bak(\\.\\d+\\.partial)?$`);
  for (const name of fs.readdirSync(path.dirname(dbPath))) {
    const match = copyName.exec(name);
    if (!match || name === path.basename(dest)) continue;
    const old = path.join(path.dirname(dbPath), name);
    // 옛 사본을 못 지워도 서버를 켜는 데는 지장이 없다.
    try {
      // 쓰다 꺼져 남은 조각은 치우되, 다른 프로세스가 지금 쓰는 것일 수 있으니 한 시간은 둔다.
      if (match[1] && Date.now() - fs.statSync(old).mtimeMs < 60 * 60 * 1000) continue;
      fs.rmSync(old, { force: true });
    } catch {}
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
