import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_OWN_UPLOADS,
  MAX_SEEN_ENTRIES,
  advanceSeen,
  folderHasNew,
  inboxHasNew,
  inboxSeenKey,
  isNewFile,
  isNewNote,
  newFilesOf,
  noteUrl,
  parseInboxSeenStore,
  putInboxSeen,
  recordOwnUploads,
  serializeInboxSeenStore,
  type InboxSeen,
} from '../src/lib/pure/inbox-seen';

const file = (path: string, updatedAt: number, blobHash = `hash-${path}`) => ({ path, updatedAt, blobHash });
const seenAt = (at: number, extra: Partial<InboxSeen> = {}): InboxSeen => ({ seenAt: at, ownAt: 0, own: {}, ...extra });

describe('새로 온 파일', () => {
  it('본 뒤에 바뀐 파일만 새로 온 것이다', () => {
    const seen = seenAt(1000);
    assert.equal(isNewFile(file('a.txt', 1001), seen), true);
    assert.equal(isNewFile(file('a.txt', 1000), seen), false);
    assert.equal(isNewFile(file('a.txt', 999), seen), false);
  });

  it('처음 보는 저장소에서는 아무것도 새것이 아니다 (쌓여 있던 것 전부를 받지 않게)', () => {
    assert.equal(isNewFile(file('a.txt', 5000), null), false);
    assert.deepEqual(newFilesOf([file('a.txt', 5000)], null), []);
  });

  it('이 기기가 올린 파일은 새로 온 것이 아니다', () => {
    const seen = recordOwnUploads(seenAt(1000), [{ path: 'mine.txt', blobHash: 'h1' }], 2000);
    assert.equal(isNewFile(file('mine.txt', 2000, 'h1'), seen), false);
    assert.equal(isNewFile(file('other.txt', 2000, 'h2'), seen), true);
  });

  it('내가 올린 경로에 다른 기기가 다른 내용을 올리면 새로 온 것이다', () => {
    const seen = recordOwnUploads(seenAt(1000), [{ path: 'memo.txt', blobHash: 'mine' }], 2000);
    assert.equal(isNewFile(file('memo.txt', 3000, 'theirs'), seen), true);
  });

  it('새로 온 것만 목록 순서대로 고른다', () => {
    const files = [file('c.txt', 3000), file('a.txt', 500), file('b.txt', 2000)];
    assert.deepEqual(
      newFilesOf(files, seenAt(1000)).map((f) => f.path),
      ['c.txt', 'b.txt'],
    );
  });

  it('새로 온 파일이 든 폴더를 안다 (이름이 앞부분만 같은 폴더는 아니다)', () => {
    assert.equal(folderHasNew('사진', ['사진/a.jpg']), true);
    assert.equal(folderHasNew('사진', ['사진/여행/a.jpg']), true);
    assert.equal(folderHasNew('사진', ['사진첩/a.jpg', '사진']), false);
  });
});

describe('본 시각 올리기', () => {
  it('지금으로 올리고, 내 올리기 기록은 비운다', () => {
    const before = recordOwnUploads(seenAt(1000), [{ path: 'a', blobHash: 'h' }], 1500);
    const after = advanceSeen(before, 2000);
    assert.deepEqual(after, { seenAt: 2000, ownAt: 1500, own: {} });
  });

  it('기기 시계가 서버보다 느려도 방금 본 파일이 새것으로 남지 않는다', () => {
    // 기기는 2000 이라고 알지만 서버가 찍은 파일 시각은 2600.
    const after = advanceSeen(seenAt(1000), 2000, 2600);
    assert.equal(isNewFile(file('a.txt', 2600), after), false);
    assert.equal(after.seenAt, 2600);
  });

  it('뒤로 돌아가지 않는다', () => {
    assert.equal(advanceSeen(seenAt(5000), 2000).seenAt, 5000);
  });

  it('처음 본 저장소는 그때부터 센다', () => {
    const first = advanceSeen(null, 2000);
    assert.deepEqual(first, { seenAt: 2000, ownAt: 0, own: {} });
    assert.equal(isNewFile(file('later.txt', 2001), first), true);
  });
});

