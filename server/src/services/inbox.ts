import { INBOX_REPO_NAME, MAX_INBOX_NOTES, type InboxNote } from '@listup/shared';
import type { Db } from '../db/index.ts';
import { newId } from '../lib/ids.ts';
import { recordEvent } from './events.ts';
import type { RepoRow } from './repos.ts';

/**
 * 내 파일함 (API_LEVEL 8) — 사람마다 하나인 개인 저장소와 메모.
 *
 * 저장소는 보통 저장소와 같은 표에 있고 `personal_of` 로만 구분한다 — 올리기·이력·휴지통이 그대로 된다.
 * 메모는 저장소와 무관하게 사람에게 붙는다(파일함을 지워도 남는다).
 */

interface NoteRow {
  id: string;
  body: string;
  created_at: number;
}

function toNote(row: NoteRow): InboxNote {
  return { id: row.id, body: row.body, createdAt: row.created_at };
}

export function getInboxRepo(db: Db, userId: string): RepoRow | undefined {
  return db.prepare<[string], RepoRow>(`SELECT * FROM repos WHERE personal_of = ?`).get(userId);
}

/**
 * 이 사람의 내 파일함을 돌려주고, 없으면 만든다. 지웠으면 다음 호출이 새로 만든다.
 * 확인과 만들기가 한 트랜잭션(동기)이라 두 기기가 동시에 불러도 하나만 생긴다 — 인덱스도 같은 것을 막는다.
 */
export function ensureInboxRepo(db: Db, userId: string, now: number = Date.now()): { repo: RepoRow; created: boolean } {
  return db.transaction(() => {
    const existing = getInboxRepo(db, userId);
    if (existing) return { repo: existing, created: false };
    const id = newId('repo');
    db.prepare(
      `INSERT INTO repos (id, name, description, owner_id, head_snapshot_id, created_at, updated_at, personal_of)
       VALUES (?, ?, '', ?, NULL, ?, ?, ?)`,
    ).run(id, INBOX_REPO_NAME, userId, now, now, userId);
    db.prepare(`INSERT INTO repo_members (repo_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`).run(
      id,
      userId,
      now,
    );
    recordEvent(db, id, { kind: 'repo_created', actorId: userId }, now);
    return { repo: getInboxRepo(db, userId)!, created: true };
  })();
}

/** 최근 것부터. 같은 밀리초에 쓴 것은 id(시간 + 난수) 로 순서를 고정한다. */
export function listNotes(db: Db, userId: string): InboxNote[] {
  return db
    .prepare<[string, number], NoteRow>(
      `SELECT id, body, created_at FROM inbox_notes WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(userId, MAX_INBOX_NOTES)
    .map(toNote);
}

/** 메모를 더하고, MAX_INBOX_NOTES 를 넘는 오래된 것은 지운다 — 붙여넣기만 하고 지우지 않아도 끝없이 쌓이지 않게. */
export function addNote(db: Db, userId: string, body: string, now: number = Date.now()): InboxNote {
  const row: NoteRow = { id: newId('note'), body, created_at: now };
  db.transaction(() => {
    db.prepare(`INSERT INTO inbox_notes (id, user_id, body, created_at) VALUES (?, ?, ?, ?)`).run(
      row.id,
      userId,
      row.body,
      row.created_at,
    );
    db.prepare(
      `DELETE FROM inbox_notes
        WHERE user_id = ?
          AND id NOT IN (
            SELECT id FROM inbox_notes WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?
          )`,
    ).run(userId, userId, MAX_INBOX_NOTES);
  })();
  return toNote(row);
}

/** 본인 메모만 지운다. 지웠으면 true. */
export function deleteNote(db: Db, userId: string, noteId: string): boolean {
  return db.prepare(`DELETE FROM inbox_notes WHERE id = ? AND user_id = ?`).run(noteId, userId).changes === 1;
}
