/**
 * 라이트/다크 색. theme.ts 가 다시 내보낸다 — 여기 따로 두는 것은 app/test/palette.test.ts 가 node 에서 대비를 재기 위해서다.
 * 색을 바꾸면 그 시험이 글자 4.5:1 · 입력칸 테두리 3:1(WCAG AA) 을 다시 확인한다.
 */
export interface Palette {
  bg: string;
  surface: string;
  surfaceAlt: string;
  /** 카드 · 구분선 — 꾸밈이라 옅다. 눌러서 쓰는 것의 테두리는 inputBorder. */
  border: string;
  /** 입력칸 · 라디오 · 꺼진 스위치 — 테두리가 곧 "여기에 적는 칸" 이라는 표시라 3:1 이상. */
  inputBorder: string;
  text: string;
  textMuted: string;
  textFaint: string;
  accent: string;
  accentText: string;
  accentSoft: string;
  danger: string;
  dangerSoft: string;
  success: string;
  successSoft: string;
  warning: string;
  /** warning 배경 위에 올리는 글자색 (배지 숫자 등). */
  warningText: string;
  warningSoft: string;
}

export const light: Palette = {
  bg: '#f6f7f9',
  surface: '#ffffff',
  surfaceAlt: '#f0f2f5',
  border: '#e3e6ea',
  inputBorder: '#7f8791',
  text: '#16191d',
  textMuted: '#535b65',
  textFaint: '#646a72',
  accent: '#2660d8',
  accentText: '#ffffff',
  accentSoft: '#e8f0ff',
  danger: '#c62f35',
  dangerSoft: '#fdeaea',
  success: '#0f7a57',
  successSoft: '#e3f5ee',
  warning: '#996100',
  warningText: '#ffffff',
  warningSoft: '#fdf1dd',
};

export const dark: Palette = {
  bg: '#101216',
  surface: '#181b21',
  surfaceAlt: '#20242b',
  border: '#282d36',
  inputBorder: '#6b7480',
  text: '#f2f4f7',
  textMuted: '#a4acb8',
  textFaint: '#8d95a0',
  accent: '#5b8dff',
  accentText: '#0d1117',
  accentSoft: '#1c2740',
  danger: '#ff6b70',
  dangerSoft: '#3a1f21',
  success: '#3fca9a',
  successSoft: '#12312a',
  warning: '#e5a54a',
  warningText: '#0d1117',
  warningSoft: '#33280f',
};
