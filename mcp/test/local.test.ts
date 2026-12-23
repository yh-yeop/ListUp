import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readLocalRoots } from '../src/config.ts';
import { LocalAccess, saveResponse } from '../src/local.ts';

let dir: string;
let home: string;

/** dir 안에 파일을 만들고 그 경로를 준다. */
function make(...segments: string[]): string {
  const file = path.join(...segments);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
  return file;
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'listup-local-')));
  home = path.join(dir, 'home');
  fs.mkdirSync(home);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('다룰 수 있는 경로 — 기본', () => {
  const access = () => new LocalAccess({ home, tmp: path.join(home, '.cache', 'tmp') });

  test('홈의 보통 폴더와 다른 곳은 읽고 쓴다', async () => {
    const file = make(home, '문서', '메모.md');
    assert.equal(await access().resolve(file, 'read'), file);
    assert.equal(await access().resolve(path.join(home, '문서', '.env.example'), 'write'), path.join(home, '문서', '.env.example'));
    assert.equal(await access().resolve(path.join(dir, '없는 폴더', 'a.txt'), 'write'), path.join(dir, '없는 폴더', 'a.txt'));
    await assert.rejects(access().resolve('메모.md', 'read'), /절대 경로/);
    await assert.rejects(access().resolve(path.join(home, '없음'), 'read'), /없는 파일/);
    await assert.rejects(access().resolve(home, 'read'), /파일이 아닙니다/);
  });

  test('홈 바로 아래의 숨김 폴더·파일은 읽지도 쓰지도 않고, 여는 방법을 알린다', async () => {
    for (const rel of ['.ssh/id_ed25519', '.aws/credentials', '.listup/android-signing.json', '.config/a/b', '.bashrc']) {
      const file = make(home, ...rel.split('/'));
      await assert.rejects(access().resolve(file, 'read'), /LISTUP_MCP_ROOTS/, rel);
      await assert.rejects(access().resolve(file, 'write'), /LISTUP_MCP_ROOTS/, rel);
    }
    await assert.rejects(access().resolve(path.join(home, '.새 폴더', 'a'), 'write'), /LISTUP_MCP_ROOTS/);
    await assert.rejects(access().resolve(`${home}/문서/../.ssh/id_ed25519`, 'read'), /LISTUP_MCP_ROOTS/);
  });

  test('임시 폴더는 숨김 폴더 안에 있어도 된다', async () => {
    const file = make(home, '.cache', 'tmp', 'a.txt');
    assert.equal(await access().resolve(file, 'read'), file);
  });

  test('ListUp 서버의 데이터 폴더는 어디에 있어도 다루지 않는다', async () => {
    for (const marker of ['auth-secret.txt', 'listup.db']) {
      const data = path.join(dir, `데이터 ${marker}`);
      const secret = make(data, marker);
      const blob = make(data, 'blobs', 'ab', 'cd', 'abcd');
      await assert.rejects(access().resolve(secret, 'read'), /ListUp 데이터 폴더/);
      await assert.rejects(access().resolve(blob, 'read'), /ListUp 데이터 폴더/);
      await assert.rejects(access().resolve(path.join(data, 'x'), 'write'), /ListUp 데이터 폴더/);
    }
  });

  test('링크로 돌아가도 가리키는 곳으로 판정한다', async (t) => {
    const key = make(home, '.ssh', 'id_ed25519');
    try {
      fs.symlinkSync(path.dirname(key), path.join(dir, '폴더 링크'), 'junction');
      fs.symlinkSync(key, path.join(dir, '파일 링크'));
    } catch {
      return t.skip('링크를 만들 권한이 없다');
    }
    await assert.rejects(access().resolve(path.join(dir, '폴더 링크', 'id_ed25519'), 'read'), /LISTUP_MCP_ROOTS/);
    await assert.rejects(access().resolve(path.join(dir, '폴더 링크', '새 폴더', 'a'), 'write'), /LISTUP_MCP_ROOTS/);
    await assert.rejects(access().resolve(path.join(dir, '파일 링크'), 'read'), /LISTUP_MCP_ROOTS/);
  });
});

describe('다룰 수 있는 경로 — LISTUP_MCP_ROOTS', () => {
  test('적은 폴더 안만, 숨김 폴더라도 적었으면 된다', async (t) => {
    const allowed = path.join(dir, '작업');
    const inside = make(allowed, 'a.txt');
    const hidden = make(home, '.notes', 'b.txt');
    const outside = make(dir, '작업2', 'c.txt');
    const access = new LocalAccess({ home, roots: [allowed, path.join(home, '.notes')] });
    assert.equal(await access.resolve(inside, 'read'), inside);
    assert.equal(await access.resolve(hidden, 'read'), hidden);
    await assert.rejects(access.resolve(outside, 'read'), /폴더 밖/);
    await assert.rejects(access.resolve(path.join(allowed, '..', 'c.txt'), 'write'), /폴더 밖/);
    try {
      fs.symlinkSync(path.dirname(outside), path.join(allowed, '링크'), 'junction');
    } catch {
      return t.skip('링크를 만들 권한이 없다');
    }
    await assert.rejects(access.resolve(path.join(allowed, '링크', 'c.txt'), 'read'), /폴더 밖/);
    await assert.rejects(access.resolve(path.join(allowed, '링크', 'd.txt'), 'write'), /폴더 밖/);
  });

  test('환경변수 읽기', () => {
    assert.equal(readLocalRoots({}), null);
    assert.equal(readLocalRoots({ LISTUP_MCP_ROOTS: ' ' }), null);
    assert.deepEqual(readLocalRoots({ LISTUP_MCP_ROOTS: [dir, ` ${home} `, ''].join(path.delimiter) }), [dir, home]);
    assert.throws(() => readLocalRoots({ LISTUP_MCP_ROOTS: '~/작업' }), /절대 경로/);
  });
});

describe('받아서 저장', () => {
  /** 조금 보낸 뒤 멈춰 있는 응답. */
  function stalled() {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
        c.enqueue(Buffer.from('반쯤'));
      },
    });
    return { res: new Response(body), controller };
  }
  const settle = () => new Promise((r) => setTimeout(r, 50));

  test('받는 동안에는 진짜 이름이 없다 — 그때 죽어도 다음에 다시 받을 수 있다', async () => {
    const target = path.join(dir, 'a.txt');
    const { res, controller } = stalled();
    const saving = saveResponse(res, target, false);
    await settle();
    assert.equal(fs.existsSync(target), false);
    controller.close();
    assert.equal(await saving, Buffer.byteLength('반쯤'));
    assert.deepEqual(fs.readdirSync(dir).sort(), ['a.txt', 'home']);
  });

  test('받는 사이 같은 이름의 파일이 생기면 덮지 않는다', async () => {
    const target = path.join(dir, 'a.txt');
    const { res, controller } = stalled();
    const saving = saveResponse(res, target, false);
    await settle();
    fs.writeFileSync(target, '남의 것');
    controller.close();
    await assert.rejects(saving, /이미 있는 파일/);
    assert.equal(fs.readFileSync(target, 'utf8'), '남의 것');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['a.txt', 'home']);
  });

  test('덮어쓰다 끊기면 원래 파일이 남는다', async () => {
    const target = path.join(dir, 'a.txt');
    fs.writeFileSync(target, '원래');
    const { res, controller } = stalled();
    const saving = saveResponse(res, target, true);
    await settle();
    controller.error(new Error('끊김'));
    await assert.rejects(saving, /끊김/);
    assert.equal(fs.readFileSync(target, 'utf8'), '원래');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['a.txt', 'home']);
  });
});
