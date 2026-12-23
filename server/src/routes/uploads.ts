import type { FastifyInstance, FastifyRequest } from 'fastify';
import { UPLOAD_CHUNK_BYTES, baseName, hasRole, type UploadSession, type UploadedBlob } from '@listup/shared';
import type { AppContext } from '../context.ts';
import { ApiError, badRequest, conflict, notFound, tooLarge } from '../lib/errors.ts';
import { newId } from '../lib/ids.ts';
import { DEFAULT_MIME, mimeForPath } from '../lib/mime.ts';
import { body, requireUser, requiredString } from '../lib/request.ts';
import { insertBlobRows, recordBlob } from '../services/blobs.ts';
import { requireAccess } from '../services/repos.ts';
import { stagedBytes, stagingQuotaError } from '../services/staging.ts';

/**
 * 나눠 올리기 — 큰 파일을 조각으로 받고, 끊기면 받은 데까지에서 이어 간다.
 *
 *   POST   /repos/:repoId/uploads         {name, size}  → 세션
 *   GET    /uploads/:uploadId                            → 세션 (끊긴 뒤 어디까지 받았는지)
 *   PUT    /uploads/:uploadId?offset=N    바이트          → 세션   offset 이 받은 길이와 다르면 409
 *   POST   /uploads/:uploadId/complete                   → {blob}
 *   DELETE /uploads/:uploadId                            → 취소
 *
 * 완료한 blob 은 여러 파일 커밋(POST /repos/:id/files/commit)이나 변경 제안에 hash 로 담는다.
 * 한 요청 본문이 프록시 한도(Cloudflare 100MB)를 넘지 않으므로, 한 파일 크기는 LISTUP_MAX_UPLOAD_MB 만 따른다.
 *
 * 편집 권한이 없는 사람(열람자)은 제안용으로만 올리므로, 반영되지 않는 업로드로 디스크를 채우지 못하게
 * 하루 업로드 총량(LISTUP_MAX_STAGING_MB_PER_DAY)을 만들 때·조각마다·완료할 때 본다(services/staging.ts).
 * 편집자는 어차피 직접 커밋할 수 있어 세지 않는다.
 *
 * complete 는 같은 사용자가 10분 안에 다시 부르면 같은 결과(201)를 준다 — 응답이 끊겨 앱이 다시 물을 때
 * 세션은 이미 지워져 있어, 그대로면 404 가 나 다 올린 파일을 처음부터 다시 보내야 한다.
 */

interface SessionRow {
  id: string;
  repo_id: string;
  user_id: string;
  name: string;
  size: number;
  received: number;
}

/** 서버가 받는 조각의 최대 크기 — 앱이 쓰는 크기보다 넉넉히. */
const MAX_CHUNK_BYTES = UPLOAD_CHUNK_BYTES * 2;
/** 한 사람이 열어 둘 수 있는 세션 수 — 앱이 기기에 기억하는 수(app/src/lib/upload-sessions.ts)와 같다. */
export const MAX_OPEN_SESSIONS = 200;
/** 이만큼 쉰 세션은 새 세션에 자리를 내준다. */
const SESSION_IDLE_MS = 60 * 60 * 1000;
/** 완료 결과를 기억하는 시간. 앱이 complete 를 다시 부르는 창(5분)보다 넉넉히. */
export const COMPLETE_CACHE_MS = 10 * 60 * 1000;

function toSession(row: SessionRow): UploadSession {
  return {
    id: row.id,
    repoId: row.repo_id,
    name: row.name,
    size: row.size,
    received: row.received,
    chunkSize: UPLOAD_CHUNK_BYTES,
  };
}

