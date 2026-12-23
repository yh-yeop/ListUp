import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_PROPOSAL_CHANGES, MAX_PROPOSAL_TITLE_LENGTH } from '@listup/shared';
import { createInParts, describeTooManyChanges, proposalPartCount, splitProposal } from '../src/lib/pure/proposal-parts';

const files = (count: number) => Array.from({ length: count }, (_, i) => `f${i}`);

describe('splitProposal', () => {
  it('한도(200개)까지는 하나 — 제목에 번호를 붙이지 않는다', () => {
    const parts = splitProposal('휴지통에서 200개 되돌림', files(MAX_PROPOSAL_CHANGES));
    assert.equal(parts.length, 1);
    assert.equal(parts[0].title, '휴지통에서 200개 되돌림');
  });

  it('넘으면 나누고 하나도 빠뜨리지 않는다', () => {
    const all = files(MAX_PROPOSAL_CHANGES * 2 + 1);
    const parts = splitProposal('내 폴더에서 추가', all);
    assert.deepEqual(parts.map((part) => part.title), ['내 폴더에서 추가 (1/3)', '내 폴더에서 추가 (2/3)', '내 폴더에서 추가 (3/3)']);
    assert.deepEqual(parts.flatMap((part) => part.changes), all);
    assert.ok(parts.every((part) => part.changes.length <= MAX_PROPOSAL_CHANGES));
    assert.equal(proposalPartCount(all.length), 3);
  });

  it('긴 제목도 번호까지 한도 안에', () => {
    for (const part of splitProposal('가'.repeat(300), files(500))) {
      assert.ok(part.title.length <= MAX_PROPOSAL_TITLE_LENGTH);
      assert.match(part.title, / \(\d\/3\)$/);
    }
  });
});

describe('createInParts', () => {
  const parts = splitProposal('t', files(450));

  it('도중에 실패하면 만든 것과 남은 파일 수', async () => {
    const error = new Error('끊김');
    const result = await createInParts(parts, async (part) => {
      if (part === parts[1]) throw error;
      return part.title;
    });
    assert.deepEqual(result, { created: ['t (1/3)'], failure: { error, left: 250 } });
  });

  it('첫 제안부터 실패하면 던진다', async () => {
    await assert.rejects(createInParts(parts, () => Promise.reject(new Error('막힘'))), /막힘/);
  });
});

describe('describeTooManyChanges', () => {
  it('한도를 넘을 때만 몇 개를 빼야 하는지', () => {
    assert.equal(describeTooManyChanges(200), null);
    assert.match(describeTooManyChanges(203) ?? '', /203개.*3개를 빼고/);
  });
});
