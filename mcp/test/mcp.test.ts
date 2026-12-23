import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { API_VERSION, type HealthResponse } from '@listup/shared';
import { auth, createHarness, createInvite, createRepo, join, signup, uploadFile, type Harness, type Session } from '../../server/test/helpers.ts';
import { ListUpClient, normalizeBaseUrl, type ClientOptions } from '../src/client.ts';
import { checkServer, readConfig } from '../src/config.ts';
import { LocalAccess } from '../src/local.ts';
import { createMcpServer, decodeText } from '../src/tools.ts';

/** 실제 서버(임시 DB)를 포트로 띄우고, MCP 클라이언트로 도구를 하나씩 부른다. */

const READ_TOOLS = [
  'server_info',
  'list_repos',
  'get_repo',
  'list_files',
  'find_files',
  'read_file',
  'list_history',
  'list_file_versions',
  'list_trash',
  'list_proposals',
  'get_proposal',
  'list_my_proposals',
];
const WRITE_TOOLS = ['download_file', 'download_folder', 'propose_changes', 'add_comment'];
/** 저장소를 직접 바꾸거나 제안을 처리하는 도구 — 클라이언트가 확인을 묻게 destructiveHint 가 있어야 한다. */
const EDIT_TOOLS = ['commit_changes', 'move_path', 'delete_path', 'merge_proposal', 'close_proposal'];

let h: Harness;
let baseUrl: string;
let owner: Session;
let viewer: Session;
let repoId: string;
let tmp: string;

async function connect(options: Partial<ClientOptions> = {}, health?: Partial<HealthResponse>, local?: LocalAccess) {
  const listup = new ListUpClient({
    baseUrl,
    credentials: { username: viewer.email, password: 'password1234' },
    ...options,
  });
  const server = createMcpServer(listup, { ...(await listup.health()), ...health }, '0.0.0-test', local);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientTransport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

function text(result: CallToolResult, index = 0): string {
  const item = result.content[index];
  assert.equal(item?.type, 'text');
  return (item as { text: string }).text;
}

/** 성공한 도구의 첫 글(JSON). 실패면 그 사유로 터뜨린다. */
async function ok<T = any>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await call(client, name, args);
  assert.ok(!result.isError, `${name} 실패: ${result.isError ? text(result) : ''}`);
  return JSON.parse(text(result).split('\n(')[0]) as T;
}

async function fails(client: Client, name: string, args: Record<string, unknown>, pattern: RegExp) {
  const result = await call(client, name, args);
  assert.equal(result.isError, true, `${name} 이 실패해야 하는데 성공했다`);
  assert.match(text(result), pattern);
}

before(async () => {
  h = await createHarness({ maxUploadBytes: 20 * 1024 * 1024 });
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  const address = h.app.server.address();
  assert.ok(address && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'listup-mcp-test-'));

  owner = await signup(h.app, '주인');
  viewer = await signup(h.app, 'AI 열람자');
  repoId = await createRepo(h.app, owner, '문서함');
  assert.equal((await uploadFile(h.app, owner, repoId, '문서/회의록.md', '# 회의록\n첫 줄\n')).statusCode, 201);
  assert.equal((await uploadFile(h.app, owner, repoId, '문서/회의록.md', '# 회의록\n고친 줄\n')).statusCode, 201);
  assert.equal((await uploadFile(h.app, owner, repoId, '옛날.txt', '지울 파일')).statusCode, 201);
  assert.equal((await uploadFile(h.app, owner, repoId, 'data.bin', Buffer.from([0, 1, 2, 255, 0]))).statusCode, 201);
  const invite = await createInvite(h.app, owner, repoId, { role: 'viewer' });
  assert.equal((await join(h.app, viewer, invite.code)).statusCode, 200);
});

