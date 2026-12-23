import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
// SDK 가 쓰는 zod 와 같은 인스턴스여야 설명·제약이 tools/list 의 JSON Schema 로 옮겨진다(mcp/package.json 의 zod 는
// 루트에 깔린 버전에 맞춘다 — 다른 버전이 따로 깔리면 검증은 되지만 설명이 빠진다. test/mcp.test.ts 가 본다).
import { z } from 'zod/v4';
import { normalizePath, type HealthResponse, type ProposalDetail } from '@listup/shared';
import { ListUpError, type FileSource, type ListUpClient } from './client.ts';
import { LocalAccess, saveResponse } from './local.ts';

/**
 * MCP 도구 — 열람자도 쓸 수 있는 읽기(휴지통·이름 찾기·폴더 zip 포함)·제안·의견과, 편집자 이상이 쓰는 직접 편집
 * (커밋·이동·삭제)·제안 처리(반영·닫기). 멤버·초대 같은 관리 도구는 아직 없다(TODO.md *MCP 2차*).
 *
 * 무엇을 할 수 있는지는 서버가 그 계정의 역할로 판정한다. 그래서 여기서 역할을 미리 막지 않고, 서버가 준
 * 오류 문장을 그대로 도구 오류로 돌려준다.
 */

/** 나의 제안 목록(`/proposals/mine`)이 생긴 서버 수준. */
const MY_PROPOSALS_API_LEVEL = 5;
/** 휴지통(`/trash`)이 생긴 서버 수준. MCP 가 받는 최소 수준(2)보다 높아 도구에서 따로 본다. */
const TRASH_API_LEVEL = 3;
/** 커밋의 `expect`(지금 내용 확인)가 생긴 서버 수준. 그 아래 서버는 조용히 무시한다. */
const COMMIT_EXPECT_API_LEVEL = 7;
/** 닫는 이유(`reason`)가 생긴 서버 수준. 그 아래 서버는 조용히 버린다. */
const CLOSE_REASON_API_LEVEL = 5;
/** find_files 가 돌려주는 기본·최대 개수 — 목록 전체(최대 5000개)를 맥락에 싣지 않으려고 만든 도구라 작게 둔다. */
const FIND_DEFAULT_LIMIT = 50;
const FIND_MAX_LIMIT = 500;
/** read_file 이 한 번에 돌려주는 기본·최대 바이트. AI 의 맥락을 한 파일이 다 먹지 않게. */
const READ_DEFAULT_BYTES = 200_000;
const READ_MAX_BYTES = 2_000_000;
/** 한 제안의 변경 수 한도 (서버와 같다, docs/API.md 제한값). */
const MAX_PROPOSAL_CHANGES = 200;
/** 한 커밋의 변경 수 — 서버는 5000개까지 받지만 도구 인자로 싣는 양이라 제안과 같게 둔다(폴더째 지우기는 delete_path). */
const MAX_COMMIT_CHANGES = 200;
/** delete_path 가 돌려주는 지운 경로의 최대 개수 — 큰 폴더를 지워도 목록이 맥락을 먹지 않게. */
const MAX_REMOVED_PATHS = 50;
const MAX_COMMENT_LENGTH = 2000;
/** 그림으로 돌려줄 형식 — MCP 클라이언트가 보여 줄 수 있는 것. */
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
/**
 * 이 컴퓨터의 파일을 읽어 올리는 도구 — 올린 내용은 저장소의 다른 사람들도 본다. 클라이언트가 그것을 알고 확인을 물을 수
 * 있게 openWorldHint 를 단다.
 */
const SENDS_LOCAL_FILES: ToolAnnotations = { openWorldHint: true };
/** 있던 것을 바꾸거나 없애는 도구 — 클라이언트가 부르기 전에 확인을 묻게 destructiveHint 를 단다. */
const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
/** 저장소를 직접 바꾸는 도구가 403 을 받았을 때 덧붙이는 말. */
const PROPOSE_INSTEAD = '이 계정의 역할로는 할 수 없습니다. 변경은 propose_changes 로 제안하세요.';

