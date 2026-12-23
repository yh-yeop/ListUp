import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSocket } from 'node:dgram';
import { app, powerSaveBlocker, utilityProcess, type UtilityProcess } from 'electron';
import type { HostSettingsPatch, HostState, HostStatus } from '@listup/shared';
import { ensureAuthSecret } from '../../server/src/lib/secret.ts';
import type { BackupResult } from '../../server/src/services/backup.ts';
import { nextRestart } from './host-policy.ts';
import type { ServerReply, ServerRequest } from './protocol.ts';
import { cleanServerName, dataDirOf, readSettings, settingsForDisplay, settingsNotice, writeSettings, type Settings } from './settings.ts';
import { Tunnel } from './tunnel.ts';

/** 서버 프로세스를 띄우는 데 필요한 파일 위치. main 이 개발/설치에 맞춰 정한다. */
export interface HostPaths {
  /** 묶은 서버(server-entry) 파일. */
  serverEntry: string;
  /** 서버가 함께 서빙할 웹 빌드(서버 모드). 없으면 API 만. */
  serverWeb: string;
}

const LOG_LINES = 300;
/** 로그 파일이 이만큼 넘으면 `server.log.1` 로 돌리고 새로 쓴다 — 지난 것은 하나만 둔다. */
const LOG_FILE_MAX_BYTES = 1024 * 1024;
const START_TIMEOUT_MS = 60_000;

/**
 * 서버 로그 파일 (Windows 는 `%APPDATA%\ListUp\logs\server.log`). 화면의 최근 로그는 메모리에만 있어
 * 앱을 다시 켜면 사라지므로, 받은 줄을 다듬지 않고(pino JSON — reqId·오류 스택 포함) 여기에도 남긴다.
 * 500 응답의 requestId 는 이 파일의 reqId 와 같다.
 */
export function serverLogFile(): string {
  return path.join(app.getPath('logs'), 'server.log');
}

type Pending = { resolve: (value: unknown) => void; reject: (err: Error) => void };

/**
 * 바깥으로 나갈 때 쓰는 인터페이스의 IPv4 주소 (scripts/start-app.mjs 와 같은 방법). 패킷은 보내지 않는다.
 * VirtualBox·Hyper-V 같은 가상 어댑터 주소는 폰에서 닿지 않으므로 이 주소를 맨 앞에 둔다.
 */
function outboundAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = createSocket('udp4');
    const done = (value: string | null) => {
      try {
        socket.close();
      } catch {
        // 이미 닫혔다.
      }
      resolve(value);
    };
    socket.on('error', () => done(null));
    try {
      socket.connect(53, '8.8.8.8', () => {
        const { address } = socket.address();
        done(address && address !== '0.0.0.0' ? address : null);
      });
    } catch {
      done(null);
    }
  });
}

/** 같은 공유기에서 들어오는 주소. 바깥으로 나가는 인터페이스가 맨 앞. */
function lanUrls(port: number, primary: string | null): string[] {
  const addresses: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family !== 'IPv4' || net.internal) continue;
      const [a, b] = net.address.split('.').map(Number);
      const isPrivate = a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
      if (isPrivate) addresses.push(net.address);
    }
  }
  addresses.sort((x, y) => Number(y === primary) - Number(x === primary));
  return addresses.map((address) => `http://${address}:${port}`);
}