after(async () => {
  await h.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('설정·서버 확인', () => {
  test('env 에서 주소와 로그인 정보를 읽는다', () => {
    assert.throws(() => readConfig({}), /LISTUP_URL/);
    assert.throws(() => readConfig({ LISTUP_URL: 'example.com', LISTUP_TOKEN: 't' }), /http/);
    assert.throws(() => readConfig({ LISTUP_URL: 'http://x' }), /LISTUP_TOKEN/);
    assert.throws(() => readConfig({ LISTUP_URL: 'http://x', LISTUP_USERNAME: 'ai' }), /LISTUP_TOKEN/);
    assert.deepEqual(readConfig({ LISTUP_URL: 'http://x', LISTUP_TOKEN: 't' }), { baseUrl: 'http://x', token: 't', credentials: null });
    // npm run sync 와 같은 LISTUP_EMAIL 도 아이디로 받는다.
    assert.deepEqual(readConfig({ LISTUP_URL: 'http://x', LISTUP_EMAIL: 'ai', LISTUP_PASSWORD: 'pw' }).credentials, {
      username: 'ai',
      password: 'pw',
    });
    assert.equal(normalizeBaseUrl('https://a.example/api/'), 'https://a.example');
  });

  test('apiVersion 이 다르거나 수준이 낮은 서버는 거절한다', () => {
    assert.equal(checkServer({ apiVersion: API_VERSION, apiLevel: 5 }), null);
    assert.match(checkServer({ apiVersion: API_VERSION + 1, apiLevel: 5 }) ?? '', /API 버전/);
    assert.match(checkServer({ apiVersion: API_VERSION, apiLevel: 1 }) ?? '', /오래됐습니다/);
    // 필드가 없는 서버(1.1.0 까지)는 수준 1.
    assert.match(checkServer({}) ?? '', /오래됐습니다/);
  });

  test('잘라 읽은 끝의 한글이 깨져도 텍스트로 본다', () => {
    const bytes = Buffer.from('가나다', 'utf8');
    assert.equal(decodeText(bytes.subarray(0, 4)), '가');
    assert.equal(decodeText(Buffer.from([0x61, 0, 0x62])), null);
    assert.equal(decodeText(Buffer.from([0xff, 0xfe, 0x41])), null);
  });
});

describe('도구 목록', () => {
  test('읽기 도구에는 readOnlyHint, 설명·제약이 JSON Schema 로 옮겨진다', async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [...READ_TOOLS, ...WRITE_TOOLS, ...EDIT_TOOLS].sort());
    for (const tool of tools) {
      assert.equal(tool.annotations?.readOnlyHint, READ_TOOLS.includes(tool.name), tool.name);
      if (EDIT_TOOLS.includes(tool.name)) assert.equal(tool.annotations?.destructiveHint, true, tool.name);
      // 이 컴퓨터의 파일을 올려 다른 사람이 보게 하는 도구.
      assert.equal(tool.annotations?.openWorldHint, ['propose_changes', 'commit_changes'].includes(tool.name), tool.name);
    }
    // zod 인스턴스가 SDK 와 다르면 검증은 되는데 이것들이 빠진다(mcp/package.json 의 zod 를 루트와 맞출 것).
    const listFiles = tools.find((t) => t.name === 'list_files')!;
    const repoIdSchema = (listFiles.inputSchema.properties as Record<string, Record<string, unknown>>).repoId;
    assert.equal(repoIdSchema.minLength, 1);
    assert.match(String(repoIdSchema.description), /저장소 id/);
    const readFile = tools.find((t) => t.name === 'read_file')!;
    assert.equal((readFile.inputSchema.properties as Record<string, Record<string, unknown>>).maxBytes.type, 'integer');
  });
});

