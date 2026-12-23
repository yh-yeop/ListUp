import { router } from 'expo-router';
import { Alert, Platform } from 'react-native';
import { isConnectionProblem } from './connection-error';
import { describeStale } from './pure/bulk-move';
import { showToast, type ToastAction, type ToastTone } from './toast';

/**
 * 확인 대화상자. react-native-web 의 Alert 는 버튼을 지원하지 않으므로
 * 웹에서는 브라우저 confirm 을 쓴다.
 */
export function confirmAction(options: {
  title: string;
  message?: string;
  confirmLabel?: string;
  /** 네이티브의 왼쪽 버튼 글자. 웹의 confirm 은 늘 「취소」라, 뜻이 다르면 message 에 적는다. */
  cancelLabel?: string;
  destructive?: boolean;
}): Promise<boolean> {
  const { title, message, confirmLabel = '확인', cancelLabel = '취소', destructive } = options;

  if (Platform.OS === 'web') {
    const text = message ? `${title}\n\n${message}` : title;
    return Promise.resolve(
      typeof globalThis.confirm === 'function' ? globalThis.confirm(text) : true,
    );
  }

  return new Promise((resolve) => {
    Alert.alert(title, message, [
      { text: cancelLabel, style: 'cancel', onPress: () => resolve(false) },
      {
        text: confirmLabel,
        style: destructive ? 'destructive' : 'default',
        onPress: () => resolve(true),
      },
    ]);
  });
}

/**
 * 올리는 사이 다른 사람이 바꾼 파일을 어떻게 할지 — 덮어쓰거나, 그 파일만 빼고 나머지를 반영한다. 파일은 이미 다 올라가
 * 있어 어느 쪽이든 다시 보내지 않는다.
 */
export async function askStaleUpload(paths: string[]): Promise<'overwrite' | 'skip'> {
  const overwrite = await confirmAction({
    title: '올리는 사이 다른 사람이 바꾼 파일이 있습니다',
    message:
      `${describeStale({ stale: paths }, 5) ?? ''}\n\n` +
      '덮어써도 그 사람의 버전은 변경 이력에 남습니다.' +
      (Platform.OS === 'web' ? '\n「확인」은 내 파일로 덮어쓰기, 「취소」는 이 파일만 빼고 나머지를 반영합니다.' : ''),
    confirmLabel: '덮어쓰기',
    cancelLabel: '이 파일은 빼기',
  });
  return overwrite ? 'overwrite' : 'skip';
}

/**
 * 짧은 안내 — 화면 아래 토스트로 띄운다(components/Toast.tsx). 모달이 아니라 흐름을 끊지 않고,
 * 화면을 옮겨도 남는다. 사용자가 골라야 하는 것은 confirmAction 으로.
 */
export function notify(title: string, message?: string, tone: ToastTone = 'info'): void {
  if (!title && !message) return;
  showToast({ title: title || message!, message: title ? message : undefined, tone });
}

/**
 * 버튼이 달린 안내 — 지우기·옮기기 뒤 「되돌리기」처럼, 확인 대화상자 대신 해 놓고 바로 무를 길을 준다.
 * 보통 안내보다 오래(10초 이상) 남는다.
 */
export function notifyWithAction(title: string, message: string | undefined, action: ToastAction): void {
  showToast({ title, message, tone: 'info', action });
}

/** 해낸 일 안내 (저장했습니다, 복사했습니다 …). */
export function notifySuccess(title: string, message?: string): void {
  notify(title, message, 'success');
}

/**
 * 실패 안내 — 더 오래 남고 스크린리더가 바로 읽는다. 서버에 닿지 못한 실패(client.ts 의 연결 오류 문장)면
 * ErrorNotice 처럼 「연결 문제 해결」 버튼을 단다 — 받기·올리기·지우기 실패는 토스트로만 알려 갈 곳이 없었다.
 */
export function notifyError(title: string, message?: string): void {
  if (isConnectionProblem(title) || (message !== undefined && isConnectionProblem(message))) {
    showToast({
      title: title || message!,
      message: title ? message : undefined,
      tone: 'error',
      action: { label: '연결 문제 해결', onPress: () => router.push('/troubleshoot') },
    });
    return;
  }
  notify(title, message, 'error');
}
