import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_INVITE_PREFS,
  isDefaultInvitePrefs,
  parseInvitePrefs,
  serializeInvitePrefs,
  type InvitePrefs,
} from './pure/invite-prefs';

export {
  DEFAULT_INVITE_PREFS,
  EXPIRY_OPTIONS,
  INVITE_ROLES,
  USE_OPTIONS,
  type InvitePrefs,
  type InviteRole,
} from './pure/invite-prefs';

const KEY = 'listup.invitePrefs';

export interface InvitePrefsState {
  prefs: InvitePrefs;
  /** 칩을 눌러 고른 것 — 기억은 `remember` 를 불러야(초대를 실제로 만들었을 때) 한다. */
  change(patch: Partial<InvitePrefs>): void;
  /** 기억한 값을 다 읽었는지. 읽기 전에 만들면 기본값으로 만들어지므로 화면이 그동안 만들기를 잠근다. */
  loaded: boolean;
  /** 기억해 둔 값(기본값과 다른 것)을 불러와 그대로 쓰고 있는지 — 화면이 「지난번 설정」이라고 알린다. */
  restored: boolean;
  remember(used?: InvitePrefs): void;
}

/**
 * 초대 만들기의 권한 · 기간 · 횟수 — 마지막으로 **만든** 초대의 것을 기기에 기억한다(파일 정렬과 같은 방식).
 * 서버 · 저장소를 가리지 않고 한 벌이다: 선택지가 어디서나 같고, 권한은 서버가 다시 판정하며, 화면이 지금
 * 설정을 늘 칩으로 보여 주므로 섞여도 해가 없다. 못 읽으면 기본값.
 */
export function useInvitePrefs(): InvitePrefsState {
  const [prefs, setPrefs] = useState<InvitePrefs>(DEFAULT_INVITE_PREFS);
  const [loaded, setLoaded] = useState(false);
  const [restored, setRestored] = useState(false);
  // 읽기가 끝나기 전에 사용자가 칩을 눌렀으면 그 선택을 기억한 값으로 덮지 않는다.
  const touched = useRef(false);
  const latest = useRef(prefs);
  latest.current = prefs;

  useEffect(() => {
    let cancelled = false;
    void AsyncStorage.getItem(KEY)
      .then((raw) => {
        if (cancelled || touched.current) return;
        const saved = parseInvitePrefs(raw);
        setPrefs(saved);
        setRestored(!isDefaultInvitePrefs(saved));
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const change = useCallback((patch: Partial<InvitePrefs>) => {
    touched.current = true;
    setRestored(false);
    setPrefs((prev) => ({ ...prev, ...patch }));
  }, []);

  // 만든 초대의 설정을 받아 적는다 — 응답을 기다리는 사이 칩을 바꿨어도 "실제로 만든 것"만 기억되게.
  const remember = useCallback((used?: InvitePrefs) => {
    void AsyncStorage.setItem(KEY, serializeInvitePrefs(used ?? latest.current)).catch(() => undefined);
  }, []);

  return { prefs, change, loaded, restored, remember };
}