describe('열람자 계정으로', () => {
  test('서버·계정 정보와 저장소', async () => {
    const client = await connect();
    const info = await ok(client, 'server_info');
    assert.equal(info.account.displayName, 'AI 열람자');
    assert.equal(info.server.apiVersion, API_VERSION);

    const { repos } = await ok(client, 'list_repos');
    assert.deepEqual(
      repos.map((r: { name: string; role: string }) => [r.name, r.role]),
      [['문서함', 'viewer']],
    );
    const { repo } = await ok(client, 'get_repo', { repoId });
    assert.equal(repo.fileCount, 3);
    assert.match(repo.createdAt, /^\d{4}-\d\d-\d\dT/); // 시각은 ISO 로 보인다

    // 멤버가 아닌 저장소는 서버가 404 로 숨긴다 — 그 사유가 도구 오류로 온다.
    const other = await createRepo(h.app, owner, '비공개');
    await fails(client, 'get_repo', { repoId: other }, /HTTP 404/);
    // 인자 검증은 SDK 가 한다.
    await fails(client, 'get_repo', { repoId: '' }, /repoId/);
  });

  test('파일 목록·읽기', async () => {
    const client = await connect();
    const top = await ok(client, 'list_files', { repoId });
    assert.deepEqual(top.dirs.map((d: { name: string }) => d.name), ['문서']);
    const all = await ok(client, 'list_files', { repoId, recursive: true });
    assert.deepEqual(all.files.map((f: { path: string }) => f.path).sort(), ['data.bin', '문서/회의록.md', '옛날.txt']);

    const read = await call(client, 'read_file', { repoId, path: '문서/회의록.md' });
    assert.ok(!read.isError);
    assert.equal(text(read, 1), '# 회의록\n고친 줄\n');
    assert.equal(JSON.parse(text(read, 0)).truncated, false);

    // 앞부분만 — 한글 중간에서 잘려도 깨지지 않는다.
    const part = await call(client, 'read_file', { repoId, path: '문서/회의록.md', maxBytes: 12 });
    assert.match(text(part, 0), /"truncated":true/);
    assert.equal(text(part, 1), '# 회의록\n');

    const binary = await ok(client, 'read_file', { repoId, path: 'data.bin' });
    assert.equal(binary.returnedBytes, 0);
    assert.match(binary.note, /download_file/);

    await fails(client, 'read_file', { repoId, path: '없는.txt' }, /HTTP 404/);
  });

  test('이력·버전, 과거 시점 읽기', async () => {
    const client = await connect();
    const { snapshots, next } = await ok(client, 'list_history', { repoId, limit: 2 });
    assert.equal(snapshots.length, 2);
    assert.ok(next && typeof next.before === 'number', '커서는 숫자로 남는다');
    const rest = await ok(client, 'list_history', { repoId, limit: 100, before: next.before, beforeId: next.beforeId });
    assert.equal(snapshots.length + rest.snapshots.length, 4);

    const { versions } = await ok(client, 'list_file_versions', { repoId, path: '문서/회의록.md' });
    assert.deepEqual(versions.map((v: { op: string }) => v.op), ['updated', 'added']);
    const first = await call(client, 'read_file', { repoId, path: '문서/회의록.md', snapshotId: versions[1].snapshotId });
    assert.equal(text(first, 1), '# 회의록\n첫 줄\n');
  });

  test('변경 제안 — 글·이 컴퓨터 파일(여러 조각)·되돌리기·삭제', async () => {
    const client = await connect();
    const { versions } = await ok(client, 'list_file_versions', { repoId, path: '문서/회의록.md' });
    const big = path.join(tmp, 'big.bin');
    const bigBytes = Buffer.alloc(9 * 1024 * 1024 + 123, 7); // 8MB 조각 둘
    fs.writeFileSync(big, bigBytes);

    // 잘못된 항목이 있으면 아무것도 올리지 않고 멈춘다.
    await fails(
      client,
      'propose_changes',
      { repoId, title: 'x', changes: [{ path: 'a.txt', content: 'a', delete: true }] },
      /하나만/,
    );
    await fails(client, 'propose_changes', { repoId, title: 'x', changes: [{ path: 'a.txt', localPath: 'big.bin' }] }, /절대 경로/);

    const created = await ok(client, 'propose_changes', {
      repoId,
      title: 'AI 제안',
      description: '정리',
      changes: [
        { path: '새 메모.md', content: '안녕하세요\n' },
        { path: '자료/big.bin', localPath: big },
        { path: '문서/회의록.md', blobHash: versions[1].blobHash },
        { path: '옛날.txt', delete: true },
      ],
    });
    const { proposal } = created;
    assert.equal(proposal.status, 'open');
    assert.equal(proposal.mergeable, true);
    assert.deepEqual(
      proposal.changes.map((c: { path: string; op: string }) => [c.path, c.op]).sort(),
      [
        ['문서/회의록.md', 'update'],
        ['새 메모.md', 'add'],
        ['옛날.txt', 'delete'],
        ['자료/big.bin', 'add'],
      ],
    );
    // 저장소는 그대로다 — 반영은 편집자가 한다.
    const files = await ok(client, 'list_files', { repoId, recursive: true });
    assert.equal(files.files.length, 3);

    // 제안에 담긴 내용 읽기·받기.
    const memo = await call(client, 'read_file', { repoId, path: '새 메모.md', proposalId: proposal.id });
    assert.equal(text(memo, 1), '안녕하세요\n');
    const saved = await ok(client, 'download_file', {
      repoId,
      path: '자료/big.bin',
      proposalId: proposal.id,
      localPath: path.join(tmp, 'back', 'big.bin'),
    });
    assert.equal(saved.size, bigBytes.length);
    assert.ok(fs.readFileSync(path.join(tmp, 'back', 'big.bin')).equals(bigBytes));

    // 의견·목록·상세.
    const commented = await ok(client, 'add_comment', { proposalId: proposal.id, body: '검토 부탁드립니다' });
    assert.equal(commented.comment.body, '검토 부탁드립니다');
    assert.equal(commented.commentCount, 1);
    const listed = await ok(client, 'list_proposals', { repoId, status: 'open' });
    assert.deepEqual(listed.proposals.map((p: { id: string }) => p.id), [proposal.id]);
    assert.equal(listed.next, null);
    const detail = await ok(client, 'get_proposal', { proposalId: proposal.id });
    assert.equal(detail.proposal.comments.length, 1);
    const mine = await ok(client, 'list_my_proposals');
    assert.deepEqual(mine.proposals.map((p: { repoName: string }) => p.repoName), ['문서함']);
  });

  test('내려받기 — 절대 경로만, overwrite 없이는 덮어쓰지 않는다', async () => {
    const client = await connect();
    const target = path.join(tmp, 'down', '회의록.md');
    const saved = await ok(client, 'download_file', { repoId, path: '문서/회의록.md', localPath: target });
    assert.equal(saved.saved, target);
    assert.equal(fs.readFileSync(target, 'utf8'), '# 회의록\n고친 줄\n');

    fs.writeFileSync(target, '내가 고친 것');
    await fails(client, 'download_file', { repoId, path: '문서/회의록.md', localPath: target }, /이미 있는 파일/);
    assert.equal(fs.readFileSync(target, 'utf8'), '내가 고친 것');
    await ok(client, 'download_file', { repoId, path: '문서/회의록.md', localPath: target, overwrite: true });
    assert.equal(fs.readFileSync(target, 'utf8'), '# 회의록\n고친 줄\n');

    await fails(client, 'download_file', { repoId, path: '문서/회의록.md', localPath: 'rel/x.md' }, /절대 경로/);
    // 없는 파일이면 미리 잡아 둔 자리도 남기지 않는다.
    const missing = path.join(tmp, 'down', '없음.txt');
    await fails(client, 'download_file', { repoId, path: '없음.txt', localPath: missing }, /HTTP 404/);
    assert.equal(fs.existsSync(missing), false);
    assert.deepEqual(fs.readdirSync(path.join(tmp, 'down')), ['회의록.md']);
  });

  test('빈 파일도 읽는다', async () => {
    const empty = await createRepo(h.app, owner, '빈 파일');
    for (const name of ['빈.txt', '빈.png']) assert.equal((await uploadFile(h.app, owner, empty, name, '')).statusCode, 201);
    const client = await connect({ credentials: { username: owner.email, password: 'password1234' } });
    const result = await call(client, 'read_file', { repoId: empty, path: '빈.txt' });
    assert.ok(!result.isError, text(result));
    assert.deepEqual(JSON.parse(text(result)), { path: '빈.txt', mimeType: 'text/plain', size: 0, returnedBytes: 0, truncated: false });
    assert.equal(text(result, 1), '');
    assert.ok(!(await call(client, 'read_file', { repoId: empty, path: '빈.png' })).isError);
  });

  // 아래 셋은 저장소를 따로 만들어 쓴다 — 파일을 더하고 지우므로 위 사례들의 파일 수·이력 수를 건드리지 않게.
  describe('휴지통·이름 찾기·폴더 내려받기', () => {
    let extra: string;

    before(async () => {
      extra = await createRepo(h.app, owner, '자료실');
      for (const [name, content] of [
        ['사진/여행/Beach.JPG', 'jpg-1'],
        ['사진/여행/산.jpg', 'jpg-2'],
        ['사진/메모.txt', '사진 메모'],
        ['보고서.txt', '보고서 내용'],
        ['지울 것.txt', '지워질 내용'],
      ]) {
        assert.equal((await uploadFile(h.app, owner, extra, name, content)).statusCode, 201);
      }
      const removed = await h.app.inject({
        method: 'DELETE',
        url: `/api/repos/${extra}/files?path=${encodeURIComponent('지울 것.txt')}`,
        headers: auth(owner),
      });
      assert.equal(removed.statusCode, 200);
      const invite = await createInvite(h.app, owner, extra, { role: 'viewer' });
      assert.equal((await join(h.app, viewer, invite.code)).statusCode, 200);
    });

    test('list_trash — 지운 파일의 blobHash 로 되살리기를 제안할 수 있다', async () => {
      const client = await connect();
      const trash = await ok(client, 'list_trash', { repoId: extra });
      assert.equal(trash.total, 1);
      assert.equal(trash.truncated, false);
      const [entry] = trash.entries;
      assert.equal(entry.path, '지울 것.txt');
      assert.match(entry.blobHash, /^[0-9a-f]{64}$/);
      assert.match(entry.deletedAt, /^\d{4}-\d\d-\d\dT/);

      // 지우기 바로 전 시점으로 내용을 읽고, 그 blobHash 로 되살리자고 제안한다.
      const old = await call(client, 'read_file', { repoId: extra, path: entry.path, snapshotId: entry.beforeSnapshotId });
      assert.equal(text(old, 1), '지워질 내용');
      const { proposal } = await ok(client, 'propose_changes', {
        repoId: extra,
        title: '되살리기',
        changes: [{ path: entry.path, blobHash: entry.blobHash }],
      });
      assert.deepEqual(proposal.changes.map((c: { path: string; op: string }) => [c.path, c.op]), [['지울 것.txt', 'add']]);

      assert.equal((await ok(client, 'list_trash', { repoId: repoId })).total, 0);
      // 멤버가 아닌 저장소는 서버가 막는다.
      const other = await createRepo(h.app, owner, '남의 것');
      await fails(client, 'list_trash', { repoId: other }, /HTTP 404/);
    });

    test('휴지통이 없는 서버(수준 3 미만)에서는 그렇다고 알린다', async () => {
      const client = await connect({}, { apiLevel: 2 });
      await fails(client, 'list_trash', { repoId: extra }, /1\.5\.0 이상/);
    });

    test('find_files — 하위 폴더까지, 대소문자 무시, limit 만큼만', async () => {
      const client = await connect();
      const paths = (r: { files: { path: string }[] }) => r.files.map((f) => f.path).sort();

      const jpg = await ok(client, 'find_files', { repoId: extra, query: '.jpg' });
      assert.deepEqual(paths(jpg), ['사진/여행/Beach.JPG', '사진/여행/산.jpg']);
      assert.equal(jpg.total, 2);
      assert.equal(jpg.truncated, false);
      assert.equal(jpg.searchedSubfolders, true);

      // 폴더 이름(경로)으로도 걸린다. limit 을 넘으면 전체 수와 함께 잘렸다고 알린다.
      const cut = await ok(client, 'find_files', { repoId: extra, query: '사진', limit: 2 });
      assert.equal(cut.files.length, 2);
      assert.equal(cut.total, 3);
      assert.equal(cut.truncated, true);

      // 폴더를 주면 그 아래에서만.
      assert.deepEqual(paths(await ok(client, 'find_files', { repoId: extra, query: 'txt', path: '사진' })), ['사진/메모.txt']);
      // 지운 파일은 지금 시점에는 없다.
      assert.equal((await ok(client, 'find_files', { repoId: extra, query: '지울' })).total, 0);
      await fails(client, 'find_files', { repoId: extra, query: '   ' }, /query/);
    });

    test('download_folder — zip 으로 저장, overwrite 없이는 덮어쓰지 않는다', async () => {
      const client = await connect();
      const target = path.join(tmp, 'zip', '여행.zip');
      const saved = await ok(client, 'download_folder', { repoId: extra, path: '사진/여행', localPath: target });
      assert.equal(saved.saved, target);
      const zip = fs.readFileSync(target);
      assert.equal(saved.size, zip.length);
      assert.equal(zip.subarray(0, 2).toString('latin1'), 'PK');
      // 서버는 압축하지 않고 담기만 하므로 이름과 내용이 그대로 보인다. 맨 위 폴더는 그 폴더 이름.
      assert.ok(zip.includes(Buffer.from('여행/Beach.JPG', 'utf8')));
      assert.ok(zip.includes(Buffer.from('jpg-2')));
      assert.ok(!zip.includes(Buffer.from('사진 메모')), '폴더 밖 파일이 들어갔다');

      fs.writeFileSync(target, '내 파일');
      await fails(client, 'download_folder', { repoId: extra, path: '사진/여행', localPath: target }, /이미 있는 파일/);
      assert.equal(fs.readFileSync(target, 'utf8'), '내 파일');
      // path 를 빼면 저장소 전체.
      const whole = await ok(client, 'download_folder', { repoId: extra, localPath: target, overwrite: true });
      const all = fs.readFileSync(target);
      assert.equal(whole.size, all.length);
      assert.ok(all.includes(Buffer.from('자료실/보고서.txt', 'utf8')));
      assert.ok(all.includes(Buffer.from('사진 메모')));

      await fails(client, 'download_folder', { repoId: extra, localPath: 'rel/x.zip' }, /절대 경로/);
      // 파일이 없는 폴더는 서버가 404 — 미리 잡아 둔 자리도 남기지 않는다.
      const missing = path.join(tmp, 'zip', '없음.zip');
      await fails(client, 'download_folder', { repoId: extra, path: '없는 폴더', localPath: missing }, /그 폴더에 파일이 없습니다.*HTTP 404/);
      assert.equal(fs.existsSync(missing), false);
      assert.deepEqual(fs.readdirSync(path.join(tmp, 'zip')), ['여행.zip']);
    });
  });
});

