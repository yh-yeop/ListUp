import { formatBytes, hasRole, type Role } from '@listup/shared';

/** 이만큼 차면 눈에 띄게 — 올리다 막히기 전에 정리하거나 서버 주인에게 말할 수 있게. */
const WARN_AT = 0.9;

export interface StorageUse {
  label: string;
  warn: boolean;
}

/**
 * 저장소 용량 한 줄 — "3.2 GB / 10 GB". 한도는 올릴 수 있는 사람(편집자 · 소유자)에게만 뜻이 있고, 한도를 알려 주지 않는
 * 옛 서버(API_LEVEL 6 미만)면 쓴 양만. 색만으로 알리지 않게 거의 찼으면 글로도 적는다.
 */
export function describeStorageUse(totalSize: number, maxRepoBytes: number | null | undefined, role: Role | null | undefined): StorageUse {
  const used = formatBytes(totalSize);
  if (!maxRepoBytes || !hasRole(role, 'editor')) return { label: used, warn: false };
  const ratio = totalSize / maxRepoBytes;
  const note = ratio >= 1 ? ' · 가득 참' : ratio >= WARN_AT ? ' · 거의 참' : '';
  return { label: `${used} / ${formatBytes(maxRepoBytes)}${note}`, warn: ratio >= WARN_AT };
}