describe('내 올리기 기록', () => {
  it('본 적 없는 저장소에 올리면 지금을 본 시각으로 삼는다', () => {
    const seen = recordOwnUploads(null, [{ path: 'a', blobHash: 'h' }], 3000);
    assert.deepEqual(seen, { seenAt: 3000, ownAt: 3000, own: { a: 'h' } });
  });

  it('올린 것이 없으면 내 올리기 시각을 건드리지 않는다', () => {
    assert.deepEqual(recordOwnUploads(seenAt(1000), [], 3000), seenAt(1000));
  });

  it('너무 많으면 오래된 것부터 버린다', () => {
    const uploads = Array.from({ length: MAX_OWN_UPLOADS + 3 }, (_, i) => ({ path: `f${i}`, blobHash: `h${i}` }));
    const seen = recordOwnUploads(seenAt(0), uploads, 10);
    assert.equal(Object.keys(seen.own).length, MAX_OWN_UPLOADS);
    assert.equal(seen.own.f0, undefined);
    assert.equal(seen.own[`f${MAX_OWN_UPLOADS + 2}`], `h${MAX_OWN_UPLOADS + 2}`);
  });
});

describe('저장소 목록의 카드', () => {
  it('본 뒤에 저장소가 바뀌었으면 새로 옴', () => {
    assert.equal(inboxHasNew(2000, seenAt(1000)), true);
    assert.equal(inboxHasNew(1000, seenAt(1000)), false);
  });

  it('처음이면 표시하지 않는다', () => {
    assert.equal(inboxHasNew(2000, null), false);
  });

  it('화면을 떠난 뒤 끝난 내 올리기는 새 소식이 아니다', () => {
    const seen = recordOwnUploads(seenAt(1000), [{ path: 'a', blobHash: 'h' }], 2500);
    assert.equal(inboxHasNew(2400, seen), false);
    assert.equal(inboxHasNew(2600, seen), true);
  });
});

describe('메모', () => {
  it('본 뒤에 온 메모가 새것이고, 이 화면에서 보낸 것은 아니다', () => {
    const seen = seenAt(1000);
    assert.equal(isNewNote({ id: 'n1', createdAt: 1500 }, seen), true);
    assert.equal(isNewNote({ id: 'n1', createdAt: 1500 }, seen, new Set(['n1'])), false);
    assert.equal(isNewNote({ id: 'n2', createdAt: 900 }, seen), false);
    assert.equal(isNewNote({ id: 'n1', createdAt: 1500 }, null), false);
  });

  it('통째로 주소 하나일 때만 열 수 있다', () => {
    assert.equal(noteUrl('  https://example.com/a?b=1  '), 'https://example.com/a?b=1');
    assert.equal(noteUrl('http://192.168.0.10:4000'), 'http://192.168.0.10:4000');
    assert.equal(noteUrl('여기 봐 https://example.com'), null);
    assert.equal(noteUrl('https://example.com 그리고 글'), null);
    assert.equal(noteUrl('javascript:alert(1)'), null);
    assert.equal(noteUrl('ftp://example.com'), null);
    assert.equal(noteUrl('https://'), null);
    assert.equal(noteUrl(''), null);
  });
});

describe('저장', () => {
  it('쓴 것을 그대로 읽는다', () => {
    const key = inboxSeenKey('default', 'u1', 'r1');
    const store = putInboxSeen({}, key, { seenAt: 10, ownAt: 5, own: { a: 'h' } });
    assert.deepEqual(parseInboxSeenStore(serializeInboxSeenStore(store)), store);
  });

  it('서버 · 사용자 · 저장소가 다르면 키가 다르다', () => {
    const keys = new Set([
      inboxSeenKey('s1', 'u1', 'r1'),
      inboxSeenKey('s2', 'u1', 'r1'),
      inboxSeenKey('s1', 'u2', 'r1'),
      inboxSeenKey('s1', 'u1', 'r2'),
    ]);
    assert.equal(keys.size, 4);
  });

  it('깨진 값 · 모양이 다른 항목은 버린다', () => {
    assert.deepEqual(parseInboxSeenStore(null), {});
    assert.deepEqual(parseInboxSeenStore('{'), {});
    assert.deepEqual(parseInboxSeenStore('[1]'), {});
    assert.deepEqual(
      parseInboxSeenStore(
        JSON.stringify({ ok: { seenAt: 1, ownAt: 0, own: {} }, bad: { seenAt: 'x' }, worse: 3, own: { seenAt: 1, ownAt: 0, own: { a: 1 } } }),
      ),
      { ok: { seenAt: 1, ownAt: 0, own: {} } },
    );
  });

  it('저장소가 너무 많으면 오래 안 본 것부터 버린다 (방금 쓴 것은 남긴다)', () => {
    let store = {};
    for (let i = 0; i < MAX_SEEN_ENTRIES; i += 1) store = putInboxSeen(store, `k${i}`, seenAt(100 + i));
    store = putInboxSeen(store, 'fresh', seenAt(1));
    const keys = Object.keys(store);
    assert.equal(keys.length, MAX_SEEN_ENTRIES);
    assert.equal(keys.includes('fresh'), true);
    assert.equal(keys.includes('k0'), false);
    assert.equal(keys.includes('k1'), true);
  });
});
