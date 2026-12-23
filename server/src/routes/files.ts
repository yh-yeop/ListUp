import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  MAX_COMMIT_MESSAGE_LENGTH,
  MAX_FILES_PER_REPO,
  MAX_NAME_LENGTH,
  MAX_PATH_LENGTH,
  MAX_PATH_SEGMENTS,
  baseName,
  normalizeDirPath,
  normalizePath,
} from '@listup/shared';
import type { AppContext } from '../context.ts';
import { addVary } from '../lib/compress.ts';
import { badRequest, conflict, notFound } from '../lib/errors.ts';
import { DEFAULT_MIME, isInlineSafe, mimeForPath } from '../lib/mime.ts';
import { body, optionalString, queryString, requireUser, requiredString } from '../lib/request.ts';
import { insertBlobRows, recordBlob } from '../services/blobs.ts';
import { assertRepoLimits, repoSize } from '../services/limits.ts';
import { blobBelongsToRepo } from '../services/proposals.ts';
import { getRepoRow, requireAccess } from '../services/repos.ts';
import { stagedBytes, stagingQuotaError } from '../services/staging.ts';
import {
  PathIndex,
  listTree,
  readEntry,
  readManifest,
  snapshotBelongsTo,
  writeSnapshot,
} from '../services/snapshots.ts';

/** 파일명에 따옴표/개행이 들어가도 안전한 Content-Disposition 을 만든다. */
export function contentDisposition(fileName: string, inline: boolean): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  // RFC 8187 의 attr-char 에는 `'()*` 가 없는데 encodeURIComponent 는 이들을 남겨 두므로 따로 인코딩한다.
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** 새 경로가 기존 파일/폴더와 이름 공간이 겹치면(파일 "a" 와 폴더 "a/") 409 를 던진다. */
function assertNoPathConflict(index: PathIndex, filePath: string): void {
  const clash = index.conflictOf(filePath);
  if (clash === null) return;
  throw conflict(
    clash.startsWith(`${filePath}/`)
      ? `같은 이름의 폴더가 이미 있습니다: ${filePath}`
      : `상위 경로에 파일이 있습니다: ${clash}`,
    // 제안의 이름 충돌과 같은 모양 — 넣으려던 쪽 경로.
    { conflicts: [filePath] },
  );
}

/**
 * 여러 파일 커밋의 JSON 본문 한도 — 서버 전체 기본(1MB, app.ts)으로는 경로가 긴 파일 수천 개를 한 번에 못 담는다.
 * 앱의 폴더 지우기·되돌리기·폴더 올리기가 변경 수천 개를 커밋 하나로 보낸다. 변경 수 상한(MAX_FILES_PER_REPO)과 경로 길이
 * 상한(한글이면 글자당 3바이트) + 해시 두 개·키 이름만큼으로 잡는다(≈ 9MB).
 */
const COMMIT_BODY_LIMIT = MAX_FILES_PER_REPO * (MAX_PATH_LENGTH * 3 + 256);

/** 요청에서 경로 파라미터를 읽고 정규화한다. */
function requirePathParam(req: FastifyRequest, key = 'path'): string {
  const raw = queryString(req, key);
  if (raw === undefined) throw badRequest('경로가 필요합니다.');
  const normalized = normalizePath(raw);
  if (!normalized) throw badRequest('경로가 올바르지 않습니다.');
  return normalized;
}

