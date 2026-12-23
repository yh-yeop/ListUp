import fs from 'node:fs';
import path from 'node:path';

/**
 * 파일을 통째로 바꿔 쓴다 — 임시 파일에 쓰고 fsync 한 뒤 이름을 바꾼다. writeFileSync 는 여는 순간 비우므로
 * 쓰다 죽으면(강제 종료·업데이트 재시작) 빈 파일이 남는데, 이렇게 하면 옛 내용이나 새 내용 둘 중 하나만 남는다.
 * Windows 에서 다른 프로그램(백신·동기화)이 대상을 붙들고 있어 이름 바꾸기가 거부되면 제자리 쓰기로 물러난다.
 */
export function atomicWrite(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.renameSync(tmp, file);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw err;
      fs.writeFileSync(file, text);
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** 다른 프로그램(백신·동기화·백업)이 잠깐 붙들고 있을 때 다시 읽어 보기까지 쉬는 시간(ms). */
const RETRY_DELAYS = [50, 150, 300, 500];

/**
 * JSON 객체 파일을 읽는다. 결과는 셋 중 하나다.
 *   - 없으면(ENOENT) `missing` — 처음 켠 것
 *   - 내용이 깨졌으면 `corrupt`
 *   - 읽지 못했으면(EBUSY·EPERM·EACCES …) 잠깐씩 다시 해 보고, 그래도 안 되면 **던진다**. 내용은 멀쩡하므로
 *     부르는 쪽이 빈 값으로 보고 덮어쓰면 안 된다.
 * `retry: false` 면 한 번만 읽는다 — 화면이 자주 부르는 곳에서 멈칫하지 않게.
 */
export function readJsonObject(
  file: string,
  { retry = true }: { retry?: boolean } = {},
): { kind: 'ok'; value: Record<string, unknown> } | { kind: 'missing' } | { kind: 'corrupt'; reason: unknown } {
  let text: string;
  for (let tries = 0; ; tries += 1) {
    try {
      text = fs.readFileSync(file, 'utf8');
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return { kind: 'missing' };
      if (!retry || tries >= RETRY_DELAYS.length) {
        throw new Error(
          `${path.basename(file)} 을(를) 읽지 못했습니다 (${code ?? String(err)}). 다른 프로그램이 쓰고 있는지 확인하고 다시 해 주세요: ${file}`,
        );
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_DELAYS[tries]);
    }
  }
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('객체가 아닙니다');
    return { kind: 'ok', value: value as Record<string, unknown> };
  } catch (reason) {
    return { kind: 'corrupt', reason };
  }
}

/**
 * 내용이 깨진 설정 파일을 `<파일>.corrupt-<시각>` 으로 옮겨 둔다 — 기본값으로 덮어쓰기 전에 원본을 남긴다.
 * 파일이 없거나(처음 켠 것) 읽지 못했을 뿐이면(readJsonObject 가 던진다) 부르지 않는다. 옮긴 경로를 돌려주고, 옮기지 못하면 null.
 */
export function quarantine(file: string, reason: unknown): string | null {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = `${file}.corrupt-${stamp}`;
  const why = reason instanceof Error ? reason.message : String(reason);
  try {
    fs.renameSync(file, target);
    console.warn(`${path.basename(file)} 을(를) 읽지 못해 ${target} 으로 옮겨 두었습니다: ${why}`);
    return target;
  } catch (err) {
    console.warn(`${path.basename(file)} 을(를) 읽지 못했고 옮기지도 못했습니다: ${why} / ${err instanceof Error ? err.message : err}`);
    return null;
  }
}
