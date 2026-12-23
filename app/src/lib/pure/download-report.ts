import type { Notice } from './transfer-report';

/**
 * 파일 여럿을 차례로 받고 그 결과를 말로 — 플랫폼 import 가 없는 순수 함수(app/test 가 검사한다). 쓰는 곳은 파일 화면의
 * 「고른 파일 받기」·「새로 온 것 받기」.
 *
 * 예전에는 저장 폴더 고르기를 취소하거나 폴더에 쓰지 못해도 던져진 오류가 아니면 "N개를 받았습니다" 라고 했다. 받은 것과
 * 못 받은 것을 세고, 브라우저에는 시작만 시킬 수 있다는 것(끝났는지는 알 수 없다)도 구별한다.
 */

/** 파일 하나를 받은 결과(lib/files.ts DownloadResult). */
export interface DownloadOutcome {
  ok: boolean;
  /** 저장 폴더 고르기를 취소했다 — 나머지도 같은 것을 다시 묻게 되므로 그만둔다. */
  cancelled?: boolean;
  message: string;
}

export interface DownloadTally {
  total: number;
  /** 받은(브라우저면 시작시킨) 파일 수 */
  received: number;
  cancelled: boolean;
  /** 못 받은 까닭 하나 — 있으면 안내에 붙인다. */
  reason?: string;
  /** 마지막으로 받은 파일의 안내(어느 폴더에 저장했는지) */
  lastMessage?: string;
}

/**
 * 차례로 받는다. 한 번에 여럿을 열면 브라우저가 앞의 이동을 취소하고 선택기가 겹친다 — 사이마다 pause 로 띄운다.
 * 하나가 실패해도 나머지는 계속하고, 사용자가 취소하면 거기서 그만둔다.
 */
export async function runDownloads<T>(
  items: readonly T[],
  download: (item: T) => Promise<DownloadOutcome>,
  pause: () => Promise<void>,
  describeError: (err: unknown) => string | undefined,
): Promise<DownloadTally> {
  const tally: DownloadTally = { total: items.length, received: 0, cancelled: false };
  for (const [index, item] of items.entries()) {
    if (index > 0) await pause();
    try {
      const result = await download(item);
      if (result.ok) {
        tally.received += 1;
        if (result.message) tally.lastMessage = result.message;
        continue;
      }
      if (result.cancelled) {
        tally.cancelled = true;
        break;
      }
      if (result.message) tally.reason = result.message;
    } catch (err) {
      tally.reason = describeError(err) ?? tally.reason;
    }
  }
  return tally;
}

/** 결과 안내와, 정말 다 받았는지(complete — 내 파일함의 「새로 옴」 표시를 지워도 되는지). startedOnly 는 웹. */
export function summarizeDownloads(tally: DownloadTally, startedOnly: boolean): { notice: Notice; complete: boolean } {
  const { total, received, cancelled, reason, lastMessage } = tally;
  const missing = total - received;
  if (missing === 0) {
    return {
      complete: true,
      notice: startedOnly
        ? { tone: 'success', title: `${total}개 받기를 시작했습니다.`, message: '브라우저의 내려받기 목록에서 확인하세요.' }
        : { tone: 'success', title: `${total}개를 받았습니다.`, message: total === 1 ? lastMessage : undefined },
    };
  }
  if (cancelled) {
    return {
      complete: false,
      notice: {
        tone: 'info',
        title: received > 0 ? `받기를 그만뒀습니다 — ${received}/${total}개 받음` : '받지 않았습니다.',
        message: '저장할 폴더를 고르면 받을 수 있습니다.',
      },
    };
  }
  const got = received > 0 ? `${received}개는 ${startedOnly ? '받기를 시작했습니다' : '받았습니다'}.` : '';
  return {
    complete: false,
    notice: {
      tone: 'error',
      title: `${total}개 중 ${missing}개를 받지 못했습니다.`,
      message: [got, reason].filter(Boolean).join('\n') || undefined,
    },
  };
}
