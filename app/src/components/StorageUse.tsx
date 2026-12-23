import type { RepoSummary } from '@listup/shared';
import { describeStorageUse } from '../lib/pure/storage-use';
import { useTheme } from '../theme';
import { Caption } from './ui';

/** 저장소가 쓴 용량. 올릴 수 있는 사람에게는 한도까지, 거의 찼으면 경고 색으로(lib/pure/storage-use.ts). */
export function StorageUse({ repo, maxRepoBytes }: { repo: RepoSummary; maxRepoBytes: number | null | undefined }) {
  const { colors } = useTheme();
  const { label, warn } = describeStorageUse(repo.totalSize, maxRepoBytes, repo.role);
  return <Caption style={warn ? { color: colors.warning, fontWeight: '600' } : undefined}>{label}</Caption>;
}
