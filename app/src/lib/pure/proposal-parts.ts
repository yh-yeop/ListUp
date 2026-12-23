import { MAX_PROPOSAL_CHANGES, MAX_PROPOSAL_TITLE_LENGTH } from '@listup/shared';
import { fitMessage } from './fit-message';

/**
 * 제안 하나에는 파일을 MAX_PROPOSAL_CHANGES 개까지만 담을 수 있다(서버 routes/proposals.ts 가 400 으로 거절). 앱이 한꺼번에
 * 만드는 제안(내 폴더에서 올리기·휴지통 묶음 되돌리기)은 넘으면 여러 개로 나눈다 — 순수 함수(app/test 가 검사한다).
 */

export interface ProposalPart<T> {
  title: string;
  changes: T[];
}

/** 몇 개의 제안이 되는지 — 올리기 전 확인창이 미리 알린다. */
export function proposalPartCount(files: number, max = MAX_PROPOSAL_CHANGES): number {
  return Math.max(1, Math.ceil(files / max));
}

/** 변경을 차례대로 나눈다. 여럿이면 제목 끝에 「(1/3)」 — 제목이 한도를 넘어도 번호는 남는다. */
export function splitProposal<T>(title: string, changes: readonly T[], max = MAX_PROPOSAL_CHANGES): ProposalPart<T>[] {
  const count = proposalPartCount(changes.length, max);
  if (count === 1) return [{ title: fitMessage(title, MAX_PROPOSAL_TITLE_LENGTH), changes: [...changes] }];
  return Array.from({ length: count }, (_, index) => {
    const suffix = ` (${index + 1}/${count})`;
    return {
      title: fitMessage(title, MAX_PROPOSAL_TITLE_LENGTH - suffix.length) + suffix,
      changes: changes.slice(index * max, (index + 1) * max),
    };
  });
}

/** 나눠 만든 결과. failure 가 있으면 앞의 제안(created)은 남아 있고 left 개 파일이 담기지 않았다. */
export interface PartedResult<P> {
  created: P[];
  failure: { error: unknown; left: number } | null;
}

/**
 * 나눈 제안을 차례로 만든다. 첫 제안부터 실패하면 그대로 던지고(아무것도 만들지 않았다), 도중에 실패하면 거기서 멈춰
 * 만든 것과 남은 파일 수를 돌려준다 — 이미 만든 제안을 없던 일로 말하지 않게.
 */
export async function createInParts<T, P>(
  parts: readonly ProposalPart<T>[],
  create: (part: ProposalPart<T>) => Promise<P>,
): Promise<PartedResult<P>> {
  const created: P[] = [];
  for (const [index, part] of parts.entries()) {
    try {
      created.push(await create(part));
    } catch (error) {
      if (created.length === 0) throw error;
      return { created, failure: { error, left: parts.slice(index).reduce((sum, rest) => sum + rest.changes.length, 0) } };
    }
  }
  return { created, failure: null };
}

/** 손으로 담는 제안(변경 제안 만들기)이 한도를 넘을 때의 안내. 넘지 않으면 null. */
export function describeTooManyChanges(count: number, max = MAX_PROPOSAL_CHANGES): string | null {
  if (count <= max) return null;
  return `제안 하나에는 파일을 ${max}개까지 담을 수 있는데 ${count}개가 됩니다. ${count - max}개를 빼고 제안을 나눠 올려 주세요.`;
}
