import path from 'node:path';
import { app, safeStorage } from 'electron';
import { atomicWrite, quarantine, readJsonObject } from './atomic-write.ts';

/**
 * 로그인 정보 저장소 — 앱(`app/src/lib/credentials.ts`)이 서버마다 이메일·비밀번호를 둔다.
 * 값은 safeStorage(Windows DPAPI — 이 Windows 계정만 풀 수 있다)로 암호화해 base64 로 적는다.
 */

const file = () => path.join(app.getPath('userData'), 'credentials.json');

/** 읽지 못하면 던진다 — 빈 목록으로 알고 저장하면 다른 서버의 로그인 정보까지 지워진다. */
function readAll(): Record<string, string> {
  const read = readJsonObject(file());
  if (read.kind === 'ok') return read.value as Record<string, string>;
  // 깨졌으면 원본을 옆에 남긴다 — 다음 저장이 빈 목록으로 덮어쓰지 않게.
  if (read.kind === 'corrupt') quarantine(file(), read.reason);
  return {};
}

function writeAll(values: Record<string, string>): void {
  atomicWrite(file(), JSON.stringify(values));
}

export function credentialsAvailable(): boolean {
  return safeStorage.isEncryptionAvailable();
}

export function getCredential(key: string): string | null {
  const stored = readAll()[key];
  if (typeof stored !== 'string') return null;
  try {
    return safeStorage.decryptString(Buffer.from(stored, 'base64'));
  } catch {
    // 다른 Windows 계정에서 옮겨 온 파일 등 — 풀 수 없으면 없는 것으로.
    return null;
  }
}

export function setCredential(key: string, value: string): void {
  const values = readAll();
  values[key] = safeStorage.encryptString(value).toString('base64');
  writeAll(values);
}

export function removeCredential(key: string): void {
  const values = readAll();
  if (!(key in values)) return;
  delete values[key];
  writeAll(values);
}