describe('이 컴퓨터의 파일 범위', () => {
  test('localPath 를 받는 네 도구가 모두 정한 폴더 안에서만 일한다', async () => {
    const root = path.join(tmp, '허용');
    fs.mkdirSync(root);
    const outside = path.join(tmp, '밖.txt');
    fs.writeFileSync(outside, '비밀');
    const client = await connect({}, undefined, new LocalAccess({ roots: [root] }));
    const change = { path: 'a.txt', localPath: outside };
    await fails(client, 'propose_changes', { repoId, title: 'x', changes: [change] }, /LISTUP_MCP_ROOTS/);
    await fails(client, 'commit_changes', { repoId, changes: [change] }, /LISTUP_MCP_ROOTS/);
    await fails(client, 'download_file', { repoId, path: 'data.bin', localPath: path.join(tmp, '새것.bin') }, /LISTUP_MCP_ROOTS/);
    await fails(client, 'download_folder', { repoId, localPath: path.join(tmp, '새것.zip') }, /LISTUP_MCP_ROOTS/);
    assert.ok(!fs.readdirSync(tmp).some((name) => name.startsWith('새것')));
    const saved = path.join(root, '하위', 'data.bin');
    assert.equal((await ok(client, 'download_file', { repoId, path: 'data.bin', localPath: saved })).saved, saved);
    assert.equal(fs.statSync(saved).size, 5);
  });
});

