import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_COMMIT_MESSAGE_LENGTH, MAX_PROPOSAL_TITLE_LENGTH } from '@listup/shared';
import { fitMessage, withPathList } from '../src/lib/pure/fit-message';

describe('fitMessage', () => {
  it('한도 안이면 그대로', () => {
    assert.equal(fitMessage('삭제: a.txt', 200), '삭제: a.txt');
    assert.equal(fitMessage('가'.repeat(200), 200), '가'.repeat(200));
  });

  it('긴 경로는 가운데를 줄이고 무엇을 한 것인지와 파일 이름을 남긴다', () => {
    const message = `되돌리기: 삭제: ${'아주 긴 폴더 이름/'.repeat(40)}2026년 3월 회의록 최종.hwpx`;
    for (const max of [MAX_COMMIT_MESSAGE_LENGTH, MAX_PROPOSAL_TITLE_LENGTH]) {
      const fitted = fitMessage(message, max);
      assert.equal(fitted.length, max);
      assert.match(fitted, /^되돌리기: 삭제: /);
      assert.match(fitted, /…/);
      assert.match(fitted, /2026년 3월 회의록 최종\.hwpx$/);
    }
  });

  it('이모지를 반으로 자르지 않는다', () => {
    for (let pad = 0; pad < 4; pad += 1) {
      const fitted = fitMessage(`${'a'.repeat(pad)}${'🙂'.repeat(200)}`, 120);
      assert.ok(fitted.length <= 120);
      assert.doesNotMatch(fitted, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/, `앞 ${pad}자`);
    }
  });
});

describe('withPathList', () => {
  it('경로를 온전히 적는다', () => {
    const path = `${'폴더/'.repeat(100)}파일.txt`;
    assert.equal(withPathList('되돌립니다.', [path], 2000), `되돌립니다.\n${path}`);
  });

  it('다 못 적으면 몇 개가 더 있는지', () => {
    const paths = Array.from({ length: 100 }, (_, i) => `폴더/파일 ${i}.txt`);
    const text = withPathList('머리말', paths, 200);
    assert.ok(text.length <= 200);
    const shown = text.split('\n').length - 2;
    assert.match(text, new RegExp(`\n외 ${100 - shown}개$`));
  });
});
