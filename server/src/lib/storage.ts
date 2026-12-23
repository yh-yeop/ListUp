import { createHash, type Hash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { StalledUpload, conflict, diskFull, tooLarge } from './errors.ts';

export interface StoredBlob {
  hash: string;
  size: number;
}

/**
 * 다 받아 해시까지 구했지만 아직 자기 자리에 놓지 않은 파일. DB 행을 쓰는 트랜잭션 끝에서 `place` 로 놓고
 * (services/blobs.ts recordBlob), 그 뒤에는 성패와 상관없이 `discard` 로 남은 임시 파일을 치운다.
 */
export interface StagedBlob extends StoredBlob {
  tmpPath: string;
}

/** 나눠 올리기를 다 받은 결과. `rehashed` 는 이어 계산한 해시가 없어 세션 파일을 처음부터 다시 읽었는지. */
export interface CompletedSession extends StagedBlob {
  rehashed: boolean;
}

/**
 * 보내는 쪽이 멈춘 스트림을 끊는다 — 폰이 와이파이에서 LTE 로 넘어가면 옛 연결은 끊겼다는 신호 없이 열린 채로 남아,
 * 그 요청이 쥔 세션 잠금 때문에 새 연결의 재시도가 모두 409 가 된다. 다음 바이트를 **기다리는 동안만** 잰다 — 디스크가
 * 느려 우리가 안 읽는 시간은 보내는 쪽 탓이 아니다.
 */
function watchIdle(stream: Readable, idleMs: number): { chunks: AsyncIterable<Buffer>; stalled: () => boolean } {
  let stalled = false;
  const chunks = async function* () {
    const wait = () =>
      setTimeout(() => {
        stalled = true;
        stream.destroy();
      }, idleMs);
    let timer = wait();
    try {
      for await (const chunk of stream) {
        clearTimeout(timer);
        yield chunk as Buffer;
        timer = wait();
      }
    } finally {
      clearTimeout(timer);
    }
  };
  return { chunks: chunks(), stalled: () => stalled };
}

/** 서버가 DB 와 일시 파일을 쓰도록 디스크에 남기는 여유. 올리기와 백업이 이만큼은 채우지 않는다. */
export const DISK_RESERVE_BYTES = 200 * 1024 * 1024;

/**
 * 콘텐츠 주소 파일 저장소.
 * 경로는 `<root>/ab/cd/<hash>` — 한 디렉터리에 파일이 몰리지 않게 두 단계로 쪼갠다.
 * 같은 내용은 한 번만 저장되므로, 저장소를 옮겨도 실제 바이트는 중복되지 않는다.
 */
export class BlobStore {
  /**
   * 나눠 올리기 세션별로 받은 데까지 이어 계산한 해시. complete 때 큰 파일을 처음부터 다시 읽지 않으려고
   * 둔다(2GB 면 수 초 — 그동안 앱은 응답을 못 받아 타임아웃 날 수 있다). 메모리에만 있으므로 서버를
   * 다시 켜거나 순서가 어긋나면 비고, 그때는 completeSession 이 전체를 다시 읽는다.
   */
  private readonly hashers = new Map<string, { hasher: Hash; bytes: number }>();

  /** 받는 중에 이만큼 한 바이트도 안 오면 그 요청을 끊는다(ms). 시험에서 줄인다. */
  receiveIdleMs = 30_000;

  /**
   * 올리기를 받은 뒤에도 남겨 둘 디스크 여유(바이트). 끝까지 채우면 SQLite 가 못 써 로그인·지우기까지 멈춘다. 시험에서 바꾼다.
   */
  freeSpaceReserve = DISK_RESERVE_BYTES;

  /** 방금 `place` 가 임시 파일을 옮겨 놓은 것 — 트랜잭션이 커밋에 실패하면 `unplace` 가 되돌린다. */
  private readonly moved = new WeakSet<StagedBlob>();

  constructor(private readonly root: string) {}

  pathFor(hash: string): string {
    return path.join(this.root, hash.slice(0, 2), hash.slice(2, 4), hash);
  }

  private get tmpDir(): string {
    return path.join(this.root, 'tmp');
  }

  async has(hash: string): Promise<boolean> {
    try {
      await fsp.access(this.pathFor(hash));
      return true;
    } catch {
      return false;
    }
  }

  /** `size` 바이트를 받고도 디스크 여유가 남는지 — 안 남으면 받기 전에 413. 여유를 알 수 없으면(statfs 실패) 넘어간다. */
  async assertRoom(size: number): Promise<void> {
    let free: number;
    try {
      // 첫 업로드 전에는 폴더가 아직 없다.
      await fsp.mkdir(this.tmpDir, { recursive: true });
      const stat = await fsp.statfs(this.root);
      free = stat.bavail * stat.bsize;
    } catch {
      return;
    }
    if (free - size < this.freeSpaceReserve) throw diskFull();
  }

  /** 스트림을 임시 파일에 받아 해시를 구한다. 자리에 놓는 것은 `place` — DB 행과 한 트랜잭션에서. */
  async writeStream(stream: Readable, maxBytes: number): Promise<StagedBlob> {
    await fsp.mkdir(this.tmpDir, { recursive: true });
    const tmpPath = path.join(
      this.tmpDir,
      `up_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`,
    );

    const hasher = createHash('sha256');
    let size = 0;
    let overflow = false;
    const limitError = () =>
      tooLarge(`파일이 너무 큽니다. 최대 ${Math.floor(maxBytes / 1024 / 1024)}MB.`);

    const incoming = watchIdle(stream, this.receiveIdleMs);
    const counter = async function* () {
      for await (const chunk of incoming.chunks) {
        size += chunk.length;
        if (size > maxBytes) {
          overflow = true;
          throw limitError();
        }
        hasher.update(chunk);
        yield chunk;
      }
    };

    try {
      // flush: 닫기 전에 fsync 해서 크래시·정전 뒤에 rename 된 파일이 비어 있지 않게 한다.
      await pipeline(stream, counter, fs.createWriteStream(tmpPath, { flush: true }));
      // @fastify/multipart 는 한도에 닿으면 에러 없이 스트림을 자르고 truncated 만 세운다
      // (throwFileSizeLimit 은 toBuffer() 경로에서만 동작). 잘린 파일을 커밋하면 안 된다.
      if ((stream as { truncated?: boolean }).truncated === true) {
        overflow = true;
        throw limitError();
      }
    } catch (err) {
      await fsp.rm(tmpPath, { force: true });
      if (overflow) throw limitError();
      if (incoming.stalled()) throw new StalledUpload();
      throw err;
    }

    return { hash: hasher.digest('hex'), size, tmpPath };
  }

  /**
   * 다 받은 파일을 콘텐츠 주소 자리에 놓는다. **DB 행을 쓰는 IMMEDIATE 트랜잭션의 마지막에** 부른다 — 파일을 지우는 GC 도
   * 같은 쓰기 잠금 안에서 지우므로, 파일과 행이 늘 함께 생기고 함께 사라진다(다른 프로세스의 `npm run gc` 까지).
   * 그래서 동기다: 비동기면 트랜잭션이 열린 채 다른 요청이 끼어든다.
   */
  place(staged: StagedBlob): void {
    const finalPath = this.pathFor(staged.hash);
    // 이미 존재하면 내용이 같으므로 굳이 덮어쓰지 않는다.
    // 단, 크기가 다르면(이전 쓰기가 중간에 끊긴 손상본) 방금 받은 것으로 교체한다.
    if (fs.statSync(finalPath, { throwIfNoEntry: false })?.size === staged.size) return;
    fs.mkdirSync(path.dirname(finalPath), { recursive: true });
    fs.renameSync(staged.tmpPath, finalPath);
    this.moved.add(staged);
  }

  /** `place` 뒤 커밋이 실패했을 때 파일을 임시 자리로 되돌린다 — 나눠 올리기 세션이 complete 를 다시 부를 수 있게. */
  unplace(staged: StagedBlob): void {
    if (!this.moved.delete(staged)) return;
    try {
      fs.renameSync(this.pathFor(staged.hash), staged.tmpPath);
    } catch {
      // 되돌리지 못하면 행 없는 파일로 남고 GC 가 줍는다.
    }
  }

  /** 남은 임시 파일을 지운다. `place` 가 옮겨 갔으면 아무 일도 없다. 못 지워도 올리기는 끝난 것이다 — 기동 때 치운다. */
  async discard(staged: StagedBlob): Promise<void> {
    await fsp.rm(staged.tmpPath, { force: true }).catch(() => {});
  }

  // -------------------------------------------------------------------------
  // 나눠 올리기 세션 — 조각을 임시 파일(tmp/session_<id>)에 이어 붙이고, 다 받으면 해시를 구해 옮긴다.
  // -------------------------------------------------------------------------

  private sessionPath(id: string): string {
    return path.join(this.tmpDir, `session_${id}`);
  }

  /** 빈 세션 파일을 만든다. */
  async createSession(id: string): Promise<void> {
    await fsp.mkdir(this.tmpDir, { recursive: true });
    await fsp.writeFile(this.sessionPath(id), '');
    this.hashers.set(id, { hasher: createHash('sha256'), bytes: 0 });
  }

  /**
   * offset 에서부터 조각을 이어 붙이고 새 길이를 돌려준다. 받기 전에 파일을 offset 으로 잘라,
   * 앞선 요청이 쓰다가 끊겨 남긴 꼬리가 섞이지 않게 한다. maxBytes 를 넘으면 413.
   */
  async appendChunk(id: string, offset: number, stream: Readable, maxBytes: number): Promise<number> {
    const filePath = this.sessionPath(id);
    await fsp.truncate(filePath, offset);
    // 이어 계산은 해시가 정확히 offset 까지일 때만. 조각은 복사본(trial)에 먹이고 다 받은 뒤에야
    // 바꿔 끼우므로, 끊긴 조각을 같은 offset 에서 다시 보내도 이어 계산이 그대로 살아 있다.
    const entry = this.hashers.get(id);
    const trial = entry && entry.bytes === offset ? entry.hasher.copy() : null;
    if (!trial) this.hashers.delete(id);
    let received = 0;
    const incoming = watchIdle(stream, this.receiveIdleMs);
    const counter = async function* () {
      for await (const chunk of incoming.chunks) {
        received += chunk.length;
        if (received > maxBytes) throw tooLarge('조각이 너무 큽니다.');
        trial?.update(chunk);
        yield chunk;
      }
    };
    try {
      await pipeline(stream, counter, fs.createWriteStream(filePath, { flags: 'r+', start: offset, flush: true }));
    } catch (err) {
      // 반쯤 쓴 조각은 버린다 — 다음 요청이 같은 offset 에서 다시 보낸다. 해시는 이전 상태 그대로.
      await fsp.truncate(filePath, offset).catch(() => {});
      if (incoming.stalled()) throw conflict('조각을 보내던 연결이 멈춰 받기를 그만뒀습니다.', { received: offset });
      throw err;
    }
    if (trial) this.hashers.set(id, { hasher: trial, bytes: offset + received });
    return offset + received;
  }

  /**
   * 다 받은 세션 파일의 해시를 구한다. 이어 계산한 해시가 끝(size)까지 와 있으면 그것을 쓰고, 아니면(서버 재시작·순서
   * 어긋남) 파일을 처음부터 다시 읽는다. 세션 파일과 이어 계산은 그대로 둔다 — 놓다가 실패하면 다시 부를 수 있게.
   * 끝났으면 `removeSession`.
   */
  async completeSession(id: string, size: number): Promise<CompletedSession> {
    const tmpPath = this.sessionPath(id);
    const stat = await fsp.stat(tmpPath);
    if (stat.size !== size) throw new Error(`세션 파일 크기가 기록과 다릅니다 (${stat.size} ≠ ${size}).`);
    const entry = this.hashers.get(id);
    if (entry && entry.bytes === size) {
      return { hash: entry.hasher.copy().digest('hex'), size, tmpPath, rehashed: false };
    }
    const hasher = createHash('sha256');
    await pipeline(fs.createReadStream(tmpPath), async function* (source: AsyncIterable<Buffer>) {
      for await (const chunk of source) hasher.update(chunk);
    });
    return { hash: hasher.digest('hex'), size, tmpPath, rehashed: true };
  }

  /** 세션 파일과 이어 계산을 놓는다 — 취소했거나, 끝나서 파일이 자리로 옮겨 간 뒤. */
  async removeSession(id: string): Promise<void> {
    this.hashers.delete(id);
    await fsp.rm(this.sessionPath(id), { force: true });
  }

  /** 이어 계산 중인 세션 수 — 시험에서 정리 누수를 본다. */
  get trackedSessions(): number {
    return this.hashers.size;
  }

  /** range 를 주면 그 구간만(end 포함). */
  createReadStream(hash: string, range?: { start: number; end: number }): fs.ReadStream {
    return fs.createReadStream(this.pathFor(hash), range);
  }

  /** blob 파일 제거. `place` 와 같은 이유로 동기 — DB 에 행이 없음을 확인한 IMMEDIATE 트랜잭션 안에서만 부른다. */
  removeSync(hash: string): void {
    fs.rmSync(this.pathFor(hash), { force: true });
  }

  /**
   * 업로드가 끊겨 남은 임시 파일(`tmp/up_*`) 중 maxAgeMs 보다 오래된 것을 지우고 개수를 돌려준다.
   * 기동 시 한 번 부르는 용도라 동기다. 임시 디렉터리가 아직 없으면 0.
   */
  cleanupTemp(maxAgeMs: number): number {
    let names: string[];
    try {
      names = fs.readdirSync(this.tmpDir);
    } catch {
      return 0;
    }
    const cutoff = Date.now() - maxAgeMs;
    let removed = 0;
    for (const name of names) {
      if (!name.startsWith('up_')) continue;
      const filePath = path.join(this.tmpDir, name);
      try {
        if (fs.statSync(filePath).mtimeMs < cutoff) {
          fs.rmSync(filePath, { force: true });
          removed += 1;
        }
      } catch {
        // 진행 중인 업로드가 방금 옮겨 갔을 수 있다 — 건너뛴다.
      }
    }
    return removed;
  }
}