const repoId = z.string().min(1).describe('저장소 id (list_repos 의 id)');
const filePath = z.string().min(1).describe('저장소 안의 파일 경로 (예: 문서/회의록.md)');
const snapshotId = z.string().min(1).optional().describe('과거 시점(스냅샷 id, list_history 의 id). 없으면 지금 내용');
const limit = (max: number) => z.number().int().min(1).max(max).optional().describe(`최대 개수 (1~${max})`);
/** 변경 하나 — propose_changes 와 commit_changes 가 같이 쓴다. 내용은 넷 중 하나로만 준다(resolveChanges 가 본다). */
const changeShape = {
  path: filePath,
  content: z.string().optional().describe('새 내용 (UTF-8 텍스트)'),
  localPath: z.string().optional().describe('올릴 이 컴퓨터의 파일 (절대 경로) — 그림 같은 바이너리도'),
  blobHash: z.string().optional().describe('이 저장소 이력에 있던 내용 (list_file_versions 의 blobHash)'),
};
const timeCursor = {
  before: z.number().int().optional().describe('다음 페이지: 앞 응답 next.before'),
  beforeId: z.string().optional().describe('다음 페이지: 앞 응답 next.beforeId'),
};

export function createMcpServer(
  client: ListUpClient,
  health: HealthResponse,
  version: string,
  local: LocalAccess = new LocalAccess(),
): McpServer {
  const server = new McpServer(
    { name: 'listup', version },
    {
      instructions:
        'ListUp(초대 코드로 참여하는 파일 공유 저장소)을 다룬다. 저장소 내용을 바꾸고 싶으면 먼저 propose_changes 로 ' +
        '변경 제안을 올린다 — 반영은 저장소의 편집자가 검토 후 한다. commit_changes·move_path·delete_path 는 검토 없이 ' +
        '바로 바꾸고 merge_proposal 은 제안을 반영하므로, 사용자가 그렇게 하라고 했을 때만 쓴다(편집자 이상). 할 수 없는 ' +
        '일은 서버가 이 계정의 역할(list_repos 의 role)로 막고 이유를 오류로 돌려준다.',
    },
  );

  // --------------------------------------------------------------------------- 읽기

  server.registerTool(
    'server_info',
    {
      title: '서버·계정 정보',
      description: '연결된 ListUp 서버(이름·버전·기능 수준·업로드 한도)와 이 MCP 가 쓰는 계정을 본다.',
      annotations: READ,
    },
    run(async () => {
      const me = await client.me();
      return json({
        server: {
          url: client.baseUrl,
          serverName: health.serverName ?? null,
          version: health.version,
          apiVersion: health.apiVersion,
          apiLevel: health.apiLevel,
          maxUploadBytes: health.maxUploadBytes,
        },
        account: { id: me.id, loginId: me.email, displayName: me.displayName },
      });
    }),
  );

  server.registerTool(
    'list_repos',
    {
      title: '저장소 목록',
      description: '이 계정이 참여 중인 저장소와 각 저장소에서의 역할(viewer/editor/owner)·파일 수·용량·열린 제안 수.',
      annotations: READ,
    },
    run(async () => json({ repos: await client.listRepos() })),
  );

  server.registerTool(
    'get_repo',
    {
      title: '저장소 요약',
      description: '저장소 하나의 요약 — 설명, 내 역할, 소유자, 파일 수, 용량, 멤버 수, 열린 제안 수.',
      inputSchema: { repoId },
      annotations: READ,
    },
    run(async (args) => json({ repo: await client.getRepo(args.repoId) })),
  );

  server.registerTool(
    'list_files',
    {
      title: '파일 목록',
      description:
        '폴더 안의 하위 폴더와 파일(크기·형식·blobHash·수정 시각). recursive 면 하위 폴더 파일까지 모두 files 에 담는다.',
      inputSchema: {
        repoId,
        path: z.string().optional().describe('폴더 경로. 없거나 빈 값이면 저장소 맨 위'),
        snapshotId,
        recursive: z.boolean().optional().describe('하위 폴더의 파일까지 모두'),
      },
      annotations: READ,
    },
    run(async (args) => json(await client.listFiles(args.repoId, args))),
  );

  server.registerTool(
    'find_files',
    {
      title: '파일 이름 찾기',
      description:
        '이름이나 경로에 query 가 들어간 파일을 하위 폴더까지 찾는다(대소문자 무시, 내용은 찾지 않는다). ' +
        `맞는 것 중 앞 limit 개(기본 ${FIND_DEFAULT_LIMIT})만 돌려주고 전체 수는 total 에 담는다 — 목록 전체를 받는 ` +
        'list_files recursive 보다 가볍다. 서버 1.2 이하에서는 그 폴더 바로 아래만 찾는다(searchedSubfolders: false).',
      inputSchema: {
        repoId,
        query: z.string().trim().min(1).describe('찾을 글자 — 파일 이름·경로의 일부 (예: 회의록, .pdf)'),
        path: z.string().optional().describe('이 폴더 아래에서만 찾는다. 없거나 빈 값이면 저장소 전체'),
        snapshotId,
        limit: limit(FIND_MAX_LIMIT),
      },
      annotations: READ,
    },
    run(async (args) => {
      const listing = await client.listFiles(args.repoId, { path: args.path, snapshotId: args.snapshotId, recursive: true });
      // macOS 에서 올린 한글 이름은 자모가 풀려(NFD) 있을 수 있다 — 맞춰 놓고 견준다.
      const fold = (s: string) => s.normalize('NFC').toLowerCase();
      const needle = fold(args.query);
      const matched = listing.files.filter((f) => fold(f.path).includes(needle));
      const max = args.limit ?? FIND_DEFAULT_LIMIT;
      return json({
        query: args.query,
        total: matched.length,
        truncated: matched.length > max,
        // recursive 를 모르는 옛 서버는 그 폴더 바로 아래만 준다 — 못 찾은 것을 "없다"로 읽지 않게 알린다.
        searchedSubfolders: listing.recursive === true,
        files: matched.slice(0, max),
      });
    }),
  );

  server.registerTool(
    'read_file',
    {
      title: '파일 읽기',
      description:
        '파일 내용을 읽는다. 텍스트는 글로, PNG·JPEG·GIF·WebP 그림은 그림으로 돌려준다. 그 밖의 형식은 크기·형식만 ' +
        '알려 주니 download_file 로 받는다. 긴 파일은 앞부분 maxBytes 만 읽는다. proposalId 를 주면 그 제안에 담긴 ' +
        '(아직 반영되지 않은) 내용을 읽는다.',
      inputSchema: {
        repoId,
        path: filePath,
        snapshotId,
        proposalId: z.string().min(1).optional().describe('제안 id — 그 제안의 내용을 읽는다 (snapshotId 와 함께 줄 수 없다)'),
        maxBytes: z
          .number()
          .int()
          .min(1)
          .max(READ_MAX_BYTES)
          .optional()
          .describe(`앞에서부터 읽을 최대 바이트 (기본 ${READ_DEFAULT_BYTES}, 최대 ${READ_MAX_BYTES})`),
      },
      annotations: READ,
    },
    run(async (args) => {
      const maxBytes = args.maxBytes ?? READ_DEFAULT_BYTES;
      const raw = await client.readRaw(fileSource(args), maxBytes);
      const meta = {
        path: args.path,
        mimeType: raw.mimeType,
        size: raw.totalSize,
        returnedBytes: raw.bytes.length,
        truncated: raw.truncated,
      };
      if (IMAGE_TYPES.has(raw.mimeType) && !raw.truncated && raw.bytes.length > 0) {
        return {
          content: [
            { type: 'text', text: JSON.stringify(meta) },
            { type: 'image', data: Buffer.from(raw.bytes).toString('base64'), mimeType: raw.mimeType },
          ],
        };
      }
      const text = decodeText(raw.bytes);
      if (text === null) {
        return json({ ...meta, returnedBytes: 0, note: '텍스트가 아닌 파일입니다. download_file 로 이 컴퓨터에 받아 보세요.' });
      }
      const head = raw.truncated
        ? `${JSON.stringify(meta)}\n(앞 ${raw.bytes.length}바이트만 — 더 보려면 maxBytes 를 늘리거나 download_file)`
        : JSON.stringify(meta);
      return { content: [{ type: 'text', text: head }, { type: 'text', text }] };
    }),
  );

  server.registerTool(
    'list_history',
    {
      title: '변경 이력',
      description: '저장소의 스냅샷(커밋) 목록, 최근 것부터. next 가 있으면 before·beforeId 로 이어서 받는다.',
      inputSchema: { repoId, limit: limit(100), ...timeCursor },
      annotations: READ,
    },
    run(async (args) => json(await client.history(args.repoId, { limit: args.limit, cursor: cursorOf(args) }))),
  );

  server.registerTool(
    'list_file_versions',
    {
      title: '파일 버전',
      description:
        '파일 하나를 바꾼 시점들, 최근 것부터 (snapshotId·작성자·added/updated/deleted·blobHash). 옛 내용은 그 ' +
        'snapshotId 로 read_file 하고, 되돌리기는 그 blobHash 로 propose_changes 한다.',
      inputSchema: { repoId, path: filePath, limit: limit(100), ...timeCursor },
      annotations: READ,
    },
    run(async (args) =>
      json(await client.fileVersions(args.repoId, args.path, { limit: args.limit, cursor: cursorOf(args) })),
    ),
  );

  server.registerTool(
    'list_trash',
    {
      title: '휴지통',
      description:
        '지워서 지금 저장소에 없는 파일, 최근에 지운 것부터 (경로·지운 사람·시각·blobHash·beforeSnapshotId). ' +
        '지워진 내용은 beforeSnapshotId 를 snapshotId 로 주어 read_file·download_file 하고, 되살리기는 그 path 와 ' +
        'blobHash 로 propose_changes 한다. 지운 뒤 같은 경로에 다시 생긴 파일은 나오지 않는다.',
      inputSchema: { repoId, limit: limit(500) },
      annotations: READ,
    },
    run(async (args) => {
      if (health.apiLevel < TRASH_API_LEVEL) {
        throw new Error(`이 서버(기능 수준 ${health.apiLevel})에는 휴지통이 없습니다. 서버 1.5.0 이상이 필요합니다.`);
      }
      const entries = await client.trash(args.repoId);
      // 서버는 나눠 주지 않고 최근 500개까지 한 번에 준다 — limit 은 맥락을 아끼려고 여기서 자른다.
      const max = args.limit ?? entries.length;
      return json({ total: entries.length, truncated: entries.length > max, entries: entries.slice(0, max) });
    }),
  );

  server.registerTool(
    'list_proposals',
    {
      title: '제안 목록',
      description: '저장소의 변경 제안, 번호 큰 것부터. next 가 있으면 before 로 이어서 받는다.',
      inputSchema: {
        repoId,
        status: z.enum(['open', 'merged', 'closed']).optional().describe('open=검토 중, merged=반영됨, closed=닫힘. 없으면 전부'),
        limit: limit(100),
        before: z.number().int().optional().describe('다음 페이지: 앞 응답 next.before (이 번호보다 작은 것부터)'),
      },
      annotations: READ,
    },
    run(async (args) => json(await client.listProposals(args.repoId, args))),
  );

  server.registerTool(
    'get_proposal',
    {
      title: '제안 상세',
      description:
        '제안 하나 — 바뀌는 파일(op·크기·제안 당시 원본 baseBlobHash), 의견, 지금 반영할 수 있는지(mergeable)와 ' +
        '충돌 경로. 제안 쪽 내용은 read_file 에 proposalId 를 주어 읽는다.',
      inputSchema: { proposalId: z.string().min(1).describe('제안 id (list_proposals 의 id)') },
      annotations: READ,
    },
    run(async (args) => json({ proposal: await client.getProposal(args.proposalId) })),
  );

  server.registerTool(
    'list_my_proposals',
    {
      title: '내 제안',
      description:
        '이 계정이 올린 제안, 저장소를 가로질러 최근에 바뀐 것부터. unseen 은 마지막으로 상세를 본 뒤 반영·닫혔거나 남이 의견을 단 것.',
      inputSchema: { limit: limit(100) },
      annotations: READ,
    },
    run(async (args) => {
      if (health.apiLevel < MY_PROPOSALS_API_LEVEL) {
        throw new Error(`이 서버(기능 수준 ${health.apiLevel})에는 '내 제안' 목록이 없습니다. 서버 1.8.0 이상이 필요합니다.`);
      }
      return json({ proposals: await client.myProposals(args.limit) });
    }),
  );

  // --------------------------------------------------------------------------- 내려받기 (이 컴퓨터에 쓴다)

  server.registerTool(
    'download_file',
    {
      title: '파일 내려받기',
      description:
        '파일을 이 컴퓨터의 localPath(절대 경로)에 저장한다. 이미 있으면 overwrite: true 일 때만 덮어쓴다. ' +
        'proposalId 를 주면 그 제안에 담긴 내용을 받는다.',
      inputSchema: {
        repoId,
        path: filePath,
        snapshotId,
        proposalId: z.string().min(1).optional().describe('제안 id — 그 제안의 내용을 받는다 (snapshotId 와 함께 줄 수 없다)'),
        localPath: z.string().min(1).describe('저장할 절대 경로 (폴더가 없으면 만든다)'),
        overwrite: z.boolean().optional().describe('이미 있는 파일을 덮어쓴다 (기본 false)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    run(async (args) => {
      const target = await local.resolve(args.localPath, 'write');
      const res = await client.openRaw(fileSource(args));
      const size = await saveResponse(res, target, args.overwrite ?? false);
      return json({ saved: path.resolve(args.localPath), size });
    }),
  );

  server.registerTool(
    'download_folder',
    {
      title: '폴더 내려받기 (zip)',
      description:
        '폴더 아래 전체(path 가 없으면 저장소 전체)를 zip 하나로 묶어 이 컴퓨터의 localPath(절대 경로, .zip)에 ' +
        '저장한다. 이미 있으면 overwrite: true 일 때만 덮어쓴다. zip 안 맨 위 폴더는 그 폴더(저장소 전체면 저장소) 이름이다.',
      inputSchema: {
        repoId,
        path: z.string().optional().describe('폴더 경로. 없거나 빈 값이면 저장소 전체'),
        snapshotId,
        localPath: z.string().min(1).describe('저장할 zip 파일의 절대 경로 (폴더가 없으면 만든다)'),
        overwrite: z.boolean().optional().describe('이미 있는 파일을 덮어쓴다 (기본 false)'),
      },
      // 저장소는 읽기만 하지만 이 컴퓨터에 파일을 쓴다 — download_file 과 같게 둔다.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    run(async (args) => {
      const target = await local.resolve(args.localPath, 'write');
      const res = await client.openArchive(args.repoId, { path: args.path, snapshotId: args.snapshotId });
      const size = await saveResponse(res, target, args.overwrite ?? false);
      return json({ saved: path.resolve(args.localPath), size });
    }),
  );

  // --------------------------------------------------------------------------- 제안·의견

  server.registerTool(
    'propose_changes',
    {
      title: '변경 제안',
      description:
        '저장소에 바로 쓰지 않고 변경 제안을 올린다 — 편집자가 검토해 반영한다. 각 변경은 content(UTF-8 글), ' +
        'localPath(이 컴퓨터의 파일, 절대 경로), blobHash(이력에 있던 내용으로 되돌리기), delete: true 중 하나. ' +
        '추가·수정·삭제 판정은 서버가 지금 저장소 상태를 보고 한다. 내용은 나눠 올리기로 먼저 올린다.',
      inputSchema: {
        repoId,
        title: z.string().min(1).max(200).describe('제안 제목'),
        description: z.string().max(5000).optional().describe('무엇을 왜 바꾸는지'),
        changes: z
          .array(
            z.object({
              ...changeShape,
              delete: z.boolean().optional().describe('true 면 이 경로를 지우자는 제안'),
            }),
          )
          .min(1)
          .max(MAX_PROPOSAL_CHANGES)
          .describe(`바꿀 파일들 (최대 ${MAX_PROPOSAL_CHANGES}개)`),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, ...SENDS_LOCAL_FILES },
    },
    run(async (args) => {
      const changes = await resolveChanges(client, local, args.repoId, args.changes);
      const proposal = await client.createProposal(args.repoId, {
        title: args.title,
        description: args.description,
        changes,
      });
      return json({ proposal: proposalSummary(proposal) });
    }),
  );

  server.registerTool(
    'add_comment',
    {
      title: '의견 달기',
      description: '변경 제안에 의견을 단다.',
      inputSchema: {
        proposalId: z.string().min(1).describe('제안 id'),
        body: z.string().trim().min(1).max(MAX_COMMENT_LENGTH).describe(`의견 (${MAX_COMMENT_LENGTH}자까지)`),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    run(async (args) => {
      const comments = await client.addComment(args.proposalId, args.body);
      return json({ comment: comments[comments.length - 1], commentCount: comments.length });
    }),
  );

  server.registerTool(
    'merge_proposal',
    {
      title: '제안 반영',
      description:
        '열린 변경 제안을 저장소에 반영한다(편집자 이상). 제안의 추가·수정·삭제가 스냅샷 하나로 들어가고, 반영한 제안은 ' +
        '다시 열거나 되돌릴 수 없다 — 되돌리려면 이력의 옛 내용으로 다시 고친다. 먼저 get_proposal 과 read_file(proposalId)로 ' +
        '내용을 확인한다. 제안 뒤에 같은 파일이 바뀌었으면 아무것도 반영하지 않고 충돌 경로를 알린다.',
      inputSchema: { proposalId: z.string().min(1).describe('제안 id') },
      annotations: DESTRUCTIVE,
    },
    run(async (args) => {
      const { proposal, snapshotId } = await client.mergeProposal(args.proposalId);
      return json({ proposal: proposalSummary(proposal), snapshotId });
    }),
  );

  server.registerTool(
    'close_proposal',
    {
      title: '제안 닫기',
      description:
        '변경 제안을 반영하지 않고 닫는다(그 제안의 작성자 또는 편집자 이상). reason 은 이 계정의 의견으로 남아 작성자가 본다. ' +
        '이미 닫힌 제안이면 그대로 두고 reason 도 남기지 않는다. 다시 열기는 앱에서 한다.',
      inputSchema: {
        proposalId: z.string().min(1).describe('제안 id'),
        reason: z.string().trim().min(1).max(MAX_COMMENT_LENGTH).optional().describe(`닫는 이유 (${MAX_COMMENT_LENGTH}자까지)`),
      },
      annotations: { ...DESTRUCTIVE, idempotentHint: true },
    },
    run(async (args) => {
      if (args.reason !== undefined && health.apiLevel < CLOSE_REASON_API_LEVEL) {
        throw new Error(
          `이 서버(기능 수준 ${health.apiLevel})는 닫는 이유를 남기지 못합니다(1.8.0 이상). add_comment 로 이유를 남긴 뒤 reason 없이 닫으세요.`,
        );
      }
      return json({ proposal: proposalSummary(await client.closeProposal(args.proposalId, args.reason)) });
    }),
  );

  // --------------------------------------------------------------------------- 직접 편집 (편집자 이상)

  server.registerTool(
    'commit_changes',
    {
      title: '바로 반영 (커밋)',
      description:
        '검토를 거치지 않고 저장소를 바로 바꾼다(편집자 이상) — 여러 파일을 스냅샷 하나로. 각 변경은 content(UTF-8 글), ' +
        'localPath(이 컴퓨터의 파일, 절대 경로), blobHash(이력에 있던 내용으로 되돌리기·되살리기), delete: true 중 하나. ' +
        '이미 있는 파일이면 덮어쓴다 — 읽고 고친 파일에는 expectBlobHash 를 주어 그 사이 남이 올린 새 내용을 지우지 않게 ' +
        '한다. 하나라도 안 되면 아무것도 반영하지 않는다. 옛 내용은 이력에 남는다.',
      inputSchema: {
        repoId,
        message: z.string().trim().max(200).optional().describe('변경 이력에 남을 설명. 없으면 서버가 "수정: 경로" 처럼 적는다'),
        changes: z
          .array(
            z.object({
              ...changeShape,
              delete: z.boolean().optional().describe('true 면 이 파일을 지운다 (폴더는 delete_path)'),
              expectBlobHash: z
                .string()
                .regex(/^[0-9a-f]{64}$/)
                .nullable()
                .optional()
                .describe('그 경로의 지금 내용이 이 blobHash(list_files)일 때만, null 이면 파일이 없을 때만 반영한다 (서버 1.11.0+)'),
            }),
          )
          .min(1)
          .max(MAX_COMMIT_CHANGES)
          .describe(`바꿀 파일들 (최대 ${MAX_COMMIT_CHANGES}개)`),
      },
      annotations: { ...DESTRUCTIVE, ...SENDS_LOCAL_FILES },
    },
    run(async (args) => {
      if (health.apiLevel < COMMIT_EXPECT_API_LEVEL && args.changes.some((c) => c.expectBlobHash !== undefined)) {
        throw new Error(
          `이 서버(기능 수준 ${health.apiLevel})는 expectBlobHash 를 확인하지 않습니다(1.11.0 이상). 지금 내용을 다시 확인한 뒤 빼고 부르세요.`,
        );
      }
      const resolved = await resolveChanges(client, local, args.repoId, args.changes);
      const changes = resolved.map((change, i) => ({ ...change, expect: args.changes[i].expectBlobHash }));
      return json(await client.commitFiles(args.repoId, { message: args.message, changes }));
    }, PROPOSE_INSTEAD),
  );

  server.registerTool(
    'move_path',
    {
      title: '이동·이름 바꾸기',
      description:
        '파일이나 폴더를 옮기거나 이름을 바꾼다(편집자 이상, 검토 없이 바로). to 는 옮겨 넣을 폴더가 아니라 새 전체 경로다 ' +
        '(예: 메모.md → 문서/메모.md). 폴더를 이미 있는 폴더 경로로 옮기면 그 안에 합쳐진다. 옮길 자리에 파일이 있으면 ' +
        '덮어쓰지 않고 멈춘다.',
      inputSchema: {
        repoId,
        from: z.string().min(1).describe('지금 경로 (파일 또는 폴더)'),
        to: z.string().min(1).describe('새 전체 경로'),
      },
      annotations: DESTRUCTIVE,
    },
    run(async (args) => {
      const from = requireRepoPath(args.from);
      const to = requireRepoPath(args.to);
      await assertSafeMove(client, args.repoId, from, to);
      return json({ from, to, ...(await client.moveFiles(args.repoId, from, to)) });
    }, PROPOSE_INSTEAD),
  );

  server.registerTool(
    'delete_path',
    {
      title: '파일·폴더 삭제',
      description:
        '파일을 지운다(편집자 이상, 검토 없이 바로). 폴더면 recursive: true 일 때만 그 아래 전부를 지운다. 지운 파일은 ' +
        'list_trash 에 나오고, 그 path 와 blobHash 로 commit_changes 하면 되살아난다.',
      inputSchema: {
        repoId,
        path: z.string().min(1).describe('지울 파일 또는 폴더의 경로'),
        recursive: z.boolean().optional().describe('폴더 아래 파일을 전부 지운다 (기본 false — 폴더면 멈춘다)'),
      },
      annotations: { ...DESTRUCTIVE, idempotentHint: true },
    },
    run(async (args) => {
      const target = requireRepoPath(args.path);
      if (!args.recursive) {
        // 서버는 파일과 폴더를 가리지 않고 지운다 — 파일인 줄 알고 폴더를 통째로 지우지 않게 먼저 본다.
        const inside = await client.listFiles(args.repoId, { path: target });
        if (inside.files.length + inside.dirs.length > 0) {
          throw new Error(`폴더입니다: ${target} — list_files 로 안을 확인하고, 아래 전부를 지우려면 recursive: true 를 주세요.`);
        }
      }
      const { removed, snapshotId } = await client.deleteFiles(args.repoId, target);
      return json({
        deleted: removed.length,
        paths: removed.slice(0, MAX_REMOVED_PATHS),
        truncated: removed.length > MAX_REMOVED_PATHS,
        snapshotId,
      });
    }, PROPOSE_INSTEAD),
  );

  return server;
}

// ---------------------------------------------------------------------------

interface ChangeArg {
  path: string;
  content?: string;
  localPath?: string;
  blobHash?: string;
  delete?: boolean;
}

/** 도구 인자의 변경들을 서버가 받는 `{path, blobHash}` 로 — 글과 이 컴퓨터 파일은 먼저 올린다. 순서는 그대로. */
async function resolveChanges(
  client: ListUpClient,
  local: LocalAccess,
  repoId: string,
  args: ChangeArg[],
): Promise<{ path: string; blobHash: string | null }[]> {
  // 올리기 전에 전부 검사한다 — 몇 개 올린 뒤 잘못된 항목에서 멈추면 하루 업로드 한도만 쓴다.
  const plans: { change: ChangeArg; kind: 'content' | 'localPath' | 'blobHash' | 'delete'; source: string | null }[] = [];
  for (const [i, change] of args.entries()) {
    const given = (['content', 'localPath', 'blobHash', 'delete'] as const).filter((key) =>
      key === 'delete' ? change.delete === true : change[key] !== undefined,
    );
    if (given.length !== 1) {
      throw new Error(`changes[${i}] (${change.path}): content·localPath·blobHash·delete 중 하나만 주세요.`);
    }
    const source = change.localPath === undefined ? null : await local.resolve(change.localPath, 'read');
    plans.push({ change, kind: given[0], source });
  }
  const changes: { path: string; blobHash: string | null }[] = [];
  for (const { change, kind, source } of plans) {
    const name = path.posix.basename(change.path.replace(/\\/g, '/'));
    let blobHash: string | null;
    if (kind === 'delete') blobHash = null;
    else if (kind === 'blobHash') blobHash = change.blobHash!;
    else if (kind === 'content') blobHash = (await client.uploadBytes(repoId, name, Buffer.from(change.content!, 'utf8'))).hash;
    else blobHash = (await client.uploadFile(repoId, name, source!)).hash;
    changes.push({ path: change.path, blobHash });
  }
  return changes;
}

/** 제안을 만들거나 처리한 뒤 돌려주는 요약 — 의견·원본 해시까지 필요하면 get_proposal. */
function proposalSummary(proposal: ProposalDetail) {
  return {
    id: proposal.id,
    number: proposal.number,
    title: proposal.title,
    status: proposal.status,
    mergeable: proposal.mergeable,
    conflicts: proposal.conflicts,
    changes: proposal.changes.map((c) => ({ path: c.path, op: c.op, size: c.size })),
  };
}

function requireRepoPath(raw: string): string {
  const normalized = normalizePath(raw);
  if (!normalized) throw new Error(`경로가 올바르지 않습니다: ${raw}`);
  return normalized;
}

/**
 * 폴더 이동을 보내기 전에 새 경로들을 미리 본다. 1.12.0 까지의 서버는 두 경우를 막지 않는다.
 *
 * - 새 자리가 함께 옮길 다른 파일의 옛 자리면(`a/a` → `a` 인데 `a/a/a/x` 와 `a/a/x` 가 있음) 한쪽이 덮여 사라진다.
 *   다른 이름을 거쳐 두 번에 옮기면 겹치지 않는다.
 * - 옮긴 뒤 경로가 한도(길이·깊이)를 넘으면 그 파일은 받지도 지우지도 못하게 된다.
 *
 * 파일 하나를 옮길 때는 목록이 비어 그대로 지나간다(새 경로는 requireRepoPath 가 봤다).
 */
async function assertSafeMove(client: ListUpClient, repoId: string, from: string, to: string): Promise<void> {
  const listing = await client.listFiles(repoId, { path: from, recursive: true });
  const sources = new Set(listing.files.map((f) => f.path));
  const targets = [...sources].map((p) => `${to}${p.slice(from.length)}`);
  // recursive 를 모르는 옛 서버(1.2)는 하위 폴더를 안 보여 준다 — 위로 옮기는 폴더에 하위 폴더가 있으면 겹치는 것으로 본다.
  const hidden = listing.recursive !== true && listing.dirs.length > 0 && from.startsWith(`${to}/`);
  const clash = targets.find((p) => sources.has(p));
  if (clash !== undefined || hidden) {
    throw new Error(
      `함께 옮기는 파일끼리 자리가 겹쳐 내용을 잃을 수 있어 멈췄습니다${clash ? `: ${clash}` : ''}. ` +
        `${from} 을 쓰지 않는 다른 이름으로 먼저 옮긴 뒤 ${to} 로 옮기세요.`,
    );
  }
  const tooLong = targets.find((p) => normalizePath(p) === null);
  if (tooLong !== undefined) throw new Error(`옮기면 경로가 너무 길거나 깊어집니다: ${tooLong}`);
}

function fileSource(args: { repoId: string; path: string; snapshotId?: string; proposalId?: string }): FileSource {
  if (args.proposalId !== undefined) {
    if (args.snapshotId !== undefined) throw new Error('snapshotId 와 proposalId 는 함께 줄 수 없습니다.');
    return { proposalId: args.proposalId, path: args.path };
  }
  return { repoId: args.repoId, path: args.path, snapshotId: args.snapshotId };
}

function cursorOf(args: { before?: number; beforeId?: string }) {
  if (args.before === undefined && args.beforeId === undefined) return undefined;
  // 하나만 주면 첫 페이지로 돌아가 같은 페이지를 되풀이하게 된다(서버도 400).
  if (args.before === undefined || args.beforeId === undefined) throw new Error('before 와 beforeId 는 함께 주세요 (앞 응답의 next).');
  return { before: args.before, beforeId: args.beforeId };
}

/**
 * UTF-8 텍스트면 글로, 아니면 null. 서버의 Content-Type 은 확장자 화이트리스트라(.md·.ts 도
 * octet-stream 일 수 있다) 형식 대신 내용으로 본다. 잘라 읽어 끝에 걸친 멀티바이트 글자는 stream 으로 넘긴다.
 */
export function decodeText(bytes: Uint8Array): string | null {
  if (bytes.subarray(0, 8192).includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
  } catch {
    return null;
  }
}

/** 시각(…At, 밀리초)을 ISO 문자열로 — AI 가 읽기 쉽게. 커서(next.before)는 그대로 숫자로 둔다. */
export function present(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(present);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, v]) => [
        key,
        /At$/.test(key) && typeof v === 'number' ? new Date(v).toISOString() : present(v),
      ]),
    );
  }
  return value;
}

