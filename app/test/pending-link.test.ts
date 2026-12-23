import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { clearPendingLink, internalLink, peekPendingLink, setPendingLink } from '../src/lib/pure/pending-link';

describe('로그인 뒤 돌아갈 주소', () => {
  it('저장소·제안 화면은 그대로 (보던 폴더까지)', () => {
    for (const path of [
      '/repo/abc123',
      '/repo/abc123/members',
      '/repo/abc123/new-proposal?path=%EC%82%AC%EC%A7%84',
      '/repo/abc123?path=%EC%82%AC%EC%A7%84%2F%EC%97%AC%EB%A6%84',
      '/proposal/p_1-2',
    ]) {
      assert.equal(internalLink(path), path);
    }
  });

  it('앱 밖으로 나가는 주소는 받지 않는다', () => {
    for (const path of [
      '//evil.example/repo/a',
      '///evil.example',
      'https://evil.example/repo/a',
      'javascript:alert(1)',
      '/\\evil.example/repo/a',
      '/repo//evil.example',
      '/repo/../../evil',
      '/repo/%2e%2e/x',
      '/repo/a/%2F%2Fevil.example',
      '/repo/a?x=1\\evil',
      '/repo/a?x=1\n//evil.example',
      '/repo/a#//evil.example',
      ' /repo/a',
    ]) {
      assert.equal(internalLink(path), null, path);
    }
  });

  it('돌아갈 곳이 아닌 화면·빈 값·너무 긴 주소는 받지 않는다', () => {
    for (const path of ['/', '/repos', '/login', '/settings', '/repo/', '/proposal/a/b', '', null, undefined, `/repo/a?x=${'y'.repeat(3000)}`]) {
      assert.equal(internalLink(path), null);
    }
  });
});

describe('들고 가기', () => {
  beforeEach(() => clearPendingLink());

  it('그때의 서버에서만 꺼낸다', () => {
    setPendingLink('/repo/a', 'https://a.example');
    assert.equal(peekPendingLink('https://b.example'), null);
    assert.equal(peekPendingLink(null), null);
    assert.equal(peekPendingLink('https://a.example'), '/repo/a');
  });

  it('같은 오리진 웹(빈 주소)도 꺼내고, 지우면 다시 나오지 않는다', () => {
    setPendingLink('/proposal/p', '');
    assert.equal(peekPendingLink(''), '/proposal/p');
    clearPendingLink();
    assert.equal(peekPendingLink(''), null);
  });

  it('받지 않는 주소는 들지 않는다', () => {
    setPendingLink('//evil.example', '');
    assert.equal(peekPendingLink(''), null);
  });
});
