/**
 * 초대 만들기에서 마지막으로 고른 권한 · 기간 · 횟수 — 화면의 선택지 목록과, 기기에 기억한 값을 읽고 쓰는 규칙.
 * 순수 함수(app/test 가 node 에서 검사한다).
 *
 * 늘 「편집 · 1회」로 만드는 사람이 들어올 때마다 칩을 다시 누르지 않게 기억한다. 기억한 값은 **지금 화면의
 * 선택지에 있을 때만** 쓴다 — 선택지를 바꾼 뒤의 옛 값(예: 14일)이나 손댄 값(owner 권한)이 화면에 안 보이는
 * 채로 초대에 실려 가지 않게, 하나라도 모르는 값이면 그 항목만 기본값으로 돌린다.
 * 판정은 서버가 한다 — 여기 값은 「무엇을 먼저 골라 둘지」일 뿐이다.
 */
import type { Role } from '@listup/shared';

/** 초대로 줄 수 있는 권한 — 소유자는 초대로 주지 않는다(소유권 이전은 멤버 화면). */
export type InviteRole = Extract<Role, 'viewer' | 'editor'>;

export const INVITE_ROLES: readonly InviteRole[] = ['viewer', 'editor'];

export const EXPIRY_OPTIONS: readonly { label: string; days: number | null }[] = [
  { label: '무제한', days: null },
  { label: '1일', days: 1 },
  { label: '7일', days: 7 },
  { label: '30일', days: 30 },
];

export const USE_OPTIONS: readonly { label: string; uses: number | null }[] = [
  { label: '무제한', uses: null },
  { label: '1회', uses: 1 },
  { label: '5회', uses: 5 },
  { label: '20회', uses: 20 },
];

export interface InvitePrefs {
  role: InviteRole;
  /** null = 기한 없음. */
  expiryDays: number | null;
  /** null = 횟수 제한 없음. */
  maxUses: number | null;
}

/** 기억한 것이 없을 때 — 가장 좁은 권한, 일주일. */
export const DEFAULT_INVITE_PREFS: InvitePrefs = { role: 'viewer', expiryDays: 7, maxUses: null };

/** 기기에 기억한 값 읽기. 깨졌거나 모르는 값이 섞였으면 그 항목은 기본값. */
export function parseInvitePrefs(raw: string | null | undefined): InvitePrefs {
  if (!raw) return DEFAULT_INVITE_PREFS;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return DEFAULT_INVITE_PREFS;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return DEFAULT_INVITE_PREFS;
  const saved = value as Record<string, unknown>;
  return {
    role: INVITE_ROLES.find((role) => role === saved.role) ?? DEFAULT_INVITE_PREFS.role,
    // 키가 아예 없는 것(undefined)과 「무제한」(null)을 가른다 — 없는 키를 무제한으로 읽으면 가장 넓은 쪽으로 열린다.
    expiryDays: EXPIRY_OPTIONS.some((option) => option.days === saved.expiryDays)
      ? (saved.expiryDays as number | null)
      : DEFAULT_INVITE_PREFS.expiryDays,
    maxUses: USE_OPTIONS.some((option) => option.uses === saved.maxUses)
      ? (saved.maxUses as number | null)
      : DEFAULT_INVITE_PREFS.maxUses,
  };
}

export function serializeInvitePrefs(prefs: InvitePrefs): string {
  return JSON.stringify({ role: prefs.role, expiryDays: prefs.expiryDays, maxUses: prefs.maxUses });
}

export function isDefaultInvitePrefs(prefs: InvitePrefs): boolean {
  return (
    prefs.role === DEFAULT_INVITE_PREFS.role &&
    prefs.expiryDays === DEFAULT_INVITE_PREFS.expiryDays &&
    prefs.maxUses === DEFAULT_INVITE_PREFS.maxUses
  );
}
