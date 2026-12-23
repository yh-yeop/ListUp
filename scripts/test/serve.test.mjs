import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isListUpHealth, killTree, portProblem, waitForServer } from '../server-process.mjs';

const SCRIPT = fileURLToPath(new URL('../serve.mjs', import.meta.url));

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 무엇을 물어도 200 을 주는, ListUp 이 아닌 프로그램. */
async function dummy(body = 'ok', port = 0, host = '127.0.0.1') {
  const server = http.createServer((_req, res) => res.end(body));
  await new Promise((resolve) => server.listen(port, host, resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  return server.address().port;
}

function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** serve.mjs 를 그대로 띄운다. 웹 빌드는 건너뛰고 데이터는 임시 폴더에. */
function serve(args, env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'listup-serve-'));
  const child = spawn(process.execPath, [SCRIPT, '--no-build', ...args], {
    env: { ...process.env, LISTUP_DATA_DIR: dataDir, LISTUP_AUTH_SECRET: 'x'.repeat(64), ...env },
  });
  const run = { child, out: '' };
  child.stdout.on('data', (chunk) => (run.out += chunk));
  child.stderr.on('data', (chunk) => (run.out += chunk));
  run.exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  cleanups.push(async () => {
    killTree(child);
    await run.exited;
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  return run;
}

const until = async (ok, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await ok()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};

describe('npm run serve', () => {
  test('포트에 다른 프로그램이 답하고 있으면 준비됐다고 하지 않고, 공개하지도 않고, 1 로 끝난다', { timeout: 20_000 }, async () => {
    const port = await dummy();
    const run = serve(['--port', String(port), '--tunnel']);
    assert.equal(await run.exited, 1);
    assert.match(run.out, new RegExp(`포트 ${port} .*다른 프로그램`));
    assert.doesNotMatch(run.out, /준비 완료|터널|Funnel|공개 방식/);
  });

  test('서버가 켜지다 멈추면 90초를 기다리지 않고 1 로 끝난다', { timeout: 60_000 }, async () => {
    const run = serve(['--port', String(await freePort())], { LISTUP_LOG_LEVEL: '없는 단계' });
    assert.equal(await run.exited, 1);
    assert.match(run.out, /뜨지 못하고 멈췄습니다/);
    assert.doesNotMatch(run.out, /준비 완료/);
  });

  test('--port 로 준 포트에 서버가 뜨고, 끝내면 서버까지 끝난다', { timeout: 60_000 }, async () => {
    const port = await freePort();
    const run = serve(['--port', String(port)]);
    assert.ok(await until(() => run.out.includes('준비 완료'), 40_000), run.out);
    const health = await (await fetch(`http://localhost:${port}/api/health`)).json();
    assert.ok(isListUpHealth(health));
    killTree(run.child);
    await run.exited;
    assert.ok(await until(async () => (await portProblem(port)) === null, 15_000), '포트를 놓는다');
  });
});

describe('서버 확인', () => {
  test('health 는 apiVersion 이 숫자인 JSON 일 때만', () => {
    assert.equal(isListUpHealth({ status: 'ok', apiVersion: 1 }), true);
    for (const body of [null, 'ok', {}, { apiVersion: '1' }, []]) assert.equal(isListUpHealth(body), false);
  });

  test('200 을 주는 다른 프로그램은 끝까지 서버로 보지 않는다', async () => {
    const port = await dummy('{"status":"ok"}');
    assert.match(await waitForServer(`http://127.0.0.1:${port}/api/health`, new Promise(() => {}), 1500), /뜨지 않았습니다/);
    const real = await dummy('{"apiVersion":1}');
    assert.equal(await waitForServer(`http://127.0.0.1:${real}/api/health`, new Promise(() => {}), 5000), null);
  });

  test('포트 번호가 아니면 알린다', async () => {
    assert.match(await portProblem(NaN), /정수/);
    assert.equal(await portProblem(await freePort()), null);
  });

  test('Windows 에서는 자식까지 함께 끝낸다', () => {
    const calls = [];
    killTree({ pid: 42, exitCode: null }, 'win32', (cmd, args) => calls.push([cmd, ...args]));
    assert.deepEqual(calls, [['taskkill', '/PID', '42', '/T', '/F']]);
  });
});
