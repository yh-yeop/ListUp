/**
 * `npm run serve` 가 띄운 서버가 정말 우리 서버인지 확인하고, 끝낼 때 남김없이 끝낸다 (serve.mjs 가 쓴다).
 */
import { spawnSync } from 'node:child_process';
import net from 'node:net';

function answers(port, host) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1000, () => done(false));
    socket.on('connect', () => done(true));
    socket.on('error', () => done(false));
  });
}

function bindError(port, host) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.on('error', (err) => resolve(err.code ?? 'UNKNOWN'));
    probe.listen({ port, host }, () => probe.close(() => resolve(null)));
  });
}

/**
 * 이 포트를 쓸 수 없는 이유, 쓸 수 있으면 null.
 *
 * 열어 보기만 해서는 모자란다 — Windows 는 다른 프로그램이 127.0.0.1 에만 열어 둔 포트를 0.0.0.0 으로 또 열게 해
 * 주고, 그러면 이 PC 의 터널은 그쪽으로 들어간다. 그래서 localhost 에 누가 답하는지도 본다.
 */
export async function portProblem(port, host = '0.0.0.0') {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return `포트는 1~65535 사이의 정수여야 합니다: ${port}`;
  const busy = `포트 ${port} 을(를) 이미 다른 프로그램이 쓰고 있습니다. 그 프로그램을 끄거나 --port 로 다른 포트를 주세요.`;
  if ((await answers(port, '127.0.0.1')) || (await answers(port, '::1'))) return busy;
  const code = await bindError(port, host);
  if (code === null) return null;
  return code === 'EADDRINUSE' ? busy : `포트 ${port} 을(를) 열 수 없습니다 (${code}).`;
}

/** `/api/health` 응답이 ListUp 서버의 것인지 — 200 을 주는 다른 프로그램을 서버로 알고 공개하지 않게. */
export function isListUpHealth(body) {
  return typeof body === 'object' && body !== null && Number.isFinite(body.apiVersion);
}

/**
 * 서버가 뜰 때까지 기다린다. 뜨면 null, 아니면 이유. 서버 프로세스가 끝나면 시간을 다 채우지 않고 바로 멈춘다.
 * `exited` 는 띄운 직후에 만든 약속이어야 한다 — 늦게 걸면 그 사이 끝난 것을 놓친다.
 */
export async function waitForServer(healthUrl, exited, timeoutMs = 90_000) {
  let gone = null;
  void exited.then((code) => {
    gone = `서버가 뜨지 못하고 멈췄습니다 (${code}).`;
  });
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await Promise.race([exited, new Promise((r) => setTimeout(r, 500))]);
    if (gone) return gone;
    try {
      const res = await fetch(healthUrl, { signal: AbortSignal.timeout(2000) });
      const ok = res.ok && isListUpHealth(await res.json());
      if (gone) return gone;
      if (ok) return null;
    } catch {
      // 아직 안 떴거나 JSON 이 아니다.
    }
  }
  return `서버가 ${Math.round(timeoutMs / 1000)}초 안에 뜨지 않았습니다.`;
}

/** 서버를 제 프로세스 그룹으로 띄울지 (spawn 의 `detached`) — killTree 가 그룹째 끝낼 수 있게. Windows 는 taskkill 이 한다. */
export const ownGroup = process.platform !== 'win32';

/**
 * 띄운 프로세스와 그 자식을 모두 끝낸다. 서버는 npm → sh → tsx → node 로 이어져 뜨는데, 맨 위에만 신호를 보내면
 * 중간에서 끊겨 서버가 포트를 쥔 채 남는다.
 */
export function killTree(child, platform = process.platform, run = spawnSync) {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (platform === 'win32') {
    run('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    // 제 그룹으로 띄운 것이 아니면 그 프로세스만.
    child.kill();
  }
}