describe('편집자 계정으로', () => {
  let editor: Session;
  let work: string;

  const asEditor = (health?: Partial<HealthResponse>) =>
    connect({ credentials: { username: editor.email, password: 'password1234' } }, health);
  const put = async (name: string, content: string) =>
    assert.equal((await uploadFile(h.app, owner, work, name, content)).statusCode, 201);
  /** 저장소의 지금 내용 — 경로 → 글. */
  async function contents(): Promise<Record<string, string>> {
    const get = (url: string) => h.app.inject({ method: 'GET', url: `/api/repos/${work}/${url}`, headers: auth(owner) });
    const { tree } = (await get('files?recursive=1')).json() as { tree: { files: { path: string }[] } };
    const entries: [string, string][] = [];
    for (const { path: p } of tree.files) entries.push([p, (await get(`raw?path=${encodeURIComponent(p)}`)).body]);
    return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));
  }
  const hashOf = async (client: Client, name: string): Promise<string> =>
    (await ok(client, 'find_files', { repoId: work, query: name })).files[0].blobHash;

  before(async () => {
    editor = await signup(h.app, 'AI 편집자');
  });

  // 사례마다 새 저장소 — 파일을 옮기고 지우므로 서로 건드리지 않게.
  beforeEach(async () => {
    work = await createRepo(h.app, owner, '작업실');
    for (const [who, role] of [[editor, 'editor'], [viewer, 'viewer']] as const) {
      const invite = await createInvite(h.app, owner, work, { role });
      assert.equal((await join(h.app, who, invite.code)).statusCode, 200);
    }
  });

  test('commit_changes — 글·이 컴퓨터 파일·되돌리기·삭제를 스냅샷 하나로', async () => {
    await put('메모.md', '첫 글');
    await put('메모.md', '둘째 글');
    await put('버릴 것.txt', '버려');
    const client = await asEditor();
    const { versions } = await ok(client, 'list_file_versions', { repoId: work, path: '메모.md' });
    const local = path.join(tmp, 'commit.txt');
    fs.writeFileSync(local, '이 PC 의 글');

    const before = (await ok(client, 'list_history', { repoId: work })).snapshots.length;
    const result = await ok(client, 'commit_changes', {
      repoId: work,
      message: 'AI 정리',
      changes: [
        { path: '새 글.md', content: '안녕' },
        { path: '자료/올린 것.txt', localPath: local },
        { path: '메모.md', blobHash: versions[1].blobHash },
        { path: '버릴 것.txt', delete: true },
      ],
    });
    assert.deepEqual([result.added, result.updated, result.deleted, result.unchanged], [2, 1, 1, false]);
    assert.deepEqual(await contents(), { '메모.md': '첫 글', '새 글.md': '안녕', '자료/올린 것.txt': '이 PC 의 글' });
    const { snapshots } = await ok(client, 'list_history', { repoId: work });
    assert.equal(snapshots.length, before + 1);
    assert.equal(snapshots[0].message, 'AI 정리');
    assert.equal(snapshots[0].author.displayName, 'AI 편집자');

    // 같은 내용이면 스냅샷을 만들지 않는다. 잘못된 항목·없는 파일 지우기는 아무것도 반영하지 않는다.
    assert.equal((await ok(client, 'commit_changes', { repoId: work, changes: [{ path: '새 글.md', content: '안녕' }] })).unchanged, true);
    await fails(client, 'commit_changes', { repoId: work, changes: [{ path: 'a', content: 'a', delete: true }] }, /하나만/);
    await fails(
      client,
      'commit_changes',
      { repoId: work, changes: [{ path: 'a.txt', content: 'a' }, { path: '없음.txt', delete: true }] },
      /없는 파일은 지울 수 없습니다.*HTTP 400/,
    );
    assert.equal(Object.keys(await contents()).length, 3);
  });

  test('commit_changes — expectBlobHash 가 어긋나면 남의 새 내용을 덮지 않고 경로를 알린다', async () => {
    await put('메모.md', '내가 본 글');
    const client = await asEditor();
    const seen = await hashOf(client, '메모.md');
    await put('메모.md', '그 사이 고친 글');

    const change = { path: '메모.md', content: 'AI 가 고친 글', expectBlobHash: seen };
    await fails(client, 'commit_changes', { repoId: work, changes: [change] }, /HTTP 409[^]*그 사이 바뀐 경로: 메모\.md/);
    // null 은 "아직 없는 파일" — 있으면 덮지 않는다.
    await fails(client, 'commit_changes', { repoId: work, changes: [{ ...change, expectBlobHash: null }] }, /HTTP 409/);
    assert.deepEqual(await contents(), { '메모.md': '그 사이 고친 글' });

    const now = await hashOf(client, '메모.md');
    const changes = [{ ...change, expectBlobHash: now }, { path: '새것.md', content: '새 글', expectBlobHash: null }];
    assert.equal((await ok(client, 'commit_changes', { repoId: work, changes })).updated, 1);
    assert.deepEqual(await contents(), { '메모.md': 'AI 가 고친 글', '새것.md': '새 글' });

    // 확인을 모르는 서버(수준 7 미만)는 조용히 무시하므로 보내지 않고 알린다.
    await fails(await asEditor({ apiLevel: 6 }), 'commit_changes', { repoId: work, changes: [change] }, /1\.11\.0 이상/);
  });

  test('move_path — 이름 바꾸기·폴더 합치기, 있는 파일은 덮지 않는다', async () => {
    await put('a.txt', 'A');
    await put('b.txt', 'B');
    await put('묶음/속/c.txt', 'C');
    await put('모음/d.txt', 'D');
    const client = await asEditor();

    const renamed = await ok(client, 'move_path', { repoId: work, from: 'a.txt', to: '글/에이.txt' });
    assert.equal(renamed.moved, 1);
    assert.equal((await ok(client, 'move_path', { repoId: work, from: '묶음', to: '모음' })).moved, 1);
    const after = { 'b.txt': 'B', '글/에이.txt': 'A', '모음/d.txt': 'D', '모음/속/c.txt': 'C' };
    assert.deepEqual(await contents(), after);

    await fails(client, 'move_path', { repoId: work, from: 'b.txt', to: '글/에이.txt' }, /이미 존재하는 경로입니다: 글\/에이\.txt.*HTTP 409/);
    await fails(client, 'move_path', { repoId: work, from: 'b.txt', to: '모음' }, /같은 이름의 폴더.*HTTP 409/);
    await fails(client, 'move_path', { repoId: work, from: '없음.txt', to: 'x.txt' }, /HTTP 404/);
    await fails(client, 'move_path', { repoId: work, from: 'b.txt', to: '../b.txt' }, /경로가 올바르지 않습니다/);
    assert.deepEqual(await contents(), after);
  });

  test('move_path — 함께 옮길 파일끼리 자리가 겹치면 보내지 않고, 두 번에 나누면 된다', async () => {
    await put('n/n/n/x.txt', '안쪽');
    await put('n/n/x.txt', '바깥쪽');
    await put('m/m/y.txt', '겹치지 않음');
    const client = await asEditor();
    const untouched = await contents();
    await fails(client, 'move_path', { repoId: work, from: 'n/n', to: 'n' }, /자리가 겹쳐[^]*n\/n\/x\.txt/);
    assert.deepEqual(await contents(), untouched);

    // 안내대로 다른 이름을 거치면 둘 다 남는다. 겹치지 않는 한 단계 올리기는 그대로 된다.
    await ok(client, 'move_path', { repoId: work, from: 'n/n', to: '잠깐' });
    await ok(client, 'move_path', { repoId: work, from: '잠깐', to: 'n' });
    await ok(client, 'move_path', { repoId: work, from: 'm/m', to: 'm' });
    assert.deepEqual(await contents(), { 'm/y.txt': '겹치지 않음', 'n/n/x.txt': '안쪽', 'n/x.txt': '바깥쪽' });
  });

  test('move_path — 옮긴 뒤 경로가 한도를 넘으면 보내지 않는다', async () => {
    const deep = ['깊이', ...Array.from({ length: 19 }, (_, i) => `d${i}`), 'x.txt'].join('/');
    await put(deep, 'x');
    const client = await asEditor();
    await fails(client, 'move_path', { repoId: work, from: '깊이', to: 'a/b/c/d/e/깊이' }, /너무 길거나 깊어집니다/);
    assert.deepEqual(await contents(), { [deep]: 'x' });
  });

  test('delete_path — 폴더는 recursive 일 때만, 지운 것은 휴지통에서 되살린다', async () => {
    await put('폴더/a.txt', 'A');
    await put('폴더/속/b.txt', 'B');
    await put('c.txt', 'C');
    const client = await asEditor();
    await fails(client, 'delete_path', { repoId: work, path: '폴더' }, /폴더입니다[^]*recursive: true/);
    assert.equal(Object.keys(await contents()).length, 3);

    const one = await ok(client, 'delete_path', { repoId: work, path: 'c.txt' });
    assert.deepEqual([one.deleted, one.paths, one.truncated], [1, ['c.txt'], false]);
    const all = await ok(client, 'delete_path', { repoId: work, path: '폴더/', recursive: true });
    assert.deepEqual([all.deleted, all.paths.sort()], [2, ['폴더/a.txt', '폴더/속/b.txt']]);
    assert.deepEqual(await contents(), {});
    await fails(client, 'delete_path', { repoId: work, path: 'c.txt' }, /HTTP 404/);

    const { entries } = await ok(client, 'list_trash', { repoId: work });
    const { path: p, blobHash } = entries.find((e: { path: string }) => e.path === '폴더/속/b.txt');
    await ok(client, 'commit_changes', { repoId: work, changes: [{ path: p, blobHash }] });
    assert.deepEqual(await contents(), { '폴더/속/b.txt': 'B' });
  });

  test('merge_proposal — 열람자의 제안을 반영하고, 충돌이면 경로를 알리고 그대로 둔다', async () => {
    await put('메모.md', '원본');
    await put('목록.md', '원본');
    const reader = await connect();
    const propose = async (name: string) =>
      (await ok(reader, 'propose_changes', { repoId: work, title: `${name} 고치기`, changes: [{ path: name, content: '제안' }] })).proposal.id;
    const good = await propose('메모.md');
    const stale = await propose('목록.md');
    await put('목록.md', '그 사이 고침');
    const client = await asEditor();

    const merged = await ok(client, 'merge_proposal', { proposalId: good });
    assert.equal(merged.proposal.status, 'merged');
    assert.match(merged.snapshotId, /./);
    await fails(client, 'merge_proposal', { proposalId: good }, /이미 처리된 제안.*HTTP 409/);
    await fails(client, 'merge_proposal', { proposalId: stale }, /HTTP 409[^]*충돌 경로: 목록\.md/);
    assert.deepEqual(await contents(), { '메모.md': '제안', '목록.md': '그 사이 고침' });
    assert.equal((await ok(client, 'get_proposal', { proposalId: stale })).proposal.status, 'open');
  });

  test('close_proposal — 이유가 의견으로 남고, 저장소는 그대로다', async () => {
    const reader = await connect();
    const { proposal } = await ok(reader, 'propose_changes', { repoId: work, title: '넣기', changes: [{ path: 'a.txt', content: 'A' }] });
    const old = await asEditor({ apiLevel: 4 });
    await fails(old, 'close_proposal', { proposalId: proposal.id, reason: '겹쳐요' }, /1\.8\.0 이상/);

    const client = await asEditor();
    const closed = await ok(client, 'close_proposal', { proposalId: proposal.id, reason: '다른 제안과 겹쳐요' });
    assert.equal(closed.proposal.status, 'closed');
    // 이미 닫힌 제안은 그대로 — 이유도 더 남지 않는다.
    await ok(client, 'close_proposal', { proposalId: proposal.id, reason: '한 번 더' });
    const detail = (await ok(client, 'get_proposal', { proposalId: proposal.id })).proposal;
    assert.deepEqual(detail.comments.map((c: { body: string }) => c.body), ['다른 제안과 겹쳐요']);
    assert.deepEqual(await contents(), {});
    await fails(client, 'merge_proposal', { proposalId: proposal.id }, /HTTP 409/);
  });

  test('열람자는 서버가 막고, 편집 도구만 제안하라고 안내한다', async () => {
    await put('a.txt', 'A');
    const { proposal } = await ok(await asEditor(), 'propose_changes', { repoId: work, title: '고치기', changes: [{ path: 'a.txt', content: 'B' }] });
    const client = await connect();
    const hint = /HTTP 403[^]*propose_changes 로 제안하세요/;
    await fails(client, 'commit_changes', { repoId: work, changes: [{ path: 'a.txt', content: 'C' }] }, hint);
    await fails(client, 'move_path', { repoId: work, from: 'a.txt', to: 'b.txt' }, hint);
    await fails(client, 'delete_path', { repoId: work, path: 'a.txt' }, hint);
    for (const name of ['merge_proposal', 'close_proposal']) {
      const result = await call(client, name, { proposalId: proposal.id });
      assert.match(text(result), /HTTP 403/);
      assert.doesNotMatch(text(result), /propose_changes/);
    }
    assert.deepEqual(await contents(), { 'a.txt': 'A' });
  });
});

