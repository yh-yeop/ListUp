import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PerServer } from '../src/lib/pure/per-server';

describe('PerServer', () => {
  it('서버를 바꾼 뒤 늦게 온 옛 서버의 답을 새 서버의 것으로 주지 않는다', () => {
    const cache = new PerServer<number>();
    // A 에 물어본 뒤 B 로 바꾸고(비움), 그 뒤에 A 의 답이 왔다.
    cache.clear();
    cache.set('https://a.example', 100);
    assert.equal(cache.get('https://b.example'), null);
    assert.equal(cache.get('https://a.example'), 100);
  });

  it('서버가 준 웹(빈 주소)과 고른 서버가 없는 것(null)을 가른다', () => {
    const cache = new PerServer<number>();
    cache.set('', 1);
    assert.equal(cache.get(''), 1);
    assert.equal(cache.get(null), null);
  });
});
