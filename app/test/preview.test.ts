import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_IMAGE_PREVIEW_BYTES, MAX_TEXT_PREVIEW_BYTES, decodeText, previewKind, previewNeighbors } from '../src/lib/pure/preview';

const file = (path: string, mimeType: string, size = 10) => ({ path, mimeType, size });

describe('미리 보기', () => {
  it('그림과 글만, SVG·PDF·모르는 형식은 아니다', () => {
    assert.equal(previewKind(file('a.png', 'image/png')), 'image');
    assert.equal(previewKind(file('a.md', 'text/markdown')), 'text');
    assert.equal(previewKind(file('a.json', 'application/json')), 'text');
    assert.equal(previewKind(file('a.html', 'text/html')), 'text');
    assert.equal(previewKind(file('a.svg', 'image/svg+xml')), null);
    assert.equal(previewKind(file('a.heic', 'image/heic')), null);
    assert.equal(previewKind(file('a.pdf', 'application/pdf')), null);
    assert.equal(previewKind(file('a', 'application/octet-stream')), null);
  });

  it('너무 크면 받아서 보게 한다', () => {
    assert.equal(previewKind(file('a.txt', 'text/plain', MAX_TEXT_PREVIEW_BYTES)), 'text');
    assert.equal(previewKind(file('a.txt', 'text/plain', MAX_TEXT_PREVIEW_BYTES + 1)), null);
    assert.equal(previewKind(file('a.png', 'image/png', MAX_IMAGE_PREVIEW_BYTES + 1)), null);
  });

  it('볼 수 없는 파일은 건너뛰고 앞뒤를 찾는다', () => {
    const files = [file('1.png', 'image/png'), file('2.zip', 'application/zip'), file('3.txt', 'text/plain'), file('4.png', 'image/png')];
    const middle = previewNeighbors(files, '3.txt');
    assert.equal(middle.prev?.path, '1.png');
    assert.equal(middle.next?.path, '4.png');
    assert.deepEqual([middle.index, middle.total], [1, 3]);
    assert.equal(previewNeighbors(files, '1.png').prev, null);
    assert.equal(previewNeighbors(files, '4.png').next, null);
    assert.equal(previewNeighbors(files, '없음.png').next, null);
  });

  it('UTF-8(BOM 포함)과 옛 메모장(EUC-KR)을 읽고, 글이 아니면 null', () => {
    assert.equal(decodeText(new TextEncoder().encode('안녕')), '안녕');
    assert.equal(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61])), 'a');
    assert.equal(decodeText(new Uint8Array([0xb0, 0xa1, 0xb3, 0xaa])), '가나');
    assert.equal(decodeText(new Uint8Array([0x61, 0x00, 0x62])), null);
    assert.equal(decodeText(new Uint8Array([0xff, 0xff, 0xff])), null);
  });
});
