/**
 * '더 보기' 로 이어 받은 페이지를, 첫 페이지를 새로 받은 뒤 어떻게 할지(lib/useMorePages.ts). 상세를 보고 돌아올 때마다
 * 화면이 첫 페이지를 다시 받는데, 그때마다 버리면 아래쪽 항목을 하나씩 살펴볼 수가 없다(매번 처음부터 다시 펼쳐야 한다).
 */
export interface FirstPage {
  ids: readonly (string | number)[];
  /** 다음 페이지 커서. 서버가 준 값 그대로 견준다. */
  next: unknown;
}

export type MorePagesPlan =
  /** 첫 페이지가 그대로다 — 이어 받은 것도 그대로 이어진다. */
  | { kind: 'keep' }
  /** 그만큼 다시 받는다. 받는 동안에는 보던 것을 그대로 보인다. */
  | { kind: 'refetch'; pages: number }
  /** 이제 첫 페이지가 전부다. */
  | { kind: 'drop' };

/** live 는 순서는 같아도 항목의 내용이 바뀌는 목록(제안 — 반영·닫힘)인지. 아래쪽 항목의 옛 상태를 남기지 않게 늘 다시 받는다. */
export function planMorePages(before: FirstPage, after: FirstPage, openPages: number, live = false): MorePagesPlan {
  if (openPages <= 0 || after.next === null) return { kind: 'drop' };
  const same =
    before.ids.length === after.ids.length &&
    before.ids.every((id, index) => id === after.ids[index]) &&
    JSON.stringify(before.next) === JSON.stringify(after.next);
  return same && !live ? { kind: 'keep' } : { kind: 'refetch', pages: openPages };
}

/** 첫 페이지 뒤에 이어 받은 것을 붙인다 — 다시 받는 동안 첫 페이지로 밀려 올라온 항목이 두 번 보이지 않게. */
export function joinPages<T>(first: readonly T[], more: readonly T[], idOf: (item: T) => string | number): T[] {
  if (more.length === 0) return [...first];
  const seen = new Set(first.map(idOf));
  return [...first, ...more.filter((item) => !seen.has(idOf(item)))];
}
