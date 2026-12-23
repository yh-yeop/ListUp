import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * `electron` 자리에 끼우는 가짜 — PC 앱 본체의 파일(host·settings 등)을 Electron 없이 node 에서 그대로 시험한다.
 * 시험할 파일보다 **먼저** import 해야 한다(desktop 은 CommonJS 라 import 순서대로 불러온다).
 */

export const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'listup-desktop-test-'));
process.on('exit', () => fs.rmSync(userData, { recursive: true, force: true }));

/** 띄운 척한 서버 프로세스. 시험이 `emit('message', …)`·`emit('exit', …)` 로 답한다. */
export class FakeChild extends EventEmitter {
  readonly sent: { id: number; type: string; [key: string]: unknown }[] = [];
  killed = false;
  constructor(readonly mode: string, readonly env: Record<string, string>) {
    super();
  }
  postMessage(message: { id: number; type: string }): void {
    this.sent.push(message);
    this.emit('sent', message);
  }
  kill(): boolean {
    if (!this.killed) {
      this.killed = true;
      setImmediate(() => this.emit('exit', 1));
    }
    return true;
  }
}

export const children: FakeChild[] = [];
export const blockers = new Set<number>();
let nextBlocker = 1;

const stub = {
  app: { getPath: (name: string) => (name === 'userData' ? userData : path.join(userData, name)), isPackaged: false },
  utilityProcess: {
    fork(_entry: string, args: string[], options: { env: Record<string, string> }) {
      const child = new FakeChild(args[0], options.env);
      children.push(child);
      return child;
    },
  },
  powerSaveBlocker: {
    start(type: string) {
      if (type !== 'prevent-app-suspension') throw new Error(type);
      blockers.add(nextBlocker);
      return nextBlocker++;
    },
    stop: (id: number) => blockers.delete(id),
    isStarted: (id: number) => blockers.has(id),
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from(`enc:${text}`),
    decryptString: (data: Buffer) => data.toString().replace(/^enc:/, ''),
  },
  net: { fetch: (url: string) => fetch(url) },
};

const file = require.resolve('electron');
require.cache[file] = { id: file, filename: file, loaded: true, exports: stub } as unknown as NodeJS.Module;
