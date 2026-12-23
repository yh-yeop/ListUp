import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * 이 컴퓨터의 파일 — 내려받아 저장하기와 올릴 파일 읽기.
 *
 * 어느 경로를 다룰지는 AI 가 정하고, AI 는 저장소에 담긴 남의 글도 읽는다. 그래서 다룰 수 있는 범위를 여기 한 곳에서
 * 정한다 — `localPath` 를 받는 도구는 모두 {@link LocalAccess.resolve} 를 거친다.
 */

/** ListUp 서버의 데이터 폴더임을 알려 주는 파일. 이것이 있는 폴더 아래는 계정·파일·서명 키다. */
const SERVER_DATA_MARKERS = ['auth-secret.txt', 'listup.db'];
/** 홈 바로 아래의, 이름이 `.` 으로 시작하지 않는 숨김 폴더 — 앱마다의 로그인 정보가 들어 있다. */
const HIDDEN_HOME_FOLDERS: Partial<Record<NodeJS.Platform, string>> = { win32: 'appdata', darwin: 'library' };

export interface LocalAccessOptions {
  /** 이 폴더들 안만 다룬다(LISTUP_MCP_ROOTS). 없으면 홈의 숨김 폴더 같은 곳만 뺀다. */
  roots?: string[] | null;
  home?: string;
  tmp?: string;
}

/** 홈 폴더 — HOME 을 바꿔 띄웠으면 계정의 진짜 홈도 함께. */
function homeFolders(): string[] {
  const homes = [os.homedir()];
  try {
    homes.push(os.userInfo().homedir);
  } catch {
    // 계정 정보가 없는 환경(컨테이너 등).
  }
  return [...new Set(homes.filter((home) => home && path.isAbsolute(home)))];
}

const isInside = (dir: string, target: string): boolean => {
  const rel = path.relative(dir, target);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};
const isNetworkPath = (target: string) => target.startsWith('\\\\');

