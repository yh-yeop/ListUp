import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { firstReachable, isMixedContentBlocked, serverUrlCandidates } from '../src/lib/pure/server-url';

describe('serverUrlCandidates', () => {
  it('http(s):// 를 적었으면 그것만', () => {
    assert.deepEqual(serverUrlCandidates(' https://listup.example.com/ '), ['https://listup.example.com']);
    assert.deepEqual(serverUrlCandidates('http://192.168.0.10:4000'), ['http://192.168.0.10:4000']);
  });

  it('공유기 안 주소만 적으면 기본 포트 4000 을 먼저', () => {
    assert.deepEqual(serverUrlCandidates('192.168.0.10'), ['http://192.168.0.10:4000', 'http://192.168.0.10']);
    assert.deepEqual(serverUrlCandidates('localhost'), ['http://localhost:4000', 'http://localhost']);
  });

  it('포트를 적으면 그 포트로, 공유기 안이면 http 먼저', () => {
    assert.deepEqual(serverUrlCandidates('192.168.0.10:5000'), ['http://192.168.0.10:5000', 'https://192.168.0.10:5000']);
    assert.deepEqual(serverUrlCandidates('files.example.com:8443'), ['https://files.example.com:8443', 'http://files.example.com:8443']);
  });

  it('이름 있는 주소는 https 먼저', () => {
    assert.deepEqual(serverUrlCandidates('listup.example.com'), [
      'https://listup.example.com',
      'http://listup.example.com:4000',
      'http://listup.example.com',
    ]);
  });

  it('주소가 아니면 후보가 없다', () => {
    assert.deepEqual(serverUrlCandidates(''), []);
    assert.deepEqual(serverUrlCandidates('우리 집 서버'), []);
    assert.deepEqual(serverUrlCandidates('ftp://x'), []);
  });
});

describe('firstReachable', () => {
  const never = <T,>() => new Promise<T>(() => {});
  const later = <T,>(value: T, ms: number) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
  const hit = (value: string) => value === 'ok';

  it('앞 후보가 닿으면 느린 뒤 후보를 기다리지 않는다 (전부 기다리면 끝나지 않는다)', async () => {
    const found = await firstReachable([Promise.resolve('ok'), never<string>(), never<string>()], hit);
    assert.deepEqual(found, { index: 0, value: 'ok' });
  });

  it('앞 후보가 안 닿으면 그다음 닿은 후보 — 그 뒤 후보는 기다리지 않는다', async () => {
    const found = await firstReachable([Promise.resolve('no'), later('ok', 5), never<string>()], hit);
    assert.deepEqual(found, { index: 1, value: 'ok' });
  });

  it('뒤 후보가 먼저 닿아도 앞 후보가 나중에 닿으면 앞 후보', async () => {
    const found = await firstReachable([later('ok', 20), Promise.resolve('ok')], hit);
    assert.deepEqual(found, { index: 0, value: 'ok' });
  });

  it('모두 안 닿으면 null, 실패한 확인은 안 닿은 것으로', async () => {
    assert.equal(await firstReachable([Promise.resolve('no'), later('no', 5)], hit), null);
    assert.deepEqual(await firstReachable([Promise.reject(new Error('x')), Promise.resolve('ok')], hit), { index: 1, value: 'ok' });
    assert.equal(await firstReachable([], hit), null);
  });
});

describe('isMixedContentBlocked', () => {
  it('https 페이지에서 http 주소는 막힌다', () => {
    assert.equal(isMixedContentBlocked('https:', 'http://192.168.0.10:4000'), true);
    assert.equal(isMixedContentBlocked('https:', 'http://my-pc:4000'), true);
  });

  it('이 기기 주소 · https 주소 · https 가 아닌 페이지는 막히지 않는다', () => {
    assert.equal(isMixedContentBlocked('https:', 'http://localhost:4000'), false);
    assert.equal(isMixedContentBlocked('https:', 'http://127.0.0.1:4000'), false);
    assert.equal(isMixedContentBlocked('https:', 'http://[::1]:4000'), false);
    assert.equal(isMixedContentBlocked('https:', 'https://listup.example.com'), false);
    assert.equal(isMixedContentBlocked('http:', 'http://192.168.0.10:4000'), false);
    assert.equal(isMixedContentBlocked(null, 'http://192.168.0.10:4000'), false);
  });
});
