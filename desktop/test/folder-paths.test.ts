import './electron-stub.ts';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { resolveWithin } from '../src/folder-paths.ts';
import { allowRoot, markFromInternet, saveUrl } from '../src/folders.ts';

const win = (relative: string, base = 'D:\\사진') => resolveWithin(base, relative, path.win32);

describe('고른 폴더 안의 경로 (Windows)', () => {
  test('보통 이름은 그대로 푼다', () => {
    assert.equal(win(''), 'D:\\사진');
    assert.equal(win('여행/1일차 (2).jpg'), 'D:\\사진\\여행\\1일차 (2).jpg');
    assert.equal(win('.gitignore'), 'D:\\사진\\.gitignore');
    for (const name of ['console.log', 'nullable.ts', 'com.txt', 'com10.txt', 'auxiliary']) assert.equal(win(name), `D:\\사진\\${name}`);
  });

  test('드라이브 맨 위를 골라도 된다', () => {
    assert.equal(win('a/b.txt', 'D:\\'), 'D:\\a\\b.txt');
  });

  test('폴더 밖은 거절한다', () => {
    for (const bad of ['../x', 'a/../../x', '..\\x', 'C:/Windows/x', '..']) assert.throws(() => win(bad), /폴더 밖|쓸 수 없는 이름/, bad);
    assert.throws(() => win('..\\..\\x', 'D:\\a\\b'), /폴더 밖/);
  });

  test('Windows 가 다른 파일로 바꿔 여는 이름은 거절한다', () => {
    const bad = ['메모.txt:stream', '제목: 부제/c.txt', 'a?.txt', 'a*', '<a>', 'a|b', '"a"', '끝점.', '끝공백 ', '폴더./a.txt', 'a\tb'];
    const devices = ['CON', 'nul.txt', 'Aux.tar.gz', 'com1', 'LPT9.log', 'com¹.txt', 'PRN .txt', 'CONIN$', '하위/nul'];
    for (const name of [...bad, ...devices]) assert.throws(() => win(name), /Windows 에서 쓸 수 없는 이름/, name);
  });

  test('다른 OS 에서는 그런 이름도 쓴다', () => {
    assert.equal(resolveWithin('/home/a', 'b:c?/nul.', path.posix), '/home/a/b:c?/nul.');
    assert.equal(resolveWithin('/', 'a', path.posix), '/a');
    assert.throws(() => resolveWithin('/home/a', '../ab', path.posix), /폴더 밖/);
  });
});

describe('받은 파일의 인터넷 표시', () => {
  test('Windows 에서만, 실패해도 넘어간다', async () => {
    const written: string[][] = [];
    await markFromInternet('D:\\a.exe', 'win32', async (file, text) => void written.push([file, text]));
    assert.deepEqual(written, [['D:\\a.exe:Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3']]);
    await markFromInternet('/a', 'linux', async () => assert.fail('쓰면 안 된다'));
    await markFromInternet('E:\\a', 'win32', async () => Promise.reject(new Error('FAT')));
  });

  test('받아서 폴더에 넣는다 — 같은 이름이 있으면 옆에', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'listup-folders-'));
    const server = http.createServer((_req, res) => res.end('내용'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    allowRoot(dir);
    assert.equal(await saveUrl(dir, '가/a.txt', url), '가/a.txt');
    assert.equal(await saveUrl(dir, '가/a.txt', url), '가/a (1).txt');
    assert.deepEqual(fs.readdirSync(path.join(dir, '가')).sort(), ['a (1).txt', 'a.txt']);
    if (process.platform === 'win32') {
      assert.match(fs.readFileSync(`${path.join(dir, '가', 'a.txt')}:Zone.Identifier`, 'utf8'), /ZoneId=3/);
    }
  });
});
