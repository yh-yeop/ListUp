import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';
import { AppState } from 'react-native';
import { shouldRefreshOnResume } from './pure/resume-refresh';

/**
 * 앱이나 브라우저 탭이 다시 앞으로 오면 보고 있는 화면의 목록을 새로 받는다 — 켜 둔 채 다른 일을 하던 소유자가 새 제안을
 * 새로고침하지 않고도 알게. 웹의 AppState 는 visibilitychange 다. 보이는 화면만 듣고, 30초에 한 번까지.
 */
export function useResumeRefresh(refresh: () => void): void {
  const latest = useRef(refresh);
  latest.current = refresh;
  useFocusEffect(
    useCallback(() => {
      // 화면에 들어올 때는 화면이 스스로 받는다.
      let last = Date.now();
      const subscription = AppState.addEventListener('change', (state) => {
        if (state !== 'active' || !shouldRefreshOnResume(last, Date.now())) return;
        last = Date.now();
        latest.current();
      });
      return () => subscription.remove();
    }, []),
  );
}
