import type { ErrorBoundaryProps } from 'expo-router';
import { useEffect } from 'react';
import { View } from 'react-native';
import { recordCaughtError } from '../lib/telemetry';
import { spacing, useTheme } from '../theme';
import { Button, Caption, EmptyState } from './ui';

/**
 * 화면을 그리다 난 오류 — 흰 화면 대신 무슨 일인지와 다시 열 길을 보인다(_layout 의 ErrorBoundary).
 * 실행 기록에 동의한 기기에서만 오류를 센다. 스택이 없는 자리라 SafeArea·router 에 기대지 않는다.
 */
export function CrashScreen({ error, retry }: ErrorBoundaryProps) {
  const { colors } = useTheme();
  useEffect(() => recordCaughtError(error), [error]);
  return (
    <View style={{ flex: 1, justifyContent: 'center', padding: spacing.lg, backgroundColor: colors.bg }}>
      <EmptyState
        icon="alert-circle-outline"
        title="화면을 여는 중 문제가 생겼습니다"
        description="올린 파일과 계정은 서버에 그대로 있습니다. 다시 열어도 같으면 앱을 껐다 켜 주세요."
        action={<Button label="다시 열기" icon="refresh" onPress={() => void retry()} />}
      />
      <Caption style={{ textAlign: 'center' }} numberOfLines={3}>
        {error.message}
      </Caption>
    </View>
  );
}
