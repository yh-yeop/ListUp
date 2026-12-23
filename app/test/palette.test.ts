import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dark, light, type Palette } from '../src/lib/pure/palette';

/** WCAG 2.x 상대 휘도와 대비. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const v = parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

type Color = keyof Palette;
const PLAIN: Color[] = ['bg', 'surface', 'surfaceAlt'];
const SOFT: Color[] = ['accentSoft', 'dangerSoft', 'successSoft', 'warningSoft'];

/** 화면에서 실제로 겹쳐 쓰는 글자색 → 바탕. 새로 겹쳐 쓰면 여기에 더한다. */
const TEXT_ON: Partial<Record<Color, Color[]>> = {
  text: [...PLAIN, ...SOFT],
  // 안내 상자 · 오류 상자 안의 ghost 버튼.
  textMuted: [...PLAIN, ...SOFT],
  // Caption 은 어디에나 들어간다 — 과거 시점 배너(warningSoft), 새 초대 줄 · 고르기 줄(accentSoft).
  textFaint: [...PLAIN, ...SOFT],
  // 링크 · 켜진 칩 · 토스트 버튼(실패 토스트는 dangerSoft).
  accent: [...PLAIN, 'accentSoft', 'dangerSoft'],
  // 담기 표시 · 배지 · 오류 상자.
  danger: [...PLAIN, 'dangerSoft'],
  success: [...PLAIN, 'successSoft'],
  warning: [...PLAIN, 'warningSoft'],
  accentText: ['accent'],
  warningText: ['warning'],
};

for (const [name, palette] of [['라이트', light], ['다크', dark]] as const) {
  describe(`${name} 테마의 대비`, () => {
    for (const [text, grounds] of Object.entries(TEXT_ON) as [Color, Color[]][]) {
      it(`${text} 글자는 4.5:1 이상`, () => {
        for (const ground of grounds) {
          const ratio = contrast(palette[text], palette[ground]);
          assert.ok(ratio >= 4.5, `${text} on ${ground} = ${ratio.toFixed(2)}`);
        }
      });
    }

    it('입력칸 테두리는 3:1 이상 — 칸이 놓이는 카드 · 화면 · 고르기 상자 위에서', () => {
      for (const ground of ['bg', 'surface', 'accentSoft'] as const) {
        const ratio = contrast(palette.inputBorder, palette[ground]);
        assert.ok(ratio >= 3, `inputBorder on ${ground} = ${ratio.toFixed(2)}`);
      }
    });
  });
}
