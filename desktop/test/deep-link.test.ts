import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeFromDeepLink } from '../src/deep-link.ts';

test('초대 링크만 앱 안의 경로로 바꾼다', () => {
  const link = 'listup://join?server=https%3A%2F%2Fa.example&code=ABCDE23456';
  assert.equal(routeFromDeepLink(['ListUp.exe', '--x', link]), '/join?server=https%3A%2F%2Fa.example&code=ABCDE23456');
  assert.equal(routeFromDeepLink(['listup://join/?code=A']), '/join?code=A');
  assert.equal(routeFromDeepLink(['ListUp.exe']), null);
  for (const other of ['listup://settings', 'listup://join/../host', 'listup://', 'https://a.example/join']) {
    assert.equal(routeFromDeepLink([other]), null, other);
  }
});
