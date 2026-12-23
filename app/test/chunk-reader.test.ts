import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FileUnreadable, readPiece, readSlice } from '../src/lib/pure/chunk-reader';

describe('readSlice — 브라우저 파일의 조각', () => {
  it('고른 구간만 메모리로 읽는다', async () => {
    const bytes = await readSlice(new Blob(['0123456789']), 3, 4);
    assert.ok(bytes instanceof Uint8Array, 'XHR 에 File 을 그대로 넘기지 않는다');
    assert.equal(new TextDecoder().decode(bytes), '3456');
  });

  it('그 사이 바뀐 파일은 연결 실패가 아니라 파일을 못 읽은 것이다', async () => {
    const changed = {
      slice: () => ({ arrayBuffer: () => Promise.reject(new DOMException('changed', 'NotReadableError')) }) as unknown as Blob,
    };
    await assert.rejects(readSlice(changed, 0, 4), (err: unknown) => {
      assert.ok(err instanceof FileUnreadable);
      assert.match(err.message, /바뀌었거나 옮겨졌습니다/);
      return true;
    });
  });

  it('파일이 짧아져 읽을 것이 없으면 못 읽은 것이다 — 빈 조각을 되풀이해 보내지 않는다', async () => {
    await assert.rejects(readSlice(new Blob(['abc']), 3, 4), FileUnreadable);
  });

  it('덜 읽힌 조각은 그대로 — 다음 조각이 이어서 읽는다', async () => {
    assert.equal((await readPiece(async () => new Uint8Array(3))).byteLength, 3);
  });
});
