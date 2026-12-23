import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_SHARED_FILES,
  SHARE_COPY_TTL_MS,
  appendShared,
  readSharedParams,
  sharedFileName,
  staleShareFolders,
  uniqueNames,
} from '../src/lib/pure/share-intent';

const item = (name: string, extra: Record<string, unknown> = {}) => ({
  uri: `content://media/external/images/${encodeURIComponent(name)}`,
  name,
  mime: 'image/jpeg',
  size: 10,
  ...extra,
});

describe('readSharedParams — 공유로 들어온 것', () => {
  it('파일의 주소·이름·종류·크기를 읽는다', () => {
    const payload = readSharedParams({ items: JSON.stringify([item('a.jpg')]) });
    assert.deepEqual(payload, {
      files: [{ uri: 'content://media/external/images/a.jpg', name: 'a.jpg', mimeType: 'image/jpeg', size: 10 }],
      text: null,
    });
  });

  it('파일이 있으면 글은 버리고, 글만 있으면 글을 준다', () => {
    assert.equal(readSharedParams({ items: JSON.stringify([item('a.jpg')]), text: '설명' }).text, null);
    assert.deepEqual(readSharedParams({ text: '  https://example.com  ' }), { files: [], text: 'https://example.com' });
    assert.deepEqual(readSharedParams({}), { files: [], text: null });
  });

  it('content:// 가 아닌 주소는 받지 않는다 — 이 앱의 내부 파일을 가리키게 두지 않는다', () => {
    const items = JSON.stringify([
      { uri: 'file:///data/data/com.listup.app/files/secret', name: 'x' },
      { uri: 'https://example.com/a', name: 'y' },
      item('ok.png'),
      'text',
      null,
    ]);
    assert.deepEqual(
      readSharedParams({ items }).files.map((file) => file.name),
      ['ok.png'],
    );
  });

  it('깨진 JSON·배열이 아닌 값은 빈 목록', () => {
    assert.deepEqual(readSharedParams({ items: '{oops' }).files, []);
    assert.deepEqual(readSharedParams({ items: '{"uri":"content://x/y"}' }).files, []);
  });

  it('이름이 없거나 경로가 섞여 있으면 고쳐 쓰고, 종류·크기를 모르면 기본값', () => {
    const items = JSON.stringify([
      item('../../etc/passwd', { mime: '', size: -1 }),
      item('', { mime: 'weird' }),
      item('사진/여름.jpg'),
    ]);
    const files = readSharedParams({ items }).files;
    assert.deepEqual(
      files.map((file) => file.name),
      ['passwd', '공유한 파일 2', '여름.jpg'],
    );
    assert.equal(files[0].mimeType, 'application/octet-stream');
    assert.equal(files[0].size, 0);
  });

  it('한도보다 많으면 앞의 것만', () => {
    const many = Array.from({ length: MAX_SHARED_FILES + 5 }, (_, i) => item(`f${i}.bin`));
    assert.equal(readSharedParams({ items: JSON.stringify(many) }).files.length, MAX_SHARED_FILES);
  });
});

describe('이름 정리', () => {
  it('같은 이름에는 번호를 붙인다', () => {
    assert.deepEqual(uniqueNames(['a.jpg', 'A.JPG', 'a.jpg', 'b']), ['a.jpg', 'A (2).JPG', 'a (3).jpg', 'b']);
    assert.deepEqual(uniqueNames(['.env', '.env']), ['.env', '.env (2)']);
  });

  it('폴더 구분자와 제어 문자를 뗀다', () => {
    assert.equal(sharedFileName('a\\b\\c.txt'), 'c.txt');
    assert.equal(sharedFileName('a\u0000b.txt'), 'ab.txt');
    assert.equal(sharedFileName('..'), '');
    assert.equal(sharedFileName(3), '');
  });
});

describe('appendShared — 잇따라 공유하기', () => {
  it('앞의 공유를 지우지 않고 잇는다', () => {
    const first = [{ name: 'a.jpg', uri: '1' }];
    assert.deepEqual(appendShared(first, [{ name: 'b.jpg', uri: '2' }]), [...first, { name: 'b.jpg', uri: '2' }]);
    assert.deepEqual(appendShared([], first), first);
  });

  it('이름이 같으면 뒤의 것에 번호 — 하나가 겹친 이름으로 빠지지 않게', () => {
    const joined = appendShared([{ name: 'image.jpg', uri: '1' }], [{ name: 'image.jpg', uri: '2' }]);
    assert.deepEqual(joined, [{ name: 'image.jpg', uri: '1' }, { name: 'image (2).jpg', uri: '2' }]);
  });
});

describe('staleShareFolders — 사본 치우기', () => {
  it('하루가 지난 것만 — 아직 올리는 중일 수 있는 최근 것은 남긴다', () => {
    const now = 1_800_000_000_000;
    const old = String(now - SHARE_COPY_TTL_MS - 1);
    assert.deepEqual(staleShareFolders([old, String(now - 60_000), String(now), '메모', '.nomedia'], now), [old]);
  });
});
