import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ipv4OfUrl, isPrivateIpv4, lanProbeUrls, newFoundServers } from '../src/lib/pure/lan-discovery';

test('isPrivateIpv4 — 공유기 안 대역만', () => {
  for (const ip of ['10.0.2.15', '192.168.0.7', '172.16.1.1', '172.31.255.254']) assert.equal(isPrivateIpv4(ip), true, ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '127.0.0.1', '0.0.0.0', '192.168.0', '192.168.0.300', 'abc'])
    assert.equal(isPrivateIpv4(ip), false, ip);
});

test('ipv4OfUrl — PC 앱 lanUrls 에서 주소를 꺼낸다', () => {
  assert.equal(ipv4OfUrl('http://192.168.0.7:4000'), '192.168.0.7');
  assert.equal(ipv4OfUrl('http://192.168.0.7'), '192.168.0.7');
  assert.equal(ipv4OfUrl('https://files.example.com'), null);
  assert.equal(ipv4OfUrl('http://999.1.1.1:4000'), null);
});

test('lanProbeUrls — 같은 /24 의 253개, 자기 자신 빼고, 가까운 번호부터', () => {
  const urls = lanProbeUrls(['192.168.0.7']);
  assert.equal(urls.length, 253);
  assert.ok(!urls.includes('http://192.168.0.7:4000'));
  assert.ok(!urls.includes('http://192.168.0.0:4000') && !urls.includes('http://192.168.0.255:4000'));
  assert.deepEqual(urls.slice(0, 4), ['http://192.168.0.6:4000', 'http://192.168.0.8:4000', 'http://192.168.0.5:4000', 'http://192.168.0.9:4000']);
});

test('lanProbeUrls — 공인 주소·모바일 대역은 훑지 않고, 같은 대역은 한 번만', () => {
  assert.deepEqual(lanProbeUrls(['8.8.8.8', '100.64.3.2']), []);
  assert.deepEqual(lanProbeUrls([]), []);
  const twice = lanProbeUrls(['192.168.0.7', '192.168.0.9']);
  assert.equal(twice.length, 252);
  assert.ok(!twice.includes('http://192.168.0.9:4000'));
  assert.equal(lanProbeUrls(['192.168.0.7', '10.0.0.3']).length, 253 * 2);
});

test('newFoundServers — 기억한 서버(주소 · 식별값)와 같은 서버의 두 번째 주소를 뺀다', () => {
  const found = [
    { url: 'http://192.168.0.2:4000', name: 'A', version: '1.12.0', instanceId: 'aaa' },
    { url: 'http://192.168.0.3:4000', name: 'B', version: '1.12.0', instanceId: 'bbb' },
    { url: 'http://192.168.0.4:4000', name: 'B', version: '1.12.0', instanceId: 'bbb' },
    { url: 'http://192.168.0.5:4000', name: null, version: '1.10.0', instanceId: null },
    { url: 'http://192.168.0.6:4000', name: null, version: '1.10.0', instanceId: null },
  ];
  const saved = [
    { addresses: ['https://a.example.com'], instanceId: 'aaa' },
    { addresses: ['http://192.168.0.6:4000'], instanceId: null },
  ];
  assert.deepEqual(
    newFoundServers(found, saved).map((s) => s.url),
    ['http://192.168.0.3:4000', 'http://192.168.0.5:4000'],
  );
});