/** 링크를 모두 푼 경로. 아직 없는 부분은 이름 그대로 붙인다. */
async function realPath(target: string): Promise<string> {
  try {
    return await fsp.realpath(target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const parent = path.dirname(target);
    if ((code !== 'ENOENT' && code !== 'ENOTDIR') || parent === target) throw err;
    return path.join(await realPath(parent), path.basename(target));
  }
}

export class LocalAccess {
  private readonly roots: string[] | null;
  private readonly homes: string[];
  private readonly tmp: string;

  constructor(options: LocalAccessOptions = {}) {
    this.roots = options.roots?.length ? options.roots : null;
    this.homes = options.home ? [options.home] : homeFolders();
    this.tmp = options.tmp ?? os.tmpdir();
  }

  /**
   * 도구가 받은 경로를 실제로 열 경로로 바꾼다. 다룰 수 없는 곳이면 던진다.
   *
   * MCP 서버의 작업 폴더는 클라이언트마다 달라 상대 경로가 어디를 가리킬지 알 수 없으므로 절대 경로만 받는다. 판정은
   * 링크를 푼 경로로 하고 그 경로를 돌려준다 — 허용된 폴더 안의 링크가 밖을 가리킬 수 있다.
   */
  async resolve(localPath: string, purpose: 'read' | 'write'): Promise<string> {
    if (!path.isAbsolute(localPath)) throw new Error(`절대 경로를 주세요: ${localPath}`);
    const target = path.resolve(localPath);
    // `파일:이름` 은 Windows 에서 그 파일의 숨은 흐름이다.
    if (path.sep === '\\' && target.slice(path.parse(target).root.length).includes(':')) {
      throw new Error(`쓸 수 없는 경로입니다: ${localPath}`);
    }
    // 네트워크 경로는 들여다보는 것만으로 그 컴퓨터에 로그인을 시도한다 — 풀어 보기 전에 가른다.
    if (isNetworkPath(target) && !this.roots?.some(isNetworkPath)) throw this.denied(localPath);

    let real: string;
    if (purpose === 'read') {
      real = await fsp.realpath(target).catch((err: NodeJS.ErrnoException) => {
        throw err.code === 'ENOENT' ? new Error(`없는 파일입니다: ${localPath}`) : err;
      });
    } else {
      // 저장은 이름 바꾸기로 끝나 마지막 이름이 링크여도 따라가지 않는다 — 폴더까지만 푼다.
      real = path.join(await realPath(path.dirname(target)), path.basename(target));
    }
    if (!(await this.allows(real))) throw this.denied(localPath);
    if (purpose === 'read' && !(await fsp.stat(real)).isFile()) throw new Error(`파일이 아닙니다: ${localPath}`);
    return real;
  }

  private async allows(real: string): Promise<boolean> {
    if (this.roots) {
      for (const root of this.roots) if (isInside(await realPath(root), real)) return true;
      return false;
    }
    if (isNetworkPath(real)) return false;
    for (let dir = path.dirname(real); ; dir = path.dirname(dir)) {
      if (SERVER_DATA_MARKERS.some((name) => fs.existsSync(path.join(dir, name)))) return false;
      if (dir === path.dirname(dir)) break;
    }
    // 임시 폴더는 홈의 숨김 폴더 안에 있기도 하다(Windows 의 AppData\Local\Temp).
    if (isInside(await realPath(this.tmp), real)) return true;
    for (const home of this.homes) {
      const base = await realPath(home);
      if (!isInside(base, real)) continue;
      const first = path.relative(base, real).split(path.sep)[0].toLowerCase();
      if (first.startsWith('.') || first === HIDDEN_HOME_FOLDERS[process.platform]) return false;
    }
    return true;
  }

  private denied(localPath: string): Error {
    return new Error(
      this.roots
        ? `LISTUP_MCP_ROOTS 로 정한 폴더 밖이라 다룰 수 없습니다: ${localPath}`
        : `다룰 수 없는 위치입니다: ${localPath} — 홈 폴더의 숨김 폴더·앱 데이터, ListUp 데이터 폴더, 네트워크 경로는 빼 두었습니다. ` +
            '필요하면 사용자가 MCP 설정의 LISTUP_MCP_ROOTS 에 다룰 폴더를 적어야 합니다.',
    );
  }
}

const exists = (file: string) =>
  fsp.lstat(file).then(
    () => true,
    () => false,
  );

const alreadyThere = (target: string) => new Error(`이미 있는 파일입니다: ${target} (덮어쓰려면 overwrite: true)`);

/** 다 받은 임시 파일을 제자리에 놓는다. 그 사이 생긴 파일이 있으면 덮지 않고 던진다. */
async function placeNew(temp: string, target: string): Promise<void> {
  try {
    // link 는 있는 이름 위에 놓이지 않는다(rename 은 덮는다).
    await fsp.link(temp, target);
    return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw alreadyThere(target);
  }
  // FAT 처럼 하드 링크가 없는 디스크 — 빈 파일로 자리를 잡고 곧바로 바꾼다.
  try {
    await (await fsp.open(target, 'wx')).close();
  } catch (err) {
    throw (err as NodeJS.ErrnoException).code === 'EEXIST' ? alreadyThere(target) : err;
  }
  try {
    await fsp.rename(temp, target);
  } catch (err) {
    await fsp.rm(target, { force: true });
    throw err;
  }
}

/**
 * 응답 본문을 `target`(LocalAccess 가 푼 경로)에 저장한다. `overwrite` 가 아니면 이미 있는 파일은 건드리지 않는다.
 *
 * 옆의 임시 파일에 다 받은 뒤에야 진짜 이름을 준다 — 받다가 프로세스가 죽어도 덮어쓸 파일이 망가지거나, 빈 파일이 진짜
 * 이름으로 남아 다음에 "이미 있는 파일"로 막히지 않게.
 */
export async function saveResponse(res: Response, target: string, overwrite: boolean): Promise<number> {
  if (!overwrite && (await exists(target))) {
    await res.body?.cancel();
    throw alreadyThere(target);
  }
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.listup-${randomBytes(4).toString('hex')}.part`;
  try {
    if (!res.body) throw new Error('응답에 본문이 없습니다.');
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), fs.createWriteStream(temp, { flags: 'wx' }));
    const { size } = await fsp.stat(temp);
    if (overwrite) await fsp.rename(temp, target);
    else await placeNew(temp, target);
    return size;
  } finally {
    await fsp.rm(temp, { force: true });
  }
}
