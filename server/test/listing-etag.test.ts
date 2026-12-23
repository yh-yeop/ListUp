import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { auth, createHarness, createRepo, signup, uploadFile, type Harness, type Session } from './helpers.ts';

describe('폴더 목록 ETag', () => {
  let h: Harness;
  let owner: Session;
  let repoId: string;

  before(async () => {
    h = await createHarness();
    owner = await signup(h.app, '소유자');
    repoId = await createRepo(h.app, owner, '저장소');
    for (let i = 0; i < 12; i += 1) await uploadFile(h.app, owner, repoId, `음악/노래 ${i}.mp3`, `${i}`);
  });
  after(async () => {
    await h.close();
  });

  const list = (query = '', headers: Record<string, string> = {}) =>
    h.app.inject({ method: 'GET', url: `/api/repos/${repoId}/files${query}`, headers: { ...auth(owner), ...headers } });
  const tagOf = async (query = '') => (await list(query)).headers.etag as string;

  it('바뀐 것이 없으면 본문 없는 304, 커밋하면 새 목록', async () => {
    const first = await list('?recursive=1');
    assert.equal(first.statusCode, 200);
    const etag = first.headers.etag as string;
    assert.match(etag, /^W\/"[0-9a-f]+"$/);
    assert.equal(first.headers['cache-control'], 'private, no-cache');

    const again = await list('?recursive=1', { 'if-none-match': etag });
    assert.equal(again.statusCode, 304);
    assert.equal(again.body, '');
    assert.equal(again.headers.etag, etag);

    await uploadFile(h.app, owner, repoId, '새 파일.txt', '새로');
    const changed = await list('?recursive=1', { 'if-none-match': etag });
    assert.equal(changed.statusCode, 200);
    assert.notEqual(changed.headers.etag, etag);
    assert.equal(changed.json().tree.files.length, 13);
    // 옛 시점을 지정하면 그때 목록 그대로.
    const old = await list(`?recursive=1&snapshot=${first.json().tree.snapshotId}`, { 'if-none-match': etag });
    assert.equal(old.statusCode, 304);
  });

  it('폴더·하위 포함 여부가 다르면 태그도 다르다', async () => {
    const tags = await Promise.all(
      ['', '?recursive=1', '?path=%EC%9D%8C%EC%95%85', '?path=%EC%9D%8C%EC%95%85&recursive=1', '?path=x'].map(tagOf),
    );
    assert.equal(new Set(tags).size, tags.length);
  });

  it('아직 파일이 없는 저장소도 첫 커밋 뒤에는 새 목록을 준다', async () => {
    const empty = await createRepo(h.app, owner, '빈 저장소');
    const get = (headers: Record<string, string> = {}) =>
      h.app.inject({ method: 'GET', url: `/api/repos/${empty}/files`, headers: { ...auth(owner), ...headers } });
    const etag = (await get()).headers.etag as string;
    assert.equal((await get({ 'if-none-match': etag })).statusCode, 304);
    await uploadFile(h.app, owner, empty, 'a.txt', 'a');
    assert.equal((await get({ 'if-none-match': etag })).statusCode, 200);
  });

  it('권한이 없으면 태그가 맞아도 304 가 아니라 404', async () => {
    const outsider = await signup(h.app, '남');
    const res = await list('', { 'if-none-match': await tagOf(), ...auth(outsider) });
    assert.equal(res.statusCode, 404);
  });

  it('압축해 받은 태그로도 304 이고, 304 에도 CORS·Vary 가 붙는다', async () => {
    const headers = { 'accept-encoding': 'gzip', origin: 'https://app.example' };
    const packed = await list('?recursive=1', headers);
    assert.equal(packed.headers['content-encoding'], 'gzip');
    assert.equal(JSON.parse(gunzipSync(packed.rawPayload).toString()).tree.recursive, true);

    const same = await list('?recursive=1', { ...headers, 'if-none-match': packed.headers.etag as string });
    assert.equal(same.statusCode, 304);
    assert.equal(same.headers['content-encoding'], undefined);
    assert.equal(same.headers['access-control-allow-origin'], 'https://app.example');
    assert.equal(same.headers.vary, packed.headers.vary);
    assert.match(String(same.headers.vary), /Origin.*Accept-Encoding/);
  });

  it('진짜 연결에서도 304 뒤에 같은 연결로 다음 요청이 된다', async () => {
    await h.app.listen({ host: '127.0.0.1', port: 0 });
    const base = `http://127.0.0.1:${(h.app.server.address() as AddressInfo).port}/api/repos/${repoId}/files`;
    const etag = (await fetch(base, { headers: auth(owner) }).then((res) => res.text().then(() => res))).headers.get('etag')!;
    for (let i = 0; i < 3; i += 1) {
      const res = await fetch(base, { headers: { ...auth(owner), 'if-none-match': etag } });
      assert.equal(res.status, 304);
      assert.equal(await res.text(), '');
    }
  });
});
