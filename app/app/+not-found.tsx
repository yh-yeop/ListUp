import { Stack, router } from 'expo-router';
import { Button, Card, EmptyState, Screen } from '../src/components/ui';

/** 없는 주소 — 잘못 옮겨 적은 링크나 옛 북마크. 어디로 갈지는 index 가 로그인 상태를 보고 정한다. */
export default function NotFoundScreen() {
  return (
    <Screen>
      <Stack.Screen options={{ title: '없는 주소' }} />
      <Card>
        <EmptyState
          icon="compass-outline"
          title="이 주소에는 화면이 없습니다"
          description="링크가 잘렸거나 옛 주소일 수 있습니다. 초대 링크였다면 보낸 사람에게 다시 받아 주세요."
          action={<Button label="첫 화면으로" icon="home-outline" onPress={() => router.replace('/')} />}
        />
      </Card>
    </Screen>
  );
}
