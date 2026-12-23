import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Invite } from '@listup/shared';
import { describeRemoveMember, usableInvites } from '../src/lib/pure/confirm-text';

const invite = (id: string, active: boolean) => ({ id, active }) as Invite;

describe('멤버 내보내기', () => {
  it('쓸 수 있는 초대만 센다 — 회수·만료된 것은 묻지 않는다', () => {
    assert.deepEqual(usableInvites([invite('a', true), invite('b', false)]).map((i) => i.id), ['a']);
  });

  it('쓸 수 있는 초대가 남아 있으면 다시 들어올 수 있다고 알린다', () => {
    assert.match(describeRemoveMember(2), /초대가 2개 남아 있어.*다시 들어올 수 있습니다/);
  });

  it('초대가 없거나 목록을 못 받았으면 초대 얘기를 하지 않는다', () => {
    assert.doesNotMatch(describeRemoveMember(0), /초대/);
    assert.doesNotMatch(describeRemoveMember(null), /초대/);
  });
});
