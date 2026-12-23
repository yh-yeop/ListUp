import type { TransferPhase } from './transfer-report';

/**
 * 파일 여러 개를 어떤 차례로 올릴지 — 플랫폼 import 가 없는 순수 함수(app/test 가 가짜 업로더로 검사한다). 쓰는 곳은
 * lib/transfer.ts 의 uploadMany.
 *
 * 파일마다 세션 만들기·조각·완료로 요청이 세 번 오가서, 하나씩 하면 작은 파일 수백 개짜리 폴더는 거의 기다리기만 한다.
 * 작은 파일은 몇 개를 함께 보내고, 큰 파일은 혼자 보낸다 — 조각(8MB)을 여럿 메모리에 올리지 않고, 끊겼을 때 여러 큰
 * 파일이 어중간하게 남지 않게.
 */

/** 함께 보내는 파일 수. */
export const PARALLEL_FILES = 3;
/** 이 크기까지가 함께 보내는 작은 파일. */
export const SMALL_FILE_BYTES = 2 * 1024 * 1024;

/** 파일 하나가 실패한 까닭 — 나머지를 어떻게 할지가 다르다. */
export type UploadFailureKind =
  /** 사용자가 멈췄다(실패가 아니다) */
  | 'cancelled'
  /** 연결이 오래 끊겼다 — 나머지도 보내지 않는다 */
  | 'offline'
  /** 권한이 없다 — 나머지도 같은 이유로 안 된다 */
  | 'denied'
  /** 이 파일만의 문제 */
  | 'failed';

export interface QueueProgress {
  sentBytes: number;
  totalBytes: number;
  doneFiles: number;
  totalFiles: number;
  /** 지금 함께 보내는 파일 수 */
  activeFiles: number;
  current: string;
  phase: Extract<TransferPhase, 'sending' | 'finishing'>;
}

export interface QueueInput<T, R> {
  items: readonly T[];
  describe(item: T): { name: string; size: number };
  upload(item: T, onSent: (bytes: number, phase: QueueProgress['phase']) => void): Promise<R>;
  classify(err: unknown): { kind: UploadFailureKind; message: string };
  isCancelled(): boolean;
  onProgress(progress: QueueProgress): void;
  parallel?: number;
  smallBytes?: number;
}

export interface QueueOutcome<T, R> {
  /** 올린 것 — 끝난 차례가 아니라 items 의 차례 */
  uploaded: { item: T; result: R }[];
  failures: { item: T; message: string }[];
  /** 멈춰서 보내지 않았거나 끊은 파일이 있다. 그 파일들은 uploaded 에도 failures 에도 없다. */
  cancelled: boolean;
  offline: boolean;
}

const REST_MESSAGE = { offline: '연결이 끊겨 보내지 못했습니다', denied: '권한 없음' } as const;

export async function runUploadQueue<T, R>(input: QueueInput<T, R>): Promise<QueueOutcome<T, R>> {
  const { items, parallel = PARALLEL_FILES, smallBytes = SMALL_FILE_BYTES } = input;
  const infos = items.map((item) => input.describe(item));
  const totalBytes = infos.reduce((sum, info) => sum + info.size, 0);

  type Settled = { ok: true; result: R } | { ok: false; message: string };
  const settled: (Settled | undefined)[] = items.map(() => undefined);
  /** 보내는 중인 파일 — 번호 → 보낸 바이트·단계. 시작한 차례가 곧 번호 차례다. */
  const active = new Map<number, { sent: number; phase: QueueProgress['phase'] }>();
  const running = new Map<number, Promise<void>>();
  let next = 0;
  let doneFiles = 0;
  let doneBytes = 0;
  let shown = 0;
  const state: { stop: 'cancelled' | 'offline' | 'denied' | null; cancelled: boolean; offline: boolean } = {
    stop: null,
    cancelled: false,
    offline: false,
  };

  const report = () => {
    let sent = doneBytes;
    for (const [index, file] of active) sent += Math.min(file.sent, infos[index].size);
    // 끊긴 뒤 서버가 받은 위치로 돌아가면 줄어들 수 있다 — 카드의 막대는 뒤로 가지 않게 한다.
    shown = Math.max(shown, sent);
    const [first] = active.keys();
    input.onProgress({
      sentBytes: shown,
      totalBytes,
      doneFiles,
      totalFiles: items.length,
      activeFiles: active.size,
      // 가장 먼저 시작한 파일 — 함께 보내는 파일의 이름이 번갈아 깜박이지 않게.
      current: first === undefined ? '' : infos[first].name,
      phase: active.size > 0 && [...active.values()].every((file) => file.phase === 'finishing') ? 'finishing' : 'sending',
    });
  };

  const start = (index: number) => {
    active.set(index, { sent: 0, phase: 'sending' });
    report();
    const run = async () => {
      try {
        const result = await input.upload(items[index], (sent, phase) => {
          active.set(index, { sent, phase });
          report();
        });
        settled[index] = { ok: true, result };
      } catch (err) {
        const { kind, message } = input.classify(err);
        if (kind === 'cancelled') state.cancelled = true;
        else settled[index] = { ok: false, message };
        if (kind === 'offline') state.offline = true;
        if (kind !== 'failed') state.stop ??= kind;
      }
      active.delete(index);
      running.delete(index);
      doneBytes += infos[index].size;
      doneFiles += 1;
    };
    running.set(index, run());
  };

  const isSmall = (index: number) => infos[index].size <= smallBytes;
  /** 다음 파일을 지금 시작해도 되는지 — 혼자이거나, 작은 파일끼리 자리가 남았을 때. */
  const canStart = () =>
    running.size === 0 || (isSmall(next) && running.size < parallel && [...running.keys()].every(isSmall));

  for (;;) {
    while (state.stop === null && next < items.length && canStart()) {
      if (input.isCancelled()) {
        state.cancelled = true;
        state.stop = 'cancelled';
        break;
      }
      start(next);
      next += 1;
    }
    if (running.size === 0) break;
    // 하나가 끊기거나 막혀도 이미 보내던 것은 끝까지 기다린다 — 올라간 파일을 버리지 않는다.
    await Promise.race(running.values());
  }

  const { stop, cancelled, offline } = state;
  const outcome: QueueOutcome<T, R> = { uploaded: [], failures: [], cancelled, offline };
  for (const [index, file] of settled.entries()) {
    if (file?.ok) outcome.uploaded.push({ item: items[index], result: file.result });
    else if (file) outcome.failures.push({ item: items[index], message: file.message });
    else if (index >= next && !cancelled && (stop === 'offline' || stop === 'denied')) {
      outcome.failures.push({ item: items[index], message: REST_MESSAGE[stop] });
    }
  }
  return outcome;
}