function json(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(present(value), null, 2) }] };
}

/** 도구 본문을 감싸 오류를 도구 오류(isError)로 — 서버가 준 사유를 그대로 AI 에게 보인다. 403 이면 `forbiddenHint` 를 덧붙인다. */
function run<A extends unknown[]>(fn: (...args: A) => Promise<CallToolResult>, forbiddenHint?: string) {
  return async (...args: A): Promise<CallToolResult> => {
    try {
      return await fn(...args);
    } catch (err) {
      const hint = forbiddenHint && err instanceof ListUpError && err.status === 403 ? `\n(${forbiddenHint})` : '';
      return { isError: true, content: [{ type: 'text', text: describeError(err) + hint }] };
    }
  };
}

export function describeError(err: unknown): string {
  if (err instanceof ListUpError) {
    const details = err.details as { conflicts?: string[]; stale?: string[] } | undefined;
    const conflicts = details?.conflicts?.length ? `\n충돌 경로: ${details.conflicts.join(', ')}` : '';
    // 커밋의 expect 가 어긋난 경로 — 그 사이 다른 사람이 바꿨다.
    const stale = details?.stale?.length ? `\n그 사이 바뀐 경로: ${details.stale.join(', ')}` : '';
    return `${err.message} (HTTP ${err.status} ${err.code})${conflicts}${stale}`;
  }
  return err instanceof Error ? err.message : String(err);
}
