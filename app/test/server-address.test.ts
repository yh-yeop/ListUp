import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_ALT_URLS,
  chooseAddress,
  cleanAddress,
  decidedEarly,
  entryAddresses,
  hasAddress,
  isLocalNetworkAddress,
  isLoopbackAddress,
  uniqueAddresses,
  withPrimaryAddress,
} from '../src/lib/pure/server-address';
import { readStore } from '../src/lib/pure/server-store';

const LAN = 'http://192.168.0.10:4000';
const TUNNEL = 'https://node.example.net';
const probe = (url: string, reachable: boolean, sameServer = reachable) => ({ url, reachable, sameServer });

describe('주소 정리', () => {
  it('끝 슬래시를 떼고, 주소가 아니면 버린다', () => {
    assert.equal(cleanAddress(' http://192.168.0.10:4000/ '), LAN);
    assert.equal(cleanAddress('192.168.0.10'), null);
    assert.equal(cleanAddress('javascript:alert(1)'), null);
    assert.equal(cleanAddress(undefined), null);
  });

  it('겹치는 주소는 한 번만, 순서는 그대로', () => {
    assert.deepEqual(uniqueAddresses([TUNNEL, `${LAN}/`, LAN, 'x', null]), [TUNNEL, LAN]);
  });

  it('공유기 안 주소와 이 기기 주소를 알아본다', () => {
    assert.equal(isLocalNetworkAddress(LAN), true);
    assert.equal(isLocalNetworkAddress('http://10.1.2.3'), true);
    assert.equal(isLocalNetworkAddress('http://172.20.0.1:4000'), true);
    assert.equal(isLocalNetworkAddress('http://172.32.0.1:4000'), false);
    assert.equal(isLocalNetworkAddress('http://nas.local:4000'), true);
    assert.equal(isLocalNetworkAddress(TUNNEL), false);
    assert.equal(isLoopbackAddress('http://127.0.0.1:4000'), true);
    assert.equal(isLoopbackAddress('http://localhost:4000'), true);
    assert.equal(isLoopbackAddress(LAN), false);
  });
});

describe('서버 항목의 주소들', () => {
  const entry = { url: LAN, altUrls: [TUNNEL] };

  it('지금 주소가 맨 앞이고, 다른 주소도 그 서버의 주소다', () => {
    assert.deepEqual(entryAddresses(entry), [LAN, TUNNEL]);
    assert.equal(hasAddress(entry, TUNNEL), true);
    assert.equal(hasAddress(entry, 'https://other.example.net'), false);
    assert.deepEqual(entryAddresses({ url: LAN }), [LAN]);
  });

  it('주소를 바꿔도 예전 지금 주소를 잃지 않는다', () => {
    assert.deepEqual(withPrimaryAddress(entry, TUNNEL), { url: TUNNEL, altUrls: [LAN] });
  });

  it('새로 알게 된 주소를 더하되 한도를 넘기지 않는다', () => {
    const more = Array.from({ length: 8 }, (_, i) => `http://192.168.0.${i + 20}:4000`);
    const next = withPrimaryAddress(entry, LAN, more);
    assert.equal(next.url, LAN);
    assert.equal(next.altUrls?.length, MAX_ALT_URLS);
    assert.equal(next.altUrls?.includes(LAN), false);
  });

  it('주소가 하나뿐이면 다른 주소 칸을 만들지 않는다', () => {
    assert.deepEqual(withPrimaryAddress({ url: LAN }, LAN), { url: LAN });
  });

  it('저장된 목록에서 다른 주소·식별값을 읽고, 없는 항목은 예전 모양 그대로다', () => {
    const raw = JSON.stringify({
      activeId: 'a',
      servers: [
        { id: 'a', url: LAN, altUrls: [TUNNEL, 3, 'ftp://x'], instanceId: 'abc' },
        { id: 'b', url: TUNNEL },
      ],
    });
    const store = readStore(raw, true)!;
    assert.deepEqual(store.servers[0].altUrls, [TUNNEL]);
    assert.equal(store.servers[0].instanceId, 'abc');
    assert.equal('altUrls' in store.servers[1], false);
    assert.equal('instanceId' in store.servers[1], false);
  });
});

describe('chooseAddress — 어느 주소로 붙을지', () => {
  it('밖 주소로 붙어 있는데 공유기 안 주소가 닿으면 그쪽으로', () => {
    assert.equal(chooseAddress(TUNNEL, [probe(TUNNEL, true), probe(LAN, true)]), LAN);
  });

  it('집 주소가 안 닿으면 닿는 밖 주소로', () => {
    assert.equal(chooseAddress(LAN, [probe(LAN, false), probe(TUNNEL, true)]), TUNNEL);
  });

  it('지금 주소가 닿고 더 나은 것이 없으면 그대로(null)', () => {
    assert.equal(chooseAddress(LAN, [probe(LAN, true), probe(TUNNEL, true)]), null);
    assert.equal(chooseAddress(TUNNEL, [probe(TUNNEL, true), probe(LAN, false)]), null);
  });

  it('아무 데도 안 닿으면 그대로', () => {
    assert.equal(chooseAddress(LAN, [probe(LAN, false), probe(TUNNEL, false)]), null);
  });

  it('닿아도 다른 서버면(식별값이 다르면) 고르지 않는다 — 토큰을 보내지 않는다', () => {
    assert.equal(chooseAddress(TUNNEL, [probe(TUNNEL, true), probe(LAN, true, false)]), null);
    assert.equal(chooseAddress(LAN, [probe(LAN, false), probe(TUNNEL, true, false)]), null);
  });

  it('공유기 안 주소가 같은 서버로 닿았으면 더 기다리지 않는다', () => {
    assert.equal(decidedEarly([probe(LAN, true)]), true);
    assert.equal(decidedEarly([probe(TUNNEL, true)]), false);
    assert.equal(decidedEarly([probe(LAN, true, false)]), false);
  });
});
