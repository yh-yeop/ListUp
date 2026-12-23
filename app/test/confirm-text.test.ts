import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Invite } from '@listup/shared';
import { countChanges, describeDeleteFolder, describeDeleteRepo, describeRemoveMember, usableInvites } from '../src/lib/pure/confirm-text';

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

describe('지우기·반영', () => {
  it('저장소 삭제는 이름·파일 수·함께 쓰던 사람 수를 적는다', () => {
    const { title, message } = describeDeleteRepo({ name: '사진첩', fileCount: 12, memberCount: 4 });
    assert.match(title, /'사진첩'/);
    assert.match(message, /파일 12개/);
    assert.match(message, /멤버 3명/);
  });

  it('혼자 쓰던 저장소면 멤버 얘기를 하지 않는다', () => {
    assert.doesNotMatch(describeDeleteRepo({ name: 'a', fileCount: 0, memberCount: 1 }).message, /멤버/);
  });

  it('반영할 변경을 종류별로 센다 — 삭제가 섞여 있는 것이 보이게', () => {
    const ops = (['update', 'add', 'delete', 'add'] as const).map((op) => ({ op }));
    assert.equal(countChanges(ops), '추가 2 · 수정 1 · 삭제 1');
    assert.equal(countChanges([{ op: 'delete' }]), '삭제 1');
  });

  it('폴더 삭제는 파일 수를 적고, 모르면 수 없이 말한다', () => {
    assert.match(describeDeleteFolder('사진/여름', 7), /^사진\/여름 아래의 파일 7개가 모두/);
    assert.match(describeDeleteFolder('사진', null), /^사진 아래의 파일이 모두/);
  });
});
