import { useSyncExternalStore } from 'react';

/**
 * 화면 아래에 떠 있는 것(진행 중인 전송 카드)이 가리는 높이 — TransferHost 가 적고 Screen 이 그만큼 아래를 비운다.
 * 안 그러면 올리는 내내 어느 화면이든 맨 아래 버튼을 끝까지 내려도 누를 수 없다.
 */
let height = 0;
const listeners = new Set<() => void>();

export function setBottomCover(next: number): void {
  const rounded = Math.ceil(next);
  if (rounded === height) return;
  height = rounded;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => height;

export function useBottomCover(): number {
  return useSyncExternalStore(subscribe, read, read);
}
