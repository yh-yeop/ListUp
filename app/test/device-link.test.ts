import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  deviceAppLink,
  deviceLinkUrl,
  formatRemaining,
  linkAddresses,
  parseLinkCode,
  readDeviceLinkParams,
} from '../src/lib/pure/device-link';
import { isLocalNetworkAddress } from '../src/lib/pure/server-address';

const CODE = 'q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x1c';
const LAN = 'http://192.168.0.10:4000';
const TUNNEL = 'https://node.example.net';

describe('연결 링크', () => {
  it('QR 주소에 코드와 다른 주소를 담는다 (자기 주소는 alt 에 넣지 않는다)', () => {
    const url = deviceLinkUrl(`${TUNNEL}/`, CODE, [LAN, TUNNEL]);
    assert.equal(url, `${TUNNEL}/link?code=${CODE}&alt=${encodeURIComponent(LAN)}`);
  });

  it('앱 링크는 서버 주소를 함께 건넨다', () => {
    assert.equal(
      deviceAppLink(LAN, CODE, [TUNNEL]),
      `listup://link?server=${encodeURIComponent(LAN)}&code=${CODE}&alt=${encodeURIComponent(TUNNEL)}`,
    );
  });

  it('만든 링크를 화면 인자로 다시 읽으면 같은 값이다', () => {
    const link = new URL(deviceAppLink(LAN, CODE, [TUNNEL, 'https://b.example.net']).replace('listup://', 'http://x/'));
    const params = readDeviceLinkParams({
      code: link.searchParams.get('code') ?? undefined,
      server: link.searchParams.get('server') ?? undefined,
      alt: link.searchParams.getAll('alt'),
    });
    assert.deepEqual(params, { code: CODE, server: LAN, alts: [TUNNEL, 'https://b.example.net'] });
  });

  it('alt 가 하나면 문자열로 온다', () => {
    assert.deepEqual(readDeviceLinkParams({ code: CODE, alt: LAN }), { code: CODE, server: null, alts: [LAN] });
  });

  it('코드 모양이 아니거나 주소가 아닌 값은 버린다', () => {
    assert.equal(parseLinkCode('short'), null);
    assert.equal(parseLinkCode(`${CODE}/../x`), null);
    assert.equal(parseLinkCode(undefined), null);
    const params = readDeviceLinkParams({ code: 'bad code', server: 'javascript:alert(1)', alt: ['x', LAN] });
    assert.deepEqual(params, { code: null, server: null, alts: [LAN] });
  });
});

describe('linkAddresses — 다른 기기에 건넬 주소', () => {
  const isLocal = isLocalNetworkAddress;

  it('이 PC 가 서버면 localhost 대신 터널·공유기 안 주소 — 밖에서도 되는 주소가 먼저', () => {
    const list = linkAddresses({ current: 'http://127.0.0.1:4000', lanUrls: [LAN], tunnelUrl: TUNNEL, isLocal });
    assert.deepEqual(list, [
      { url: TUNNEL, kind: 'public' },
      { url: LAN, kind: 'lan' },
    ]);
  });

  it('남의 서버에 붙어 있으면 지금 주소 하나', () => {
    assert.deepEqual(linkAddresses({ current: TUNNEL, isLocal }), [{ url: TUNNEL, kind: 'public' }]);
  });

  it('이 기기에서만 열리는 주소뿐이면 건넬 것이 없다', () => {
    assert.deepEqual(linkAddresses({ current: 'http://localhost:4000', isLocal }), []);
    assert.deepEqual(linkAddresses({ current: null, isLocal }), []);
  });
});

describe('formatRemaining', () => {
  it('분:초로, 지났으면 0:00', () => {
    assert.equal(formatRemaining(120_000), '2:00');
    assert.equal(formatRemaining(64_200), '1:05');
    assert.equal(formatRemaining(-5), '0:00');
  });
});
