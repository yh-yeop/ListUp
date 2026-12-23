import { blockers, children, type FakeChild } from './electron-stub.ts';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Host } from '../src/host.ts';
import { readSettings, writeSettings } from '../src/settings.ts';
import { Tunnel } from '../src/tunnel.ts';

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
  const stopping = host.stop({ force: true });
  for (const child of children) if (!child.killed) child.emit('exit', 0);
  await stopping;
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

describe('공개 방식 바꾸기', () => {
  test('Funnel 을 끄지 못하면 이유를 알리고 설정은 그대로 둔다', async (t) => {
    writeSettings({ tunnel: 'tailscale' });
    t.mock.method(Tunnel, 'disableTailscale', async () => {
      throw new Error('Funnel 을 끄지 못했습니다');
    });
    await assert.rejects(host.update({ tunnel: 'off' }), /끄지 못했습니다/);
    assert.equal(readSettings().tunnel, 'tailscale');
    assert.equal(host.status().tunnel.mode, 'tailscale');
  });

  test('끄면 설정에 남는다', async (t) => {
    writeSettings({ tunnel: 'tailscale' });
    const disable = t.mock.method(Tunnel, 'disableTailscale', async () => {});
    assert.equal((await host.update({ tunnel: 'off' })).tunnel.mode, 'off');
    assert.equal(disable.mock.callCount(), 1);
    assert.equal(readSettings().tunnel, 'off');
  });
});

describe('가입 정책', () => {
  test('처음에는 누구나, 바꾸면 다음에 켤 때 서버에 넘긴다', async () => {
    assert.equal(host.status().signup, 'open');
    assert.equal((await started()).env.LISTUP_SIGNUP, 'open');
    assert.equal((await host.update({ signup: 'invite' })).signup, 'invite');
    const stopping = host.stop();
    children[0].emit('exit', 0);
    await stopping;
    assert.equal((await started()).env.LISTUP_SIGNUP, 'invite');
    await host.update({ signup: 'open' });
  });
});

describe('켜고 끄기', () => {
  test('켜지는 동안 끄면 오류가 아니라 꺼짐으로 끝난다', async () => {
    const starting = host.start();
    const child = children[0];
    const stopping = host.stop();
    child.emit('exit', 0);
    assert.equal((await stopping).state, 'stopped');
    assert.equal((await starting).state, 'stopped');
    assert.equal(host.status().error, null);
  });

  test('끄는 중에 뒤늦게 준비됐다는 답이 와도 실행 중으로 돌아가지 않는다', async () => {
    const starting = host.start();
    const stopping = host.stop();
    children[0].emit('message', { type: 'ready' });
    await starting;
    assert.equal(host.status().state, 'stopping');
    children[0].emit('exit', 0);
    assert.equal((await stopping).state, 'stopped');
  });

  test('끄는 중에는 켜지 않는다', async () => {
    const child = await started();
    const stopping = host.stop();
    await assert.rejects(host.start(), /끄는 중/);
    assert.equal(children.length, 1);
    child.emit('exit', 0);
    await stopping;
  });

  test('도는 동안만 PC 가 잠들지 않게 한다', async () => {
    const child = await started();
    assert.equal(blockers.size, 1);
    const stopping = host.stop();
    child.emit('exit', 0);
    await stopping;
    assert.equal(blockers.size, 0);
  });
});

describe('예기치 않게 멈추면', () => {
  /** 다시 켜기를 기다리는 시간을 건너뛴다. */
  function setup(t: { mock: typeof import('node:test').mock }) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const notices: string[] = [];
    host.on('notice', (notice: { title: string }) => notices.push(notice.title));
    return { notices, skip: (ms: number) => t.mock.timers.tick(ms) };
  }

  test('알리고 잠시 뒤 다시 켠다', async (t) => {
    const { notices, skip } = setup(t);
    (await started()).emit('exit', 1);
    assert.equal(host.status().state, 'error');
    assert.match(host.status().error ?? '', /2초 뒤에 다시 켭니다/);
    assert.equal(host.keepsRunning, true, '창을 닫아도 앱이 끝나지 않는다');
    assert.deepEqual(notices, ['ListUp 서버가 멈췄습니다']);
    skip(2000);
    assert.equal(children.length, 2);
    children[1].emit('message', { type: 'ready' });
    await tick();
    assert.equal(host.status().state, 'running');
    assert.equal(blockers.size, 1);
  });

  test('자꾸 멈추면 세 번까지만 다시 켜고 그만뒀다고 알린다', async (t) => {
    const { notices, skip } = setup(t);
    (await started()).emit('exit', 1);
    for (const wait of [2000, 10_000, 30_000]) {
      skip(wait);
      children.at(-1)!.emit('message', { type: 'failed', code: 'EADDRINUSE', message: '' });
      await tick();
    }
    assert.equal(children.length, 4);
    skip(10 * 60_000);
    assert.equal(children.length, 4);
    assert.match(host.status().error ?? '', /그만두었습니다/);
    assert.deepEqual(notices, ['ListUp 서버가 멈췄습니다', 'ListUp 서버가 꺼져 있습니다']);
    assert.equal(blockers.size, 0);
  });

  test('기다리는 동안 끄면 다시 켜지 않는다', async (t) => {
    const { skip } = setup(t);
    (await started()).emit('exit', 1);
    assert.equal((await host.stop()).state, 'stopped');
    skip(60_000);
    assert.equal(children.length, 1);
  });
});
