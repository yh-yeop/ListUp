import type { FastifyInstance } from 'fastify';
import { MAX_NOTE_LENGTH } from '@listup/shared';
import type { AppContext } from '../context.ts';
import { notFound } from '../lib/errors.ts';
import { body, requireUser, requiredString } from '../lib/request.ts';
import { addNote, deleteNote, ensureInboxRepo, listNotes } from '../services/inbox.ts';
import { toRepoSummary } from '../services/repos.ts';

/** 내 파일함과 메모 (API_LEVEL 8). 모두 로그인한 본인 것만 다룬다 — 경로에 사용자 id 가 없다. */
export async function registerInboxRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db } = ctx;

  /**
   * 내 파일함을 돌려준다 — 없으면 만든다(201), 있으면 그대로(200). 여러 번 불러도 하나다.
   * GET 이 아닌 이유: 만들 수 있는 요청이라서. 앱은 "나에게 보내기"를 열 때 이것 하나만 부른다.
   */
  app.post('/inbox', async (req, reply) => {
    const user = requireUser(req);
    const { repo, created } = ensureInboxRepo(db, user.id);
    return reply.code(created ? 201 : 200).send({ repo: toRepoSummary(db, repo, 'owner') });
  });

  app.get('/inbox/notes', async (req) => {
    const user = requireUser(req);
    return { notes: listNotes(db, user.id) };
  });

  app.post('/inbox/notes', async (req, reply) => {
    const user = requireUser(req);
    const text = requiredString(body(req), 'body', { max: MAX_NOTE_LENGTH, label: '메모' });
    return reply.code(201).send({ note: addNote(db, user.id, text) });
  });

  app.delete('/inbox/notes/:noteId', async (req) => {
    const user = requireUser(req);
    const { noteId } = req.params as { noteId: string };
    // 남의 메모도 없는 것과 같게 — 있는지조차 알려주지 않는다.
    if (!deleteNote(db, user.id, noteId)) throw notFound('메모를 찾을 수 없습니다.');
    return { ok: true };
  });
}
