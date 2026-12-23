import { parseInviteCode, type SignupPolicy } from '@listup/shared';

/**
 * 「초대 코드 또는 링크」 칸에 넣은 것에서 코드를. 받은 메시지를 통째로 붙여넣는 일이 흔해, 글 속의 초대 링크도 찾는다.
 * 코드가 없으면 null.
 */
export function inviteCodeFrom(raw: string): string | null {
  const link = /[?&]code=([^&#\s]+)/.exec(raw);
  if (!link) return parseInviteCode(raw);
  try {
    return parseInviteCode(decodeURIComponent(link[1]));
  } catch {
    // 잘린 % 이스케이프 — 링크가 온전하지 않다.
    return null;
  }
}

/**
 * 가입 화면에 초대 칸을 보일지. 초대 링크로 들어와 코드를 들고 있으면 묻지 않는다. `refused` 는 서버가 초대가 없다고
 * 거절한 적이 있는지 — health 를 못 받았거나 그 사이 설정이 바뀐 서버에서도 넣을 자리가 생기게.
 */
export function asksForInvite(state: { policy: SignupPolicy | null; pending: string | null; refused: boolean }): boolean {
  return state.pending === null && (state.refused || state.policy === 'invite');
}
