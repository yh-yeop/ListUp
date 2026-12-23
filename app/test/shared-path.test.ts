import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hasJoinedEmoji, normalizePath } from '@listup/shared';

describe('normalizePath — 이어 붙인 이모지', () => {
  it('이모지 사이의 연결자는 받고 그대로 둔다', () => {
    for (const name of ['👨‍👩‍👧 가족.jpg', '여행/🏳️‍🌈.png', '👩🏽‍💻 메모.txt', '🙋‍♀️.webp', '❤️‍🔥.mp4']) {
      assert.equal(normalizePath(name), name, name);
      assert.equal(hasJoinedEmoji(name), true);
    }
  });

  it('글자 사이나 끝에 숨은 연결자와 다른 제로폭 문자는 여전히 거부한다', () => {
    for (const name of ['a\u200db.txt', '보고서\u200d.txt', '👨\u200d.jpg', '\u200d👨.jpg', '👨\u200d\u200d👩.jpg', 'a\u200bb.txt', 'a\u202eb.txt']) {
      assert.equal(normalizePath(name), null, JSON.stringify(name));
    }
  });
});
