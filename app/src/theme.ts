import { Platform, useColorScheme } from 'react-native';
import { dark, light, type Palette } from './lib/pure/palette';

export type { Palette } from './lib/pure/palette';

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

/**
 * 손가락으로 누르는 것의 최소 높이(아이콘 버튼은 너비도). iOS 44pt · WCAG 2.5.5 기준.
 * hitSlop 으로 풀지 않는다 — 웹에서는 안 먹고, 줄바꿈되는 버튼 줄에서는 이웃과 겹치며,
 * 안드로이드에서는 부모(가로 ScrollView 등) 밖으로 나간 부분이 닿지 않는다.
 */
export const TOUCH_MIN = 44;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  pill: 999,
} as const;

export const fontSize = {
  xs: 12,
  sm: 13,
  md: 15,
  lg: 17,
  xl: 22,
  xxl: 28,
} as const;

/** 여러 줄 코드/경로 표시에 쓰는 고정폭 글꼴. */
export const monoFont = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'ui-monospace, SFMono-Regular, Menlo, monospace',
});

export interface Theme {
  colors: Palette;
  dark: boolean;
}

export function useTheme(): Theme {
  const scheme = useColorScheme();
  const isDark = scheme === 'dark';
  return { colors: isDark ? dark : light, dark: isDark };
}

/** 화면 최대 너비 — PC 브라우저에서 한 줄이 지나치게 길어지지 않게 한다. */
export const CONTENT_MAX_WIDTH = 860;