describe('로그인', () => {
  test('토큰이 무효면 아이디·비밀번호로 다시 로그인한다', async () => {
    const client = await connect({ token: 'not-a-valid-token' });
    const info = await ok(client, 'server_info');
    assert.equal(info.account.displayName, 'AI 열람자');
  });

  test('토큰만 있고 무효면 사유를 돌려준다 (토큰은 보이지 않는다)', async () => {
    const client = await connect({ token: 'secret-token-value', credentials: null });
    const result = await call(client, 'list_repos');
    assert.equal(result.isError, true);
    assert.match(text(result), /HTTP 401/);
    assert.doesNotMatch(text(result), /secret-token-value/);
  });

  test('bin 으로 띄우면 stdio 로 말하고, 로그에 비밀을 남기지 않는다', async () => {
    const token = (await h.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: viewer.email, password: 'password1234' },
    }).then((r) => r.json())) as { token: string };
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../bin/listup-mcp.mjs', import.meta.url))],
      env: {
        ...(process.env as Record<string, string>),
        LISTUP_URL: `${baseUrl}/api`,
        LISTUP_TOKEN: token.token,
        LISTUP_USERNAME: viewer.email,
        LISTUP_PASSWORD: 'password1234',
      },
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(transport);
    try {
      const info = await ok(client, 'server_info');
      assert.equal(info.account.displayName, 'AI 열람자');
    } finally {
      await client.close();
    }
    assert.match(stderr, /연결했습니다/);
    assert.ok(!stderr.includes(token.token), '토큰이 로그에 찍혔다');
    assert.ok(!stderr.includes('password1234'), '비밀번호가 로그에 찍혔다');
  });

  test('bin — 붙을 수 없으면 stderr 에 사유를 남기고 끝난다', async () => {
    // 테스트 서버가 이 프로세스 안에 있으므로 spawnSync 로 기다리면 서버까지 멈춘다.
    const child = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      execFile(
        process.execPath,
        [fileURLToPath(new URL('../bin/listup-mcp.mjs', import.meta.url))],
        {
          env: { ...process.env, LISTUP_URL: baseUrl, LISTUP_TOKEN: 'secret-token-value', LISTUP_USERNAME: '', LISTUP_PASSWORD: '' },
          encoding: 'utf8',
          timeout: 30_000,
        },
        (err, stdout, stderr) => resolve({ status: err ? ((err as { code?: number }).code ?? null) : 0, stdout, stderr }),
      );
    });
    assert.equal(child.status, 1);
    assert.equal(child.stdout, '', 'stdout 은 프로토콜 전용');
    assert.match(child.stderr, /HTTP 401/);
    assert.ok(!child.stderr.includes('secret-token-value'));
  });

  test("수준 5 미만 서버에서는 '내 제안'이 없다고 알린다", async () => {
    const client = await connect({}, { apiLevel: 4 });
    await fails(client, 'list_my_proposals', {}, /1\.8\.0 이상/);
  });
});
