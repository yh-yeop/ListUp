import { MAX_DESCRIPTION_LENGTH } from '@listup/shared';
import { ApiError, api } from '../api/client';
import { describeStale } from './pure/bulk-move';
import { withPathList } from './pure/fit-message';
import { createInParts, splitProposal } from './pure/proposal-parts';

/** 제안 설명의 한도 — 서버 routes/proposals.ts 와 같다. */
const MAX_PROPOSAL_DESCRIPTION = MAX_DESCRIPTION_LENGTH * 4;

/**
 * 되돌리기 — 이력에 있던 내용(blobHash)으로 그 경로를 다시 반영한다. 파일을 다시 올리지 않는다.
 * 서버는 이 저장소 이력에 있던 내용이면 커밋·제안에 받아 준다.
 * `expect` 는 화면에서 본 그 경로의 지금 내용(없던 파일이면 null) — 그 사이 다른 사람이 올린 파일을 옛 내용으로 덮지
 * 않는다(409 `details.stale`).
 * - 편집자: 커밋 하나로 바로 반영
 * - 열람자: 같은 내용으로 변경 제안을 만든다(편집자가 확인한 뒤 반영). 한 제안에 다 담기지 않으면 여러 개로 나눈다 —
 *   도중에 막히면 앞의 제안은 남고 left 가 담지 못한 파일 수
 */
export async function restoreFiles(
  repoId: string,
  changes: { path: string; blobHash: string; expect: string | null }[],
  { isEditor, message }: { isEditor: boolean; message: string },
): Promise<{ kind: 'commit' } | { kind: 'proposal'; proposalIds: string[]; left: number }> {
  if (isEditor) {
    await api.commitFiles(repoId, changes, message);
    return { kind: 'commit' };
  }
  const { created, failure } = await createInParts(splitProposal(message, changes), async (part) => {
    const { proposal } = await api.createProposal(repoId, {
      title: part.title,
      // 제목의 경로는 한도에 맞춰 줄어들 수 있다 — 온전한 경로는 설명에.
      description: withPathList(
        '변경 이력에 있던 내용으로 되돌립니다.',
        part.changes.map((change) => change.path),
        MAX_PROPOSAL_DESCRIPTION,
      ),
      // 제안은 반영할 때 서버가 충돌을 본다.
      changes: part.changes.map(({ path, blobHash }) => ({ path, blobHash })),
    });
    return proposal.id;
  });
  return { kind: 'proposal', proposalIds: created, left: failure?.left ?? 0 };
}

/** 이 기능이 없는 옛 서버(1.4 까지)인지 — 없는 경로는 404 다. 저장소 화면 안이라 저장소는 있다. */
export function isMissingFeature(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

export const MISSING_FEATURE_MESSAGE =
  '이 서버에는 아직 이 기능이 없습니다. 서버 주인에게 ListUp 서버를 1.5 이상으로 업데이트해 달라고 부탁하세요.';

/** 되돌리기 실패의 이유 — 그 사이 바뀐 파일 때문이면 어느 파일인지도. */
export function withStale(err: ApiError): string {
  return [err.message, describeStale(err.details)].filter(Boolean).join('\n');
}
