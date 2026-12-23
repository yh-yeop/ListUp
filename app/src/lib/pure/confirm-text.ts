import type { ChangeOp, Invite } from '@listup/shared';

/**
 * 되돌리기 어려운 일을 묻는 말 — "정말 할까요?" 만으로는 무엇이 얼마나 사라지는지 알 수 없어, 세어서 적는다.
 */

/** 지금 이 코드로 들어올 수 있는 초대. */
export function usableInvites(invites: readonly Invite[]): Invite[] {
  return invites.filter((invite) => invite.active);
}

/** 멤버를 내보내기 전 — `usable` 은 쓸 수 있는 초대 수, 초대 목록을 못 받았으면 null(모른다고 막지는 않는다). */
export function describeRemoveMember(usable: number | null): string {
  const base = '이 사람은 더 이상 저장소를 볼 수 없게 됩니다.';
  if (!usable) return base;
  return `${base}\n\n다만 쓸 수 있는 초대가 ${usable}개 남아 있어, 그 링크나 코드를 가지고 있으면 다시 들어올 수 있습니다. 내보낸 뒤 회수할지 묻습니다.`;
}
