import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { collectLocked, makeLock, releaseLock, serverRuntime } from '../lock-subset.mjs';

const read = (name) => JSON.parse(fs.readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8'));

describe('lock 에서 필요한 것만 뽑기', () => {
  const lock = {
    packages: {
      '': { workspaces: ['server', 'shared', 'app'] },
      server: { name: '@x/server', dependencies: { a: '^1', '@x/shared': '*' }, devDependencies: { types: '*' } },
      shared: { name: '@x/shared', dependencies: { s: '*' } },
      'node_modules/@x/server': { resolved: 'server', link: true },
      'node_modules/@x/shared': { resolved: 'shared', link: true },
      'node_modules/a': { version: '1.2.0', dependencies: { b: '^2', c: '*' }, optionalDependencies: { win: '*', 없음: '*' } },
      'node_modules/a/node_modules/b': { version: '2.0.5', dependencies: { c: '*' } },
      'node_modules/b': { version: '1.0.0' },
      'node_modules/c': { version: '3.1.0', dependencies: { a: '*' }, peerDependencies: { p: '*', q: '*' }, peerDependenciesMeta: { q: { optional: true } } },
      'node_modules/p': { version: '5.0.0' },
      'node_modules/q': { version: '6.0.0' },
      'node_modules/s': { version: '7.0.0' },
      'node_modules/win': { version: '8.0.0', optional: true },
      'node_modules/types': { version: '9.0.0', dev: true },
      'node_modules/expo': { version: '50.0.0' },
    },
  };

  test('안쪽에 따로 깔린 버전을 먼저 잡고, 안 쓰는 것·선택적 peer 는 뺀다', () => {
    const keys = [...collectLocked(lock, [{ from: 'server', names: ['a'] }]).keys()].sort();
    assert.deepEqual(keys, ['node_modules/a', 'node_modules/a/node_modules/b', 'node_modules/c', 'node_modules/p', 'node_modules/win']);
  });

  test('워크스페이스 링크는 그 폴더의 의존성까지, dev 는 달라고 할 때만', () => {
    const keys = [...collectLocked(lock, [{ from: 'server', dev: true }]).keys()];
    for (const key of ['node_modules/@x/shared', 'shared', 'node_modules/s', 'node_modules/types']) assert.ok(keys.includes(key), key);
    assert.ok(![...collectLocked(lock, [{ from: 'server' }]).keys()].includes('node_modules/types'));
  });

  test('lock 에 없으면 그날의 최신을 까는 대신 멈춘다', () => {
    assert.throws(() => collectLocked(lock, [{ from: 'server', names: ['z'] }]), /z .*없습니다/);
  });

  test('한 자리에 두 버전이 오면 멈춘다', () => {
    const entries = new Map([['server/node_modules/b', { version: '2.0.0' }], ['node_modules/b', { version: '1.0.0' }]]);
    assert.throws(() => makeLock({}, entries, { hoist: 'server' }), /두 버전/);
    entries.delete('node_modules/b');
    assert.equal(makeLock({}, entries, { hoist: 'server' }).packages['node_modules/b'].version, '2.0.0');
  });
});

describe('실제 package-lock.json', () => {
  const rootLock = read('package-lock.json');

  /** 뽑은 항목이 모두 루트 lock 의 것 그대로이고, 저마다 찾는 의존성이 그 안에 있다. */
  function complete(lock) {
    for (const [key, entry] of Object.entries(lock.packages)) {
      if (key === '') continue;
      assert.deepEqual(entry, rootLock.packages[key], key);
      if (key.startsWith('node_modules/') && !entry.link) assert.match(entry.integrity ?? '', /^sha512-/, key);
    }
    assert.ok(!Object.keys(lock.packages).some((key) => /node_modules\/(expo|electron|react-native)$/.test(key)));
  }

  test('PC 앱 설치 파일의 서버 — 간접 의존성까지 모두 고정', () => {
    const { pkg, lock } = serverRuntime(rootLock);
    const wanted = Object.keys(read('server/package.json').dependencies).filter((n) => n !== 'tsx' && n !== '@listup/shared');
    assert.deepEqual(Object.keys(pkg.dependencies).sort(), wanted.sort());
    for (const [name, version] of Object.entries(pkg.dependencies)) {
      assert.match(version, /^\d+\.\d+\.\d+/);
      assert.equal(lock.packages[`node_modules/${name}`].version, version);
    }
    assert.ok(Object.keys(lock.packages).length > wanted.length + 20, '간접 의존성');
    assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies);
    complete(lock);
  });

  test('서버 묶음 — 앱·PC 앱의 의존성은 없고, 모든 OS 의 esbuild 가 있다', () => {
    const root = read('package.json');
    const lock = releaseLock(rootLock, { name: root.name, version: root.version, workspaces: ['shared', 'server'], dependencies: root.dependencies });
    complete(lock);
    for (const key of ['shared', 'server', 'node_modules/@listup/server', 'node_modules/tsx', 'node_modules/qrcode-terminal', 'node_modules/@esbuild/win32-x64']) {
      assert.ok(lock.packages[key], key);
    }
  });
});
