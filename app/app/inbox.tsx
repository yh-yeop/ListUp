import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Button, ErrorNotice, Loading, Screen } from '../src/components/ui';
import { ApiError, api } from '../src/api/client';
import { clearLanding } from '../src/lib/landing';
import { spacing } from '../src/theme';

/**
 * 내 파일함으로 가는 문 — 없으면 서버가 만들고(`POST /inbox`), 그 저장소 화면을 연다. 기기 연결·공유로 들어왔을 때와
 * 저장소 목록의 「내 파일함」이 여기를 거친다. 저장소 목록을 밑에 깔아, 뒤로 가면 목록이 나온다.
 */
export default function InboxScreen() {
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    clearLanding();
    setError(null);
    api
      .ensureInbox()
      .then(({ repo }) => {
        if (cancelled) return;
        router.replace('/repos');
        // 같은 차례에 replace·push 를 하면 브라우저 기록에 목록이 남지 않는다(lib/invite-link.ts openJoinedRepo 와 같다).
        setTimeout(() => router.push(`/repo/${repo.id}`), 0);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof ApiError && err.status === 404
            ? '이 서버에는 내 파일함이 없습니다. 서버를 업데이트하면 쓸 수 있습니다.'
            : err instanceof Error
              ? err.message
              : '내 파일함을 열지 못했습니다.',
        );
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (!error) {
    return (
      <View style={{ flex: 1, justifyContent: 'center' }}>
        <Loading label="내 파일함 여는 중…" />
      </View>
    );
  }
  return (
    <Screen>
      <ErrorNotice message={error} onRetry={() => setAttempt((n) => n + 1)} />
      <View style={{ marginTop: spacing.sm }}>
        <Button label="저장소 목록으로" variant="secondary" onPress={() => router.replace('/repos')} full />
      </View>
    </Screen>
  );
}