export async function registerUploadRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db, blobs, config } = ctx;

  // 조각은 원시 바이트로 받는다 — 스트림을 그대로 넘겨 라우트에서 크기를 센다.
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

  /**
   * 세션마다 한 요청씩만 — 같은 세션에 조각이 동시에 오면 파일이 섞인다. `bytes` 는 지금 받는 조각의 크기로, 받는 중인
   * 조각은 아직 `received` 에 없으므로 여러 세션에 한꺼번에 보내 하루 한도를 넘기지 못하게 같이 센다.
   */
  const busy = new Map<string, { userId: string; bytes: number }>();
  const incomingBytes = (userId: string) => {
    let total = 0;
    for (const entry of busy.values()) if (entry.userId === userId) total += entry.bytes;
    return total;
  };

  /**
   * 열린 세션이 꽉 찼으면 가장 오래 쉰 것 하나를 끝내고 그 id 를 돌려준다(파일은 부른 쪽이 지운다). 쉬는 것이 없으면 409.
   */
  function makeRoomForSession(userId: string, now: number): string | null {
    const open = db
      .prepare<[string], { c: number }>(`SELECT COUNT(*) AS c FROM upload_sessions WHERE user_id = ?`)
      .get(userId)!.c;
    if (open < MAX_OPEN_SESSIONS) return null;
    const idle = db
      .prepare<[string, number], { id: string }>(
        `SELECT id FROM upload_sessions WHERE user_id = ? AND updated_at < ? ORDER BY updated_at`,
      )
      .all(userId, now - SESSION_IDLE_MS)
      .find(({ id }) => !busy.has(id));
    if (!idle) {
      throw conflict(
        `한꺼번에 올리는 파일이 너무 많습니다(최대 ${MAX_OPEN_SESSIONS}개). 진행 중인 올리기가 끝난 뒤 다시 해 주세요.`,
      );
    }
    db.prepare(`DELETE FROM upload_sessions WHERE id = ?`).run(idle.id);
    return idle.id;
  }

  /** 내 세션을 찾고, 그 저장소에 아직 접근할 수 있는지 본다. 아니면 404. */
  function requireSession(req: FastifyRequest): { row: SessionRow; role: ReturnType<typeof requireAccess>['role'] } {
    const user = requireUser(req);
    const { uploadId } = req.params as { uploadId: string };
    const row = db
      .prepare<[string, string], SessionRow>(`SELECT * FROM upload_sessions WHERE id = ? AND user_id = ?`)
      .get(uploadId, user.id);
    if (!row) throw notFound('올리기 세션을 찾을 수 없습니다.');
    const { role } = requireAccess(db, row.repo_id, user.id, 'viewer');
    return { row, role };
  }

  app.post('/repos/:repoId/uploads', async (req, reply) => {
    const user = requireUser(req);
    const { repoId } = req.params as { repoId: string };
    const { role } = requireAccess(db, repoId, user.id, 'viewer');
    const input = body(req);
    const name = baseName(requiredString(input, 'name', { max: 255, label: '파일 이름' }));
    const size = input.size;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
      throw badRequest('파일 크기가 올바르지 않습니다.');
    }
    if (size > config.maxUploadBytes) {
      throw tooLarge(`파일이 너무 큽니다. 최대 ${Math.floor(config.maxUploadBytes / 1024 / 1024)}MB.`);
    }
    await blobs.assertRoom(size);

    const now = Date.now();
    if (!hasRole(role, 'editor') && stagedBytes(db, user.id, now) + size > config.maxStagingBytesPerDay) {
      throw stagingQuotaError(config);
    }
    const dropped = makeRoomForSession(user.id, now);
    const row: SessionRow = { id: newId('up'), repo_id: repoId, user_id: user.id, name, size, received: 0 };
    db.prepare(
      `INSERT INTO upload_sessions (id, repo_id, user_id, name, size, received, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(row.id, repoId, user.id, name, size, now, now);
    // 행을 먼저 쓴다 — 동시에 연 요청들이 서로의 세션을 세게(위의 수 제한).
    try {
      if (dropped) await blobs.removeSession(dropped);
      await blobs.createSession(row.id);
    } catch (err) {
      db.prepare(`DELETE FROM upload_sessions WHERE id = ?`).run(row.id);
      throw err;
    }
    return reply.code(201).send({ upload: toSession(row) });
  });

  app.get('/uploads/:uploadId', async (req) => ({ upload: toSession(requireSession(req).row) }));

  /** 지금 쓰는 세션이라고 적는다 — 오래 쉬다 이어 보내는 세션을 받는 도중에 GC 가 멈춘 것으로 보고 치우지 않게. */
  const touch = (id: string) => db.prepare(`UPDATE upload_sessions SET updated_at = ? WHERE id = ?`).run(Date.now(), id);

  /** 최근에 끝낸 세션의 결과(uploadId → …). 세션 행은 지워졌으므로 누가 어느 저장소에 올렸는지 같이 둔다. */
  const recentlyCompleted = new Map<string, { userId: string; repoId: string; blob: UploadedBlob; at: number }>();
  const pruneCompleted = (now: number) => {
    for (const [id, entry] of recentlyCompleted) {
      if (now - entry.at >= COMPLETE_CACHE_MS) recentlyCompleted.delete(id);
    }
  };

  app.put('/uploads/:uploadId', async (req) => {
    const { row, role } = requireSession(req);
    const stream = req.body as NodeJS.ReadableStream | undefined;
    const drain = () => (stream as { resume?: () => void } | undefined)?.resume?.();
    if (!req.headers['content-type']?.startsWith('application/octet-stream') || !stream) {
      drain();
      throw badRequest('조각은 application/octet-stream 으로 보내야 합니다.');
    }
    const offset = Number((req.query as { offset?: string }).offset);
    if (!Number.isSafeInteger(offset) || offset !== row.received) {
      drain();
      // 끊긴 뒤 다시 보낼 때 어디서부터 보내야 하는지 알려준다.
      throw conflict('받은 위치와 다른 곳에서 보냈습니다.', { received: row.received });
    }
    const remaining = row.size - row.received;
    if (busy.has(row.id)) {
      drain();
      throw conflict('이 세션에 다른 조각을 받는 중입니다.', { received: row.received });
    }
    const maxBytes = Math.min(MAX_CHUNK_BYTES, remaining);
    const declared = Number(req.headers['content-length']);
    const incoming = Number.isSafeInteger(declared) ? Math.min(declared, maxBytes) : maxBytes;
    if (
      !hasRole(role, 'editor') &&
      stagedBytes(db, row.user_id, Date.now()) + incomingBytes(row.user_id) + incoming > config.maxStagingBytesPerDay
    ) {
      drain();
      throw stagingQuotaError(config);
    }
    busy.set(row.id, { userId: row.user_id, bytes: incoming });
    try {
      touch(row.id);
      const received = await blobs.appendChunk(
        row.id,
        offset,
        stream as unknown as import('node:stream').Readable,
        maxBytes,
      );
      if (received === offset && remaining > 0) throw badRequest('빈 조각입니다.');
      db.prepare(`UPDATE upload_sessions SET received = ?, updated_at = ? WHERE id = ?`).run(received, Date.now(), row.id);
      return { upload: toSession({ ...row, received }) };
    } finally {
      busy.delete(row.id);
    }
  });

  app.post('/uploads/:uploadId/complete', async (req, reply) => {
    const user = requireUser(req);
    // 이미 끝낸 세션이면 같은 결과. 다른 사용자면 모르는 척(아래 requireSession 이 404), 그사이 저장소에서
    // 빠졌거나 저장소가 지워졌으면 requireAccess 가 막는다.
    pruneCompleted(Date.now());
    const { uploadId } = req.params as { uploadId: string };
    const hit = recentlyCompleted.get(uploadId);
    if (hit && hit.userId === user.id) {
      requireAccess(db, hit.repoId, user.id, 'viewer');
      return reply.code(201).send({ blob: hit.blob });
    }
    const { row } = requireSession(req);
    if (row.received !== row.size) {
      throw conflict('아직 다 받지 못했습니다.', { received: row.received, size: row.size });
    }
    if (busy.has(row.id)) throw conflict('이 세션에 조각을 받는 중입니다.', { received: row.received });
    busy.set(row.id, { userId: user.id, bytes: 0 });
    try {
      touch(row.id);
      const stored = await blobs.completeSession(row.id, row.size).catch(async (err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err;
        // 파일을 자리로 옮긴 직후 서버가 꺼져 기록만 남은 세션 — 다시 불러도 늘 실패하므로 끝내고, 앱이 새로 올리게 404.
        db.prepare(`DELETE FROM upload_sessions WHERE id = ?`).run(row.id);
        await blobs.removeSession(row.id);
        throw notFound('올리기 세션을 찾을 수 없습니다.');
      });
      const mimeType = row.name ? mimeForPath(row.name) : DEFAULT_MIME;
      const now = Date.now();
      try {
        recordBlob(ctx, stored, () => {
          // 해시를 구하는 동안 저장소에서 빠졌을 수 있다.
          const { role } = requireAccess(db, row.repo_id, user.id, 'viewer');
          const already = db
            .prepare<[string, string], { ok: number }>(`SELECT 1 AS ok FROM repo_blobs WHERE repo_id = ? AND hash = ?`)
            .get(row.repo_id, stored.hash);
          // 같은 내용을 같은 저장소에 다시 올린 것은 새로 저장되지 않으므로 세지 않는다.
          if (
            !already &&
            !hasRole(role, 'editor') &&
            stagedBytes(db, user.id, now, row.id) + stored.size > config.maxStagingBytesPerDay
          ) {
            throw stagingQuotaError(config);
          }
          insertBlobRows(db, stored, { repoId: row.repo_id, userId: user.id, mimeType, now });
          db.prepare(`DELETE FROM upload_sessions WHERE id = ?`).run(row.id);
        });
      } catch (err) {
        // 거절(한도·권한)이면 다시 불러도 같으므로 세션을 끝낸다. 디스크·DB 오류면 세션을 그대로 두어 앱이 complete 를
        // 다시 부를 수 있게 한다 — 끝내면 다 올린 파일을 처음부터 다시 보내야 한다.
        if (err instanceof ApiError) {
          db.prepare(`DELETE FROM upload_sessions WHERE id = ?`).run(row.id);
          await blobs.removeSession(row.id);
        }
        throw err;
      }
      const blob: UploadedBlob = { hash: stored.hash, size: stored.size, mimeType, name: row.name };
      // 기록까지 된 것만 기억한다 — 한도 초과로 기록이 실패한 결과를 다시 주면 없는 blob 을 가리킨다.
      pruneCompleted(now);
      recentlyCompleted.set(row.id, { userId: user.id, repoId: row.repo_id, blob, at: now });
      // 같은 내용이 이미 있었으면 세션 파일이 남아 있다. 못 지워도 끝난 것이고, GC 가 기록 없는 세션 파일을 치운다.
      await blobs.removeSession(row.id).catch(() => {});
      return reply.code(201).send({ blob });
    } finally {
      busy.delete(row.id);
    }
  });

  app.delete('/uploads/:uploadId', async (req) => {
    const { row } = requireSession(req);
    if (busy.has(row.id)) throw conflict('이 세션에 조각을 받는 중입니다.', { received: row.received });
    db.prepare(`DELETE FROM upload_sessions WHERE id = ?`).run(row.id);
    await blobs.removeSession(row.id);
    return { ok: true };
  });
}