export async function registerFileRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db, blobs, config } = ctx;

  /** 디렉터리 목록. `snapshot` 을 주면 과거 시점을, `recursive=1` 이면 하위 폴더의 파일까지 모두. */
  app.get('/repos/:repoId/files', async (req, reply) => {
    const user = requireUser(req);
    const { repoId } = req.params as { repoId: string };
    const { repo } = requireAccess(db, repoId, user.id, 'viewer');

    const dirPath = normalizeDirPath(queryString(req, 'path'));
    if (dirPath === null) throw badRequest('경로가 올바르지 않습니다.');

    const requested = queryString(req, 'snapshot');
    let snapshotId = repo.head_snapshot_id;
    if (requested) {
      if (!snapshotBelongsTo(db, requested, repoId)) throw notFound('스냅샷을 찾을 수 없습니다.');
      snapshotId = requested;
    }

    const recursive = queryString(req, 'recursive') === '1';
    // 스냅샷은 바뀌지 않으므로 같은 스냅샷·폴더면 목록도 같다. 바뀐 것이 없으면 목록을 만들지도 보내지도 않는다 —
    // 파일이 수천 개인 저장소의 전체 목록은 1MB 남짓인데 앱은 화면을 열 때마다 받는다.
    const tag = listingTag(snapshotId, dirPath, recursive);
    // 압축 여부로 바이트가 달라질 수 있어(lib/compress.ts) 약한 태그다.
    const cacheable = () => reply.header('ETag', `W/"${tag}"`).header('Cache-Control', 'private, no-cache');
    if (etagMatches(req.headers['if-none-match'], tag)) {
      // 304 도 200 과 같은 Vary 를 준다 — 브라우저가 저장해 둔 응답의 헤더를 이것으로 갈아 끼운다.
      addVary(reply);
      return cacheable().code(304).send();
    }
    const tree = listTree(db, snapshotId, dirPath, { recursive });
    cacheable();
    return { tree };
  });

  /**
   * 파일 업로드 = 직접 커밋. 경로는 쿼리스트링으로 받아서
   * multipart 파트 순서에 의존하지 않게 한다.
   */
  app.post('/repos/:repoId/files', async (req, reply) => {
    const user = requireUser(req);
    const { repoId } = req.params as { repoId: string };
    requireAccess(db, repoId, user.id, 'editor');

    await blobs.assertRoom(Number(req.headers['content-length']) || 0);
    const part = await req.file();
    if (!part) throw badRequest('업로드할 파일이 없습니다.');

    // 경로를 안 주면 업로드된 파일명을 그대로 쓴다.
    const rawPath = queryString(req, 'path') ?? part.filename ?? '';
    const filePath = normalizePath(rawPath);
    if (!filePath) {
      // 스트림을 소비하지 않으면 연결이 멈춘다.
      part.file.resume();
      throw badRequest('저장할 경로가 올바르지 않습니다.');
    }

    const stored = await blobs.writeStream(part.file, config.maxUploadBytes);
    const now = Date.now();
    const mimeType = mimeForPath(filePath);

    const commit = () => {
      // 스트림을 받는 동안 다른 커밋이 끼어들거나 권한이 바뀔 수 있으므로 head 와 권한은 트랜잭션 안에서 다시 읽는다.
      // (받기 전에 읽은 값을 쓰면 그 사이 커밋된 파일이 새 스냅샷에서 빠진다)
      const head = requireAccess(db, repoId, user.id, 'editor').repo.head_snapshot_id;

      // 이 저장소로 올라온 blob 으로 기록해 두면 나중에 제안에도 담을 수 있다.
      insertBlobRows(db, stored, { repoId, userId: user.id, mimeType, now });

      const manifest = readManifest(db, head);
      const existing = manifest.get(filePath);
      if (!existing) assertNoPathConflict(new PathIndex(manifest), filePath);
      if (existing && existing.blob_hash === stored.hash) {
        // 내용이 같으면 새 스냅샷을 만들지 않는다.
        return { snapshotId: head, unchanged: true };
      }

      const before = repoSize(manifest);
      manifest.set(filePath, {
        path: filePath,
        blob_hash: stored.hash,
        size: stored.size,
        mime_type: mimeType,
        updated_at: now,
      });
      assertRepoLimits(config, before, repoSize(manifest));

      const snapshotId = writeSnapshot(db, {
        repoId,
        parentId: head,
        authorId: user.id,
        message: `${existing ? '수정' : '추가'}: ${filePath}`,
        manifest,
        now,
      });
      return { snapshotId, unchanged: false };
    };
    let result: ReturnType<typeof commit>;
    try {
      result = recordBlob(ctx, stored, commit);
    } finally {
      await blobs.discard(stored);
    }

    return reply.code(201).send({
      file: {
        path: filePath,
        name: baseName(filePath),
        blobHash: stored.hash,
        size: stored.size,
        mimeType,
        updatedAt: now,
      },
      snapshotId: result.snapshotId,
      unchanged: result.unchanged,
    });
  });

  /**
   * 여러 파일을 커밋 하나로 — 먼저 올린 blob(나눠 올리기 결과 등)을 경로와 묶어 한 번에 반영한다.
   * 폴더를 올릴 때 파일마다 스냅샷이 생기지 않게 한다. blobHash 가 null 이면 삭제.
   * 내용이 같은 파일은 건너뛰고, 바뀐 것이 하나도 없으면 스냅샷을 만들지 않는다.
   */
  app.post('/repos/:repoId/files/commit', { bodyLimit: COMMIT_BODY_LIMIT }, async (req, reply) => {
    const user = requireUser(req);
    const { repoId } = req.params as { repoId: string };
    requireAccess(db, repoId, user.id, 'editor');
    const input = body(req);
    const message = optionalString(input, 'message', { max: MAX_COMMIT_MESSAGE_LENGTH, label: '설명' });

    const rawChanges = input.changes;
    if (!Array.isArray(rawChanges) || rawChanges.length === 0) throw badRequest('반영할 파일이 없습니다.');
    if (rawChanges.length > MAX_FILES_PER_REPO) {
      throw badRequest(`한 번에 최대 ${MAX_FILES_PER_REPO}개까지 반영할 수 있습니다.`);
    }
    const changes = new Map<string, string | null>();
    /**
     * `expect` — 그 경로의 지금 내용이 이 해시일 때만(null 이면 그 경로에 파일이 없을 때만) 반영한다(API_LEVEL 7).
     * 옛 목록을 보고 만든 커밋(여러 개 옮기기·지우기)이 그 사이 다른 사람이 올린 새 버전을 옛 내용으로 되돌리거나,
     * 옮길 자리에 생긴 파일을 조용히 덮어쓰지 않게. 없으면 예전처럼 따지지 않는다.
     */
    const expected = new Map<string, string | null>();
    const isHash = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
    for (const raw of rawChanges) {
      const item = (raw ?? {}) as { path?: unknown; blobHash?: unknown; expect?: unknown };
      const filePath = typeof item.path === 'string' ? normalizePath(item.path) : null;
      if (!filePath) throw badRequest('경로가 올바르지 않습니다.');
      if (changes.has(filePath)) throw badRequest(`같은 경로가 두 번 들어 있습니다: ${filePath}`);
      if (item.blobHash !== null && !isHash(item.blobHash)) {
        throw badRequest(`파일 내용이 올바르지 않습니다: ${filePath}`);
      }
      if (item.expect !== undefined) {
        if (item.expect !== null && !isHash(item.expect)) throw badRequest(`expect 가 올바르지 않습니다: ${filePath}`);
        expected.set(filePath, item.expect);
      }
      changes.set(filePath, item.blobHash);
    }

    const result = db.transaction(() => {
      const head = getRepoRow(db, repoId)!.head_snapshot_id;
      const manifest = readManifest(db, head);
      const before = repoSize(manifest);
      const now = Date.now();
      const counts = { added: 0, updated: 0, deleted: 0 };
      const added: string[] = [];
      const blobSize = db.prepare<[string], { size: number }>(`SELECT size FROM blobs WHERE hash = ?`);

      const stale = [...expected].filter(([filePath, want]) => (manifest.get(filePath)?.blob_hash ?? null) !== want);
      if (stale.length > 0) {
        throw conflict('목록을 본 뒤 다른 사람이 바꾼 파일이 있어 반영하지 않았습니다. 목록을 새로 고친 뒤 다시 해 주세요.', {
          stale: stale.map(([filePath]) => filePath),
        });
      }

      for (const [filePath, hash] of changes) {
        const existing = manifest.get(filePath);
        if (hash === null) {
          if (!existing) throw badRequest(`없는 파일은 지울 수 없습니다: ${filePath}`);
          manifest.delete(filePath);
          counts.deleted += 1;
          continue;
        }
        const blob = blobSize.get(hash);
        // 이 저장소에 올렸거나 이 저장소 이력에 있던 blob 만 — 해시만 알아내 남의 파일을 가져오지 못하게.
        if (!blob || !blobBelongsToRepo(db, repoId, hash)) {
          throw badRequest(`이 저장소에 올리지 않은 파일입니다: ${filePath}`);
        }
        if (existing?.blob_hash === hash) continue;
        manifest.set(filePath, {
          path: filePath,
          blob_hash: hash,
          size: blob.size,
          mime_type: mimeForPath(filePath),
          updated_at: now,
        });
        if (existing) counts.updated += 1;
        else {
          counts.added += 1;
          added.push(filePath);
        }
      }

      // 새 파일끼리도, 기존 파일·폴더와도 이름이 겹치면 안 된다 (manifest 에 새 파일이 이미 들어 있다).
      if (added.length > 0) {
        const index = new PathIndex(manifest);
        for (const filePath of added) assertNoPathConflict(index, filePath);
      }
      assertRepoLimits(config, before, repoSize(manifest));

      const total = counts.added + counts.updated + counts.deleted;
      if (total === 0) return { snapshotId: head, unchanged: true, ...counts };

      const summary = [
        counts.added ? `추가 ${counts.added}` : '',
        counts.updated ? `수정 ${counts.updated}` : '',
        counts.deleted ? `삭제 ${counts.deleted}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const snapshotId = writeSnapshot(db, {
        repoId,
        parentId: head,
        authorId: user.id,
        message: message || (total === 1 ? `${summary}: ${[...changes.keys()][0]}` : `여러 파일 — ${summary}`),
        manifest,
        now,
      });
      return { snapshotId, unchanged: false, ...counts };
    }).immediate();

    return reply.code(result.unchanged ? 200 : 201).send(result);
  });

  /**
   * 파일 또는 폴더 삭제. 폴더면 아래 전체가 지워진다.
   * blob 자체는 다른 스냅샷/저장소가 참조할 수 있으므로 남겨둔다.
   */
  app.delete('/repos/:repoId/files', async (req) => {
    const user = requireUser(req);
    const { repoId } = req.params as { repoId: string };
    requireAccess(db, repoId, user.id, 'editor');
    const target = requirePathParam(req);

    const result = db.transaction(() => {
      // 권한 검사 뒤에 다른 커밋이 끼어들 수 있으므로 head 는 트랜잭션 안에서 다시 읽는다.
      const head = getRepoRow(db, repoId)!.head_snapshot_id;
      const manifest = readManifest(db, head);
      const removed: string[] = [];
      const prefix = `${target}/`;
      for (const path of [...manifest.keys()]) {
        if (path === target || path.startsWith(prefix)) {
          manifest.delete(path);
          removed.push(path);
        }
      }
      if (removed.length === 0) throw notFound('해당 경로에 파일이 없습니다.');

      const message =
        removed.length === 1 ? `삭제: ${removed[0]}` : `삭제: ${target}/ (${removed.length}개)`;
      const snapshotId = writeSnapshot(db, {
        repoId,
        parentId: head,
        authorId: user.id,
        message,
        manifest,
      });
      return { removed, snapshotId };
    }).immediate();

    return result;
  });

  /** 파일/폴더 이름 변경·이동. */
  app.post('/repos/:repoId/files/move', async (req) => {
    const user = requireUser(req);
    const { repoId } = req.params as { repoId: string };
    requireAccess(db, repoId, user.id, 'editor');
    const input = body(req);

    const fromRaw = requiredString(input, 'from', { max: 512, label: '원본 경로' });
    const toRaw = requiredString(input, 'to', { max: 512, label: '새 경로' });
    const from = normalizePath(fromRaw);
    const to = normalizePath(toRaw);
    if (!from || !to) throw badRequest('경로가 올바르지 않습니다.');
    if (from === to) throw badRequest('경로가 같습니다.');
    if (to.startsWith(`${from}/`)) throw badRequest('폴더를 자기 자신 아래로 옮길 수 없습니다.');

    const result = db.transaction(() => {
      const head = getRepoRow(db, repoId)!.head_snapshot_id;
      const manifest = readManifest(db, head);
      const now = Date.now();
      const prefix = `${from}/`;
      const moves: { from: string; to: string }[] = [];

      for (const path of manifest.keys()) {
        if (path === from) moves.push({ from: path, to });
        else if (path.startsWith(prefix)) moves.push({ from: path, to: `${to}/${path.slice(prefix.length)}` });
      }
      if (moves.length === 0) throw notFound('해당 경로에 파일이 없습니다.');

      // 이동으로 사라지는 원본 경로는 빼고, 남는 항목과 새 경로가 겹치는지 본다.
      const remaining = new Map(manifest);
      for (const move of moves) remaining.delete(move.from);
      const index = new PathIndex(remaining);
      for (const move of moves) {
        // 폴더를 옮기면 그 아래 경로도 함께 길어진다. 한도를 넘긴 채 저장하면 그 파일은 받기·지우기·이름 바꾸기가
        // 모두 400(normalizePath) 이 되어 목록에만 남는다.
        if (move.to.length > MAX_PATH_LENGTH || move.to.split('/').length > MAX_PATH_SEGMENTS) {
          throw badRequest(`옮기면 경로가 너무 길거나 깊어집니다: ${move.to}`);
        }
        if (remaining.has(move.to)) {
          throw conflict(`이미 존재하는 경로입니다: ${move.to}`, { conflicts: [move.to] });
        }
        assertNoPathConflict(index, move.to);
      }

      // 옛 경로를 모두 뺀 다음에 새 경로를 넣는다. 하나씩 빼고 넣으면, 새 경로가 아직 옮기지 않은 파일의 옛 경로와
      // 같을 때(`a/a` → `a`: `a/a/a/x` 의 새 자리가 `a/a/x`) 그 파일을 덮어써 잃는다.
      const moved = moves.map((move) => ({ to: move.to, entry: manifest.get(move.from)! }));
      for (const move of moves) manifest.delete(move.from);
      for (const { to: movedTo, entry } of moved) {
        manifest.set(movedTo, {
          ...entry,
          path: movedTo,
          mime_type: mimeForPath(movedTo),
          updated_at: now,
        });
      }

      const snapshotId = writeSnapshot(db, {
        repoId,
        parentId: head,
        authorId: user.id,
        message: `이동: ${from} → ${to}`,
        manifest,
        now,
      });
      return { moved: moves.length, snapshotId };
    }).immediate();

    return result;
  });

  /** 파일 내려받기. `snapshot` 으로 과거 버전도 받을 수 있다. */
  app.get('/repos/:repoId/raw', async (req, reply) => {
    const user = requireUser(req);
    const { repoId } = req.params as { repoId: string };
    const { repo } = requireAccess(db, repoId, user.id, 'viewer');
    const filePath = requirePathParam(req);

    const requested = queryString(req, 'snapshot');
    let snapshotId = repo.head_snapshot_id;
    if (requested) {
      if (!snapshotBelongsTo(db, requested, repoId)) throw notFound('스냅샷을 찾을 수 없습니다.');
      snapshotId = requested;
    }
    if (!snapshotId) throw notFound('파일을 찾을 수 없습니다.');

    const entry = readEntry(db, snapshotId, filePath);
    if (!entry) throw notFound('파일을 찾을 수 없습니다.');

    return sendBlob(reply, ctx, entry.blob_hash, {
      fileName: baseName(entry.path),
      mimeType: entry.mime_type,
      size: entry.size,
      inline: queryString(req, 'inline') === '1',
      // 스냅샷을 지정한 URL 은 내용이 고정이지만, head 기준 URL 은 같은 경로에 새 파일이 올라올 수 있다.
      cache: requested ? 'immutable' : 'revalidate',
    });
  });

  /**
   * 변경 제안용 blob 업로드. 아직 어느 저장소에도 반영되지 않는다.
   * 제안을 만들 때 여기서 받은 hash 를 참조한다.
   */
  app.post('/repos/:repoId/blobs', async (req, reply) => {
    const user = requireUser(req);
    const { repoId } = req.params as { repoId: string };
    // viewer 도 제안을 올릴 수 있어야 하므로 열람 권한이면 충분하다.
    requireAccess(db, repoId, user.id, 'viewer');

    await blobs.assertRoom(Number(req.headers['content-length']) || 0);
    const part = await req.file();
    if (!part) throw badRequest('업로드할 파일이 없습니다.');

    // 이미 한도를 다 쓴 사용자는 스트림을 받기 전에 거절해 디스크에 아무것도 쓰지 않는다.
    // (여기를 통과해도 아래 트랜잭션에서 다시 검사하므로, 초과분은 업로드 1건 크기로 제한된다)
    if (stagedBytes(db, user.id, Date.now()) >= config.maxStagingBytesPerDay) {
      part.file.resume();
      throw stagingQuotaError(config);
    }

    const fileName = part.filename ?? '';
    const stored = await blobs.writeStream(part.file, config.maxUploadBytes);
    const mimeType = fileName ? mimeForPath(fileName) : DEFAULT_MIME;
    const now = Date.now();

    try {
      recordBlob(ctx, stored, () => {
        // 스트림을 받는 동안 저장소에서 빠졌을 수 있다.
        requireAccess(db, repoId, user.id, 'viewer');
        const already = db
          .prepare<[string, string], { ok: number }>(
            `SELECT 1 AS ok FROM repo_blobs WHERE repo_id = ? AND hash = ?`,
          )
          .get(repoId, stored.hash);
        // 어디에도 반영되지 않는 업로드로 디스크를 채우지 못하게 사용자별 하루 총량을 제한한다.
        // 같은 내용을 같은 저장소에 다시 올리는 것은 새로 저장되지 않으므로 세지 않는다.
        if (!already && stagedBytes(db, user.id, now) + stored.size > config.maxStagingBytesPerDay) throw stagingQuotaError(config);
        insertBlobRows(db, stored, { repoId, userId: user.id, mimeType, now });
      });
    } finally {
      await blobs.discard(stored);
    }

    return reply.code(201).send({
      blob: { hash: stored.hash, size: stored.size, mimeType, name: baseName(fileName) },
    });
  });
}

export interface SendBlobOptions {
  fileName: string;
  mimeType: string;
  size: number;
  inline: boolean;
  /**
   * immutable: URL 이 특정 내용을 고정한다(스냅샷 지정, 제안 파일) — 1년 캐시.
   * revalidate: 같은 URL 의 내용이 바뀔 수 있다(head 기준 경로) — 매번 ETag 로 확인.
   */
  cache: 'immutable' | 'revalidate';
}

/** 폴더 목록의 응답 모양(TreeListing)이나 정렬을 바꾸면 올린다 — 안 올리면 앱이 옛 모양을 계속 쓴다. */
const LISTING_FORMAT = 1;

/** 폴더 목록의 ETag. 경로는 한글일 수 있어 헤더에 그대로 못 넣으므로 해시로. */
function listingTag(snapshotId: string | null, dirPath: string, recursive: boolean): string {
  const key = JSON.stringify([LISTING_FORMAT, snapshotId, dirPath, recursive]);
  return createHash('sha256').update(key).digest('hex').slice(0, 32);
}

/** If-None-Match 에 이 ETag 가 들어 있는지. 약한 태그(W/)와 `*` 도 인정한다. */
function etagMatches(header: string | undefined, value: string): boolean {
  if (!header) return false;
  return header.split(',').some((raw) => {
    const tag = raw.trim().replace(/^W\//, '');
    return tag === '*' || tag === `"${value}"` || tag === value;
  });
}

/**
 * `Range: bytes=…` 한 구간을 [start, end] 로. 없거나 여러 구간이면 null(전체를 보낸다),
 * 만족할 수 없으면 'unsatisfiable'. end 는 포함.
 */
export function parseRange(header: string | undefined, size: number): [number, number] | null | 'unsatisfiable' {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  // 여러 구간(쉼표)이나 모르는 단위는 무시하고 전체를 보낸다 — RFC 9110 이 허용한다.
  if (!match) return null;
  const [, startText, endText] = match;
  if (startText === '' && endText === '') return null;
  // 끝이 시작보다 앞서면(`5-2`) 문법 오류라 무시하고 전체를 보낸다 — RFC 9110 §14.1.1.
  if (startText !== '' && endText !== '' && Number(endText) < Number(startText)) return null;
  let start: number;
  let end: number;
  if (startText === '') {
    // 끝에서 n 바이트
    const suffix = Number(endText);
    if (suffix === 0) return 'unsatisfiable';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startText);
    end = endText === '' ? size - 1 : Math.min(Number(endText), size - 1);
  }
  if (start >= size || start > end) return 'unsatisfiable';
  return [start, end];
}

/** blob 을 스트림으로 내려준다. 파일이 사라졌으면 404. 이어받기(Range) 한 구간을 지원한다. */
export async function sendBlob(
  reply: FastifyReply,
  ctx: AppContext,
  hash: string,
  options: SendBlobOptions,
): Promise<FastifyReply> {
  if (!(await ctx.blobs.has(hash))) throw notFound('파일 데이터를 찾을 수 없습니다.');

  // 콘텐츠 주소라 해시가 곧 ETag 다. 내용이 바뀌면 해시도 바뀐다.
  const etag = `"${hash}"`;
  const cacheControl =
    options.cache === 'immutable' ? 'private, max-age=31536000, immutable' : 'private, no-cache';
  const req = reply.request;

  if (etagMatches(req.headers['if-none-match'], hash)) {
    return reply.code(304).header('ETag', etag).header('Cache-Control', cacheControl).send();
  }

  const inline = options.inline && isInlineSafe(options.mimeType);
  const safeName = options.fileName.slice(0, MAX_NAME_LENGTH * 4) || 'download';

  reply
    .header('Content-Type', options.mimeType || DEFAULT_MIME)
    .header('Content-Disposition', contentDisposition(safeName, inline))
    .header('Cache-Control', cacheControl)
    .header('ETag', etag)
    .header('Accept-Ranges', 'bytes')
    .header('X-Content-Type-Options', 'nosniff');

  // 이어받기. If-Range 가 이 내용(ETag)이 아니면 그사이 파일이 바뀐 것이므로 전체를 보낸다.
  const ifRangeHeader = req.headers['if-range'];
  const ifRange = Array.isArray(ifRangeHeader) ? ifRangeHeader[0] : ifRangeHeader;
  const range = ifRange && !etagMatches(ifRange, hash) ? null : parseRange(req.headers.range, options.size);
  if (range === 'unsatisfiable') {
    return reply.code(416).header('Content-Range', `bytes */${options.size}`).send();
  }
  if (range) {
    const [start, end] = range;
    reply
      .code(206)
      .header('Content-Range', `bytes ${start}-${end}/${options.size}`)
      .header('Content-Length', String(end - start + 1));
    if (req.method === 'HEAD') return reply.send(Readable.from([]));
    return reply.send(ctx.blobs.createReadStream(hash, { start, end }));
  }

  reply.header('Content-Length', String(options.size));
  // HEAD 는 헤더만 필요하다 — 파일 스트림을 열지 않는다.
  // (Fastify 의 자동 HEAD 라우트는 본문이 없으면 Content-Length 를 0 으로 덮어쓰므로 빈 스트림을 준다)
  if (req.method === 'HEAD') return reply.send(Readable.from([]));
  return reply.send(ctx.blobs.createReadStream(hash));
}
