import type { ProposalChange } from '@listup/shared';

/**
 * 충돌한 제안을 지금 저장소에 맞춰 다시 제안할 내용으로(제안 상세의 「최신 상태로 다시 제안」). 제안에 담긴 파일은 서버에
 * 그대로 있어 다시 올리지 않고 같은 blobHash 로 새 제안을 만든다 — 서버는 새 제안을 지금 저장소 기준으로 다시 잰다.
 */
export interface Reproposal {
  changes: { path: string; blobHash: string | null }[];
  /** 제안한 뒤 남이 바꿨거나 새로 올린 파일 — 내 내용으로 덮어쓰게 된다. */
  overwrites: string[];
  /** 제안한 뒤 남이 바꾼 파일인데 이 제안이 지운다. */
  deletesNewer: string[];
}

/** `head` 는 지금 저장소의 경로 → 내용(blobHash). */
export function planReproposal(
  changes: readonly Pick<ProposalChange, 'path' | 'blobHash' | 'baseBlobHash'>[],
  head: ReadonlyMap<string, string>,
): Reproposal {
  const plan: Reproposal = { changes: [], overwrites: [], deletesNewer: [] };
  for (const { path, blobHash, baseBlobHash } of changes) {
    const now = head.get(path) ?? null;
    // 이미 지워진 것을 지우거나 이미 같은 내용이면 할 일이 없다 — 남겨 두면 서버가 제안 전체를 거절한다.
    if (now === blobHash) continue;
    plan.changes.push({ path, blobHash });
    if (now === null || now === baseBlobHash) continue;
    (blobHash === null ? plan.deletesNewer : plan.overwrites).push(path);
  }
  return plan;
}

const MAX_NAMES = 5;
const names = (paths: string[]) =>
  `${paths.slice(0, MAX_NAMES).join(', ')}${paths.length > MAX_NAMES ? ` 외 ${paths.length - MAX_NAMES}개` : ''}`;

/** 다시 제안하기 전에 묻는 말 — 남의 새 내용을 덮거나 지우게 되면 어느 파일인지 적는다. */
export function describeReproposal(plan: Reproposal, number: number): string {
  const lines = [`변경 ${plan.changes.length}개를 지금 저장소 기준으로 새로 제안하고, 이 제안(#${number})은 닫습니다.`];
  if (plan.overwrites.length > 0) {
    lines.push(`반영되면 그 사이 바뀐 파일 ${plan.overwrites.length}개를 내 내용으로 덮어씁니다: ${names(plan.overwrites)}`);
  }
  if (plan.deletesNewer.length > 0) {
    lines.push(`반영되면 그 사이 바뀐 파일 ${plan.deletesNewer.length}개를 지웁니다: ${names(plan.deletesNewer)}`);
  }
  return lines.join('\n\n');
}