/** pino JSON 한 줄을 사람이 읽을 한 줄로. JSON 이 아니면 그대로. */
function formatLogLine(line: string): string {
  try {
    const entry = JSON.parse(line) as {
      time?: number;
      level?: number;
      msg?: string;
      req?: { method?: string; url?: string; remoteAddress?: string };
      res?: { statusCode?: number };
      err?: { message?: string };
    };
    const at = new Date(entry.time ?? Date.now());
    const time = [at.getHours(), at.getMinutes(), at.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
    const level = (entry.level ?? 30) >= 50 ? '오류 ' : (entry.level ?? 30) >= 40 ? '경고 ' : '';
    let text = entry.msg ?? '';
    if (entry.req) text = `${entry.req.remoteAddress ?? ''} ${entry.req.method ?? ''} ${entry.req.url ?? ''}`;
    if (entry.res && text === 'request completed') text = `→ ${entry.res.statusCode}`;
    if (entry.err?.message) text += ` — ${entry.err.message}`;
    return `${time} ${level}${text}`.trim();
  } catch {
    return line;
  }
}

/** 이 PC 에서 여는 서버 — 서버 프로세스, 공개 주소, 설정을 묶는다. `change` 이벤트로 상태를, `notice` 로 창 밖에서도 알릴 일을 알린다. */
export class Host extends EventEmitter {
  private child: UtilityProcess | null = null;
  private state: HostState = 'stopped';
  private error: string | null = null;
  private readonly tunnel = new Tunnel(() => this.emitChange());
  private readonly logLines: string[] = [];
  /** 로그 파일의 지금 크기. 처음 쓸 때 읽는다. */
  private logFileBytes: number | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private primaryAddress: string | null = null;
  /** 돌고 있는 백업. 끝날 때까지 서버를 끄거나 앱을 끝내지 않는다. */
  private backing: Promise<BackupResult> | null = null;
  /** 멈춘 서버를 다시 켠 때(ms)들과, 다시 켜려고 기다리는 타이머. */
  private restarts: number[] = [];
  private restartTimer: NodeJS.Timeout | null = null;
  /** 서버가 도는 동안 PC 가 잠들지 않게 잡아 둔 것. */
  private awake: number | null = null;

  constructor(private readonly paths: HostPaths) {
    super();
    void this.refreshAddress();
  }

  private async refreshAddress(): Promise<void> {
    const address = await outboundAddress();
    if (address === this.primaryAddress) return;
    this.primaryAddress = address;
    this.emitChange();
  }

  status(): HostStatus {
    const settings = settingsForDisplay();
    return {
      state: this.state,
      error: this.error,
      port: settings.port,
      localUrl: `http://localhost:${settings.port}`,
      lanUrls: lanUrls(settings.port, this.primaryAddress),
      // 꺼져 있을 때도 고른 방식은 보여 준다 — 서버를 켜면 그 방식으로 연다.
      tunnel: this.tunnel.current.state === 'off' ? { ...this.tunnel.current, mode: settings.tunnel } : this.tunnel.current,
      dataDir: dataDirOf(settings),
      autoStart: settings.autoStart,
      openAtLogin: settings.openAtLogin,
      serverName: settings.serverName,
      signup: settings.signup,
      settingsNotice: settingsNotice(),
    };
  }

  get running(): boolean {
    return this.state === 'running' || this.state === 'starting';
  }

  /** 돌고 있거나, 멈춰서 곧 다시 켤 참인지 — 창을 닫아도 앱을 끝내지 않는다. */
  get keepsRunning(): boolean {
    return this.running || this.restartTimer !== null;
  }

  get backingUp(): boolean {
    return this.backing !== null;
  }

  /** 돌고 있는 백업이 (잘 됐든 못 됐든) 끝날 때까지 기다린다. */
  async backupDone(): Promise<void> {
    await this.backing?.catch(() => {});
  }

  logs(): string[] {
    return [...this.logLines];
  }

  private emitChange(): void {
    this.emit('change', this.status());
  }

  private setState(state: HostState, error: string | null = null): void {
    this.state = state;
    this.error = error;
    this.holdAwake(this.keepsRunning);
    this.emitChange();
  }

  /** 화면은 꺼져도 되지만, PC 가 절전에 들어가면 들어와 있던 사람들이 끊긴다. */
  private holdAwake(on: boolean): void {
    if (on && this.awake === null) this.awake = powerSaveBlocker.start('prevent-app-suspension');
    else if (!on && this.awake !== null) {
      powerSaveBlocker.stop(this.awake);
      this.awake = null;
    }
  }

  private cancelRestart(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
  }

  /** 켜 둔 서버가 멈췄거나 다시 켜기에 실패했다. 잠시 뒤 다시 켜고, 자꾸 멈추면 그만두고 알린다. */
  private crashed(reason: string): void {
    const plan = nextRestart(this.restarts, Date.now());
    this.restarts = plan.restarts;
    if (plan.delayMs === null) {
      this.setState('error', `${reason} 여러 번 다시 켜 봤지만 계속 멈춰 그만두었습니다.`);
      this.emit('notice', { title: 'ListUp 서버가 꺼져 있습니다', body: this.error });
      return;
    }
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      void this.launch(true);
    }, plan.delayMs);
    this.setState('error', `${reason} ${plan.delayMs / 1000}초 뒤에 다시 켭니다.`);
    // 이어지는 실패마다 알리지는 않는다 — 다음 알림은 그만둘 때.
    if (plan.restarts.length === 1) this.emit('notice', { title: 'ListUp 서버가 멈췄습니다', body: this.error });
  }

  private log(text: string): void {
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      this.logLines.push(formatLogLine(line));
    }
    if (this.logLines.length > LOG_LINES) this.logLines.splice(0, this.logLines.length - LOG_LINES);
    // 파일에는 받은 그대로 — 한 줄이 두 덩이로 나뉘어 와도 이어 붙어 JSON 줄이 깨지지 않는다.
    if (text) this.appendLogFile(text);
  }

  private appendLogFile(text: string): void {
    try {
      const file = serverLogFile();
      if (this.logFileBytes === null) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        this.logFileBytes = fs.existsSync(file) ? fs.statSync(file).size : 0;
      }
      if (this.logFileBytes >= LOG_FILE_MAX_BYTES) {
        // 돌리지 못하면(다른 프로그램이 잡고 있는 등) 이어 쓰고 1MB 뒤에 다시 해 본다.
        try {
          fs.renameSync(file, `${file}.1`);
        } catch {
          // 그대로 이어 쓴다.
        }
        this.logFileBytes = 0;
      }
      fs.appendFileSync(file, text);
      this.logFileBytes += Buffer.byteLength(text);
    } catch {
      // 파일에 못 남겨도 서버는 그대로 돈다 — 화면의 최근 로그는 남는다.
    }
  }

  private fork(mode: 'serve' | 'task'): UtilityProcess {
    const settings = readSettings();
    const dataDir = dataDirOf(settings);
    // PC 앱 전용 변수(LISTUP_DESKTOP_*)는 서버가 모르는 이름이라 경고하므로 넘기지 않는다.
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith('LISTUP_DESKTOP_')),
    );
    return utilityProcess.fork(this.paths.serverEntry, [mode], {
      serviceName: 'ListUp 서버',
      stdio: 'pipe',
      env: {
        ...inherited,
        NODE_ENV: 'production',
        LISTUP_DATA_DIR: dataDir,
        // 서명 키 — 없으면 만든다. 없이 켜면 켤 때마다 새 키라 모두 로그아웃된다. 깨졌으면 던진다(켜지 않음).
        LISTUP_AUTH_SECRET: ensureAuthSecret(dataDir).secret,
        LISTUP_PORT: String(settings.port),
        LISTUP_WEB_DIR: this.paths.serverWeb,
        LISTUP_SIGNUP: settings.signup,
        LISTUP_LOG_LEVEL: process.env.LISTUP_LOG_LEVEL ?? 'info',
        ...(settings.serverName ? { LISTUP_SERVER_NAME: settings.serverName } : {}),
      },
    });
  }

  async start(): Promise<HostStatus> {
    if (this.running) return this.status();
    if (this.state === 'stopping') throw new Error('서버를 끄는 중입니다. 다 꺼진 뒤에 다시 켜 주세요.');
    this.cancelRestart();
    this.restarts = [];
    return this.launch(false);
  }

  /** 서버 프로세스를 띄우고 준비될 때까지 기다린다. `again` 은 멈춘 것을 저절로 다시 켜는 중인지. */
  private async launch(again: boolean): Promise<HostStatus> {
    const failed = (err: unknown): HostStatus => {
      const reason = err instanceof Error ? err.message : String(err);
      if (again) this.crashed(reason);
      else this.setState('error', reason);
      return this.status();
    };
    this.setState('starting');
    void this.refreshAddress();

    let settings: Settings;
    let child: UtilityProcess;
    try {
      settings = readSettings();
      child = this.fork('serve');
    } catch (err) {
      return failed(err);
    }
    this.child = child;
    child.stdout?.on('data', (chunk: Buffer) => this.log(chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => this.log(chunk.toString()));

    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('서버가 60초 안에 뜨지 않았습니다.')), START_TIMEOUT_MS);
      child.on('message', (message: ServerReply) => {
        if (message.type === 'ready') {
          clearTimeout(timer);
          resolve();
        } else if (message.type === 'failed') {
          clearTimeout(timer);
          reject(
            new Error(
              message.code === 'EADDRINUSE'
                ? `포트 ${settings.port} 을(를) 이미 다른 프로그램이 쓰고 있습니다. 포트를 바꾸거나 그 프로그램을 끄세요.`
                : message.message,
            ),
          );
        } else if (message.type === 'result') {
          const waiting = this.pending.get(message.id);
          if (!waiting) return;
          this.pending.delete(message.id);
          if (message.ok) waiting.resolve(message.value);
          else waiting.reject(new Error(message.error));
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        const last = this.logLines.at(-1);
        reject(new Error(`서버가 뜨지 못하고 멈췄습니다 (${code})${last ? `: ${last}` : '. 로그를 확인하세요.'}`));
      });
    });

    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.tunnel.close();
      for (const waiting of this.pending.values()) waiting.reject(new Error('서버가 꺼졌습니다.'));
      this.pending.clear();
      if (this.state === 'stopping') this.setState('stopped');
      else if (this.state === 'running') this.crashed(`서버가 예기치 않게 멈췄습니다 (${code}). 로그를 확인하세요.`);
    });

    try {
      await ready;
    } catch (err) {
      // 켜지는 동안 끄라고 했으면 실패가 아니다 — 끝나는 것은 위의 exit 와 stop 이 본다.
      if (this.state !== 'starting') return this.status();
      if (this.child === child) this.child = null;
      child.kill();
      return failed(err);
    }
    if (this.state !== 'starting') return this.status();
    // 준비됐다고 하자마자 죽었다.
    if (this.child !== child) return failed(new Error('서버가 켜지자마자 멈췄습니다. 로그를 확인하세요.'));
    this.setState('running');
    void this.tunnel.open(settings.tunnel, settings.port);
    return this.status();
  }

  /** 돌고 있는 백업은 끝까지 기다렸다 끈다. `force` 면 그만두게 한다 — 끊긴 백업은 `.db` 이름으로 남지 않는다. */
  async stop({ force = false }: { force?: boolean } = {}): Promise<HostStatus> {
    if (!force && this.backing) {
      this.log('백업이 끝나면 서버를 끕니다.\n');
      await this.backupDone();
    }
    this.cancelRestart();
    const child = this.child;
    if (!child) {
      if (this.state === 'error') this.setState('stopped');
      return this.status();
    }
    this.setState('stopping');
    this.tunnel.close();
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    child.postMessage({ id: this.nextId++, type: 'stop' } satisfies ServerRequest);
    const timer = setTimeout(() => child.kill(), 12_000);
    await exited;
    clearTimeout(timer);
    return this.status();
  }

  /** 켜져 있는 서버에 일을 시킨다. 꺼져 있으면 DB 만 여는 프로세스를 잠깐 띄운다. */
  private async request<T>(
    body: { type: 'reset-code'; email: string } | { type: 'find-users'; query: string } | { type: 'backup'; dir: string },
  ): Promise<T> {
    const id = this.nextId++;
    if (this.child && this.state === 'running') {
      const child = this.child;
      const result = new Promise<unknown>((resolve, reject) => this.pending.set(id, { resolve, reject }));
      child.postMessage({ id, ...body } satisfies ServerRequest);
      return (await result) as T;
    }
    const task = this.fork('task');
    task.stderr?.on('data', (chunk: Buffer) => this.log(chunk.toString()));
    try {
      return await new Promise<T>((resolve, reject) => {
        task.on('message', (message: ServerReply) => {
          if (message.type === 'ready') task.postMessage({ id, ...body } satisfies ServerRequest);
          else if (message.type === 'result' && message.id === id) {
            if (message.ok) resolve(message.value as T);
            else reject(new Error(message.error));
          }
        });
        task.on('exit', (code) => reject(new Error(`작업이 끝나지 못했습니다 (${code}).`)));
      });
    } finally {
      task.kill();
    }
  }

  issueResetCode(email: string): Promise<{ code: string; expiresAt: number } | null> {
    if (this.state !== 'running') return Promise.reject(new Error('서버가 켜져 있을 때만 발급할 수 있습니다.'));
    return this.request({ type: 'reset-code', email });
  }

  /** 이름·아이디 일부로 계정 찾기 — 재설정 코드와 같이 서버가 켜져 있을 때만. */
  findUsers(query: string): Promise<{ loginId: string; displayName: string; createdAt: number }[]> {
    if (this.state !== 'running') return Promise.reject(new Error('서버가 켜져 있을 때만 찾을 수 있습니다.'));
    return this.request({ type: 'find-users', query });
  }

  async backup(dir: string): Promise<BackupResult> {
    if (this.backing) throw new Error('이미 백업하는 중입니다. 끝난 뒤에 다시 해 주세요.');
    this.backing = this.request<BackupResult>({ type: 'backup', dir });
    try {
      const result = await this.backing;
      this.log(
        `백업 완료: ${result.file} — 새로 담은 파일 ${result.copied}개, 이미 있던 파일 ${result.kept}개` +
          (result.missing > 0 ? `, 서버 데이터에 없어 빠진 파일 ${result.missing}개` : '') +
          '\n',
      );
      return result;
    } finally {
      this.backing = null;
    }
  }

  async update(patch: HostSettingsPatch): Promise<HostStatus> {
    const before = readSettings();
    if (patch.port !== undefined) {
      if (!Number.isInteger(patch.port) || patch.port < 1 || patch.port > 65535) {
        throw new Error('포트는 1~65535 사이의 정수여야 합니다.');
      }
      if (this.running && patch.port !== before.port) throw new Error('포트는 서버를 끈 뒤에 바꿀 수 있습니다.');
    }
    const newTunnel = patch.tunnel !== undefined && patch.tunnel !== before.tunnel;
    if (newTunnel && before.tunnel === 'tailscale') {
      // Funnel 설정은 tailscaled 가 기억하므로, 공개를 그만두면 그것까지 꺼야 밖에서 안 들어온다. 끄지 못하면 여기서
      // 던져 설정을 그대로 둔다 — "공개하지 않음" 이라고 적어 놓고 공개돼 있지 않게.
      if (this.tunnel.current.state === 'starting') this.tunnel.close(); // 허용을 기다리던 명령이 뒤늦게 다시 켜지 않게
      await Tunnel.disableTailscale();
    }
    const after = writeSettings(
      patch.serverName !== undefined ? { ...patch, serverName: cleanServerName(patch.serverName) } : patch,
    );
    if (newTunnel && this.state === 'running') void this.tunnel.open(after.tunnel, after.port);
    this.emitChange();
    return this.status();
  }

  setDataDir(dir: string): HostStatus {
    if (this.running) throw new Error('데이터 폴더는 서버를 끈 뒤에 바꿀 수 있습니다.');
    writeSettings({ dataDir: dir });
    this.emitChange();
    return this.status();
  }
}
