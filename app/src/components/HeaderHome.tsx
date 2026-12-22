import { router } from 'expo-router';
import { IconButton } from './ui';

/** 저장소 탭으로 오가는 화면들 — 여기서 위는 저장소 목록이다. 그 밖의 저장소 화면(휴지통·버전·미리 보기 …)은 저장소. */
const REPO_TABS = new Set(['index', 'proposals', 'members', 'invites', 'history'].map((name) => `repo/[repoId]/${name}`));

/**
 * 돌아갈 화면이 없을 때 머리글 왼쪽에 두는 버튼(_layout). 새로고침한 화면이나 받은 링크로 연 화면이 막다른 길이 되지 않게 한다.
 * 첫 화면('/')은 index 가 로그인 상태를 보고 목록·로그인으로 보낸다.
 */
export function HeaderHome({ routeName, repoId }: { routeName: string; repoId?: string }) {
  const toRepo = repoId !== undefined && routeName.startsWith('repo/') && !REPO_TABS.has(routeName);
  return (
    <IconButton
      icon={toRepo ? 'arrow-back' : 'home-outline'}
      label={toRepo ? '저장소로' : '첫 화면으로'}
      onPress={() => router.replace(toRepo ? `/repo/${repoId}` : '/')}
    />
  );
}
