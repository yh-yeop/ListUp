/**
 * 백업 — DB 와 올린 파일(blob)을 한 폴더에 담는다. 서버가 켜져 있어도 된다.
 *
 *   npm run backup -- <대상 디렉터리>            DB 와 파일 전부. 같은 폴더에 다시 하면 파일은 새것만 더한다
 *   npm run backup -- <대상 디렉터리> --db-only  DB 만
 *   npm run backup                               <DB 디렉터리>/backups 에 DB 만 (같은 디스크라 파일은 담지 않는다)
 *
 * DB 에는 파일의 이름과 해시만 있다 — DB 만 있으면 목록은 돌아와도 내용은 돌아오지 않는다.
 * WAL 모드라 listup.db 를 그냥 복사하면 -wal 파일에만 있는 최근 변경이 빠지므로, 온라인 백업 API 로 일관된 사본을 만든다.
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { loadConfig } from './config.ts';
import { backupDb, runBackup } from './services/backup.ts';

const args = process.argv.slice(2);
const unknown = args.find((arg) => arg.startsWith('-') && arg !== '--db-only');
const target = args.find((arg) => !arg.startsWith('-'));
if (unknown) {
  console.error(`모르는 옵션입니다: ${unknown}`);
  process.exit(1);
}
const withFiles = target !== undefined && !args.includes('--db-only');

const config = loadConfig();
if (config.dbPath === ':memory:') {
  console.error('인메모리 DB 는 백업할 수 없습니다.');
  process.exit(1);
}
if (!fs.existsSync(config.dbPath)) {
  console.error(`DB 파일이 없습니다: ${config.dbPath}`);
  process.exit(1);
}

// npm run 은 워크스페이스 디렉터리(server/)에서 실행되므로,
// 상대 경로는 명령을 친 위치(INIT_CWD) 기준으로 푼다.
const destDir = target
  ? path.resolve(process.env.INIT_CWD ?? process.cwd(), target)
  : path.join(path.dirname(config.dbPath), 'backups');

const db = new Database(config.dbPath, { readonly: true, fileMustExist: true });
try {
  if (withFiles) {
    console.log(`백업하는 중… ${destDir}`);
    const result = await runBackup(db, config.blobDir, destDir);
    console.log(`백업 완료: ${result.file}`);
    console.log(`올린 파일: 새로 ${result.copied}개, 이미 있던 것 ${result.kept}개 (${path.join(destDir, 'blobs')})`);
    if (result.missing > 0) {
      // 백업이 빠뜨린 것이 아니라 서버 데이터에 이미 없던 것 — 모르고 지나가지 않게 실패로 끝낸다.
      console.error(`주의: 서버 데이터에 내용이 없는 파일이 ${result.missing}개 있습니다. 이 파일들은 백업에도 없습니다.`);
      process.exitCode = 1;
    }
  } else {
    console.log(`DB 백업 완료: ${await backupDb(db, destDir)}`);
    console.log(`올린 파일은 담지 않았습니다. 함께 담으려면 다른 디스크의 폴더를 적어 주세요: npm run backup -- <폴더>`);
  }
} catch (err) {
  console.error(`백업하지 못했습니다 — ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  db.close();
}
