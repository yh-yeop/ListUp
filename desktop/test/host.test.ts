import { children, type FakeChild } from './electron-stub.ts';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Host } from '../src/host.ts';

/** 서버 프로세스를 가짜로 두고 Host 의 상태 흐름만 본다. */

const tick = () => new Promise((r) => setImmediate(r));
let host: Host;

/** 서버를 켜서 준비됐다고 답한 상태까지. */
async function started(target: Host = host): Promise<FakeChild> {
  const starting = target.start();
  const child = children.at(-1)!;
  child.emit('message', { type: 'ready' });
  assert.equal((await starting).state, 'running');
  return child;
}

beforeEach(() => {
  children.length = 0;
  host = new Host({ serverEntry: 'server.mjs', serverWeb: 'web' });
});
afterEach(async () => {
  for (const child of children) if (!child.killed) child.emit('exit', 0);
  await tick();
});

describe('백업하는 동안', () => {
  const done = { file: 'listup.db', copied: 1, kept: 0, gone: 0, missing: 0 };

  test('서버 끄기는 백업이 끝날 때까지 기다린다', async () => {
    const child = await started();
    const backup = host.backup('/backup');
    assert.equal(host.backingUp, true);
    await assert.rejects(host.backup('/backup'), /이미 백업하는 중/);

    const stopping = host.stop();
    await tick();
    assert.deepEqual(child.sent.map((m) => m.type), ['backup'], '백업 중에는 끄라고 하지 않는다');

    child.emit('message', { type: 'result', id: child.sent[0].id, ok: true, value: done });
    assert.deepEqual(await backup, done);
    await tick();
    assert.deepEqual(child.sent.map((m) => m.type), ['backup', 'stop']);
    child.emit('exit', 0);
    assert.equal((await stopping).state, 'stopped');
    assert.equal(host.backingUp, false);
  });

  test('지금 바로 끄면(force) 기다리지 않고, 백업은 실패로 끝난다', async () => {
    const child = await started();
    const backup = host.backup('/backup');
    const stopping = host.stop({ force: true });
    assert.deepEqual(child.sent.map((m) => m.type), ['backup', 'stop']);
    child.emit('exit', 0);
    await assert.rejects(backup, /꺼졌습니다/);
    assert.equal((await stopping).state, 'stopped');
  });
});
