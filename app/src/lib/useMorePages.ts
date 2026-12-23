import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { notifyError } from './dialogs';
import { joinPages, planMorePages } from './pure/more-pages';

export interface Page<T, C> {
  items: T[];
  /** 더 볼 게 있으면 다음 요청에 넘길 커서, 없으면 null. */
  next: C | null;
}

export interface MorePages<T, C> {
  /** 첫 페이지 + 이어 받은 페이지. */
  items: T[];
  next: C | null;
  loadingMore: boolean;
  loadMore(): void;
  /** 이어 받은 것을 버린다 — 목록을 바꾸는 동작 뒤 새로고침과 함께. */
  reset(): void;
}

/** 이어 받은 페이지들. first · firstNext 는 어느 첫 페이지에 이은 것인지. */
interface Extra<T, C> {
  key: string;
  first: T[];
  firstNext: C | null;
  pages: number;
  items: T[];
  next: C | null;
}

/**
 * '더 보기' 로 이어 받는 목록. 첫 페이지는 화면의 useAsync 가 받고, 그 뒤 페이지를 여기 모은다.
 * 첫 페이지가 새로 오면(다른 화면에 다녀옴·새로고침) 펼쳐 둔 만큼을 지킨다 — 그대로면 두고, 달라졌으면 같은 수만큼 다시
 * 받는다(lib/pure/more-pages.ts). 필터처럼 다른 목록이 되면 `key` 를 바꿔 버린다.
 */
export function useMorePages<T, C>(
  first: Page<T, C> | null | undefined,
  fetchPage: (cursor: C) => Promise<Page<T, C>>,
  options: {
    idOf: (item: T) => string | number;
    key?: string;
    /** 항목의 내용이 바뀌는 목록 — 첫 페이지가 그대로여도 펼친 페이지를 조용히 다시 받는다. */
    live?: boolean;
  },
): MorePages<T, C> {
  const { idOf, key = '', live = false } = options;
  const [extra, setExtra] = useState<Extra<T, C> | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  /** 첫 페이지가 달라져 펼쳐 둔 만큼 다시 받는 중 — 끝날 때까지 「더 보기」를 막는다(사이가 빌 수 있다). */
  const [refilling, setRefilling] = useState(false);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const extraRef = useRef(extra);
  extraRef.current = extra;
  /** 다시 받기의 차례 — 더 새것이 시작됐거나 버려졌으면 늦게 온 것을 쓰지 않는다. */
  const turn = useRef(0);

  const firstItems = first?.items;
  const current = extra && extra.key === key && first?.next ? extra : null;
  const items = joinPages(firstItems ?? [], current?.items ?? [], idOf);
  const next = current ? current.next : (first?.next ?? null);

  // 다른 목록이 됐다 — 되돌아왔을 때 옛것이 되살아나지 않게 바로 버린다.
  useEffect(() => {
    turn.current += 1;
    setExtra(null);
    setRefilling(false);
  }, [key]);

  useEffect(() => {
    // 받는 중이던 「더 보기」·다시 받기는 옛 첫 페이지에 이은 것이라 버린다.
    const mine = ++turn.current;
    const open = extraRef.current;
    if (!first || !open || open.key !== key || open.first === first.items) return;
    const plan = planMorePages(
      { ids: open.first.map(idOf), next: open.firstNext },
      { ids: first.items.map(idOf), next: first.next },
      open.pages,
      live,
    );
    if (plan.kind === 'drop') {
      setExtra(null);
      setRefilling(false);
      return;
    }
    const base = { key, first: first.items, firstNext: first.next };
    setExtra({ ...open, ...base });
    if (plan.kind === 'keep') {
      setRefilling(false);
      return;
    }
    setRefilling(true);
    void (async () => {
      const collected: T[] = [];
      let cursor = first.next;
      let pages = 0;
      try {
        while (pages < plan.pages && cursor !== null) {
          const page = await fetchRef.current(cursor);
          if (mine !== turn.current) return;
          collected.push(...page.items);
          cursor = page.next;
          pages += 1;
        }
        setExtra({ ...base, pages, items: collected, next: cursor });
      } catch {
        // 못 받으면 첫 페이지만 남긴다 — 옛 것을 두면 사이가 빈 목록이 멀쩡한 목록처럼 보인다. 「더 보기」로 다시 받을 수 있다.
        if (mine === turn.current) setExtra(null);
      } finally {
        if (mine === turn.current) setRefilling(false);
      }
    })();
    // 첫 페이지가 새로 왔을 때만 — 나머지는 그때의 값으로 충분하다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstItems]);

  async function loadMore() {
    if (!first || next === null || loadingMore || refilling) return;
    setLoadingMore(true);
    const mine = turn.current;
    try {
      const page = await fetchRef.current(next);
      // 그 사이 첫 페이지가 바뀌었다 — 어디에 이을지 모르므로 버린다. 버튼은 그대로 있다.
      if (mine !== turn.current) return;
      setExtra({
        key,
        first: first.items,
        firstNext: first.next,
        pages: (current?.pages ?? 0) + 1,
        items: [...(current?.items ?? []), ...page.items],
        next: page.next,
      });
    } catch (err) {
      notifyError(err instanceof ApiError ? err.message : '더 불러오지 못했습니다.');
    } finally {
      setLoadingMore(false);
    }
  }

  return {
    items,
    next,
    loadingMore: loadingMore || refilling,
    loadMore: () => void loadMore(),
    reset: () => {
      turn.current += 1;
      setExtra(null);
      setRefilling(false);
    },
  };
}
