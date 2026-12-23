import { userData } from './electron-stub.ts';
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/** 설정·로그인 정보 파일을 읽지 못한 것과 깨진 것을 가려 다루는지. */

const settingsFile = path.join(userData, 'settings.json');
const credentialsFile = path.join(userData, 'credentials.json');

type SettingsModule = typeof import('../src/settings.ts');
type CredentialsModule = typeof import('../src/credentials.ts');

/** settings.ts 는 한 번 읽은 값을 들고 있으므로 시험마다 새로 불러온다(앱을 다시 켠 것과 같다). */
function fresh<T>(name: string): T {
  const id = require.resolve(name);
  delete require.cache[id];
  return require(id) as T;
}

/** 이 파일을 읽으려 하면 처음 `times` 번은 이 오류를 낸다. */
function failReading(t: { mock: typeof import('node:test').mock }, file: string, code: string, times = Infinity) {
  const original = fs.readFileSync;
  let left = times;
  return t.mock.method(fs, 'readFileSync', (target: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (target === file && left-- > 0) throw Object.assign(new Error(`${code}: 잡혀 있다`), { code });
    return (original as (...args: unknown[]) => unknown)(target, ...rest);
  });
}

const quarantined = () => fs.readdirSync(userData).filter((name) => name.includes('.corrupt-'));

beforeEach(() => {
  for (const name of fs.readdirSync(userData)) fs.rmSync(path.join(userData, name), { recursive: true, force: true });
});

describe('settings.json', () => {
  const saved = JSON.stringify({ port: 4321, dataDir: '/data/listup', tunnel: 'tailscale' });

  test('잡혀 있어 읽지 못하면 던지고, 저장으로 덮지도 옮기지도 않는다', (t) => {
    fs.writeFileSync(settingsFile, saved);
    const reading = failReading(t, settingsFile, 'EBUSY');
    const { readSettings, writeSettings, settingsForDisplay, settingsNotice } = fresh<SettingsModule>('../src/settings.ts');
    assert.throws(() => readSettings(), /settings\.json.*읽지 못했습니다.*EBUSY/s);
    assert.throws(() => writeSettings({ port: 1 }), /EBUSY/);
    assert.equal(settingsForDisplay().port, 4000);
    assert.match(settingsNotice() ?? '', /EBUSY/);
    reading.mock.restore();
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), saved);
    assert.deepEqual(quarantined(), []);
    // 놓아주면 원래 설정이 그대로 읽힌다.
    assert.equal(settingsForDisplay().port, 4321);
    assert.equal(settingsNotice(), null);
    assert.equal(writeSettings({ port: 5000 }).dataDir, '/data/listup');
  });

  test('잠깐 잡혀 있던 것이면 다시 읽어 넘어간다', (t) => {
    fs.writeFileSync(settingsFile, saved);
    failReading(t, settingsFile, 'EPERM', 2);
    assert.equal(fresh<SettingsModule>('../src/settings.ts').readSettings().port, 4321);
  });

  test('없으면 처음 켠 것, 깨졌으면 원본을 남기고 기본값', () => {
    const first = fresh<SettingsModule>('../src/settings.ts');
    assert.equal(first.readSettings().port, 4000);
    assert.equal(first.settingsNotice(), null);
    fs.writeFileSync(settingsFile, '{"port": 43');
    const broken = fresh<SettingsModule>('../src/settings.ts');
    assert.equal(broken.readSettings().port, 4000);
    assert.match(broken.settingsNotice() ?? '', /손상/);
    assert.equal(fs.readFileSync(path.join(userData, quarantined()[0]), 'utf8'), '{"port": 43');
  });
});

describe('credentials.json', () => {
  test('읽지 못할 때 저장하면 던지고, 다른 서버의 로그인 정보가 남는다', (t) => {
    const { setCredential, getCredential } = fresh<CredentialsModule>('../src/credentials.ts');
    setCredential('a', '가');
    const reading = failReading(t, credentialsFile, 'EACCES');
    assert.throws(() => setCredential('b', '나'), /credentials\.json.*EACCES/s);
    assert.throws(() => getCredential('a'), /EACCES/);
    reading.mock.restore();
    assert.equal(getCredential('a'), '가');
    assert.deepEqual(quarantined(), []);
  });

  test('깨졌으면 원본을 남기고 빈 목록', () => {
    fs.writeFileSync(credentialsFile, '[]');
    const { getCredential } = fresh<CredentialsModule>('../src/credentials.ts');
    assert.equal(getCredential('a'), null);
    assert.equal(quarantined().length, 1);
  });
});
