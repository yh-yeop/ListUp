import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { joinPages, planMorePages } from '../src/lib/pure/more-pages';

const page = (ids: number[], next: unknown) => ({ ids, next });

describe("돌아왔을 때 '더 보기' 로 펼친 페이지", () => {
  it('첫 페이지가 그대로면 이어 받은 것도 그대로 둔다', () => {
    const before = page([5, 4, 3], { before: 3, beforeId: 'c' });
    assert.deepEqual(planMorePages(before, page([5, 4, 3], { before: 3, beforeId: 'c' }), 2), { kind: 'keep' });
  });

  it('새 항목이 올라와 첫 페이지가 밀렸으면 펼쳐 둔 만큼 다시 받는다', () => {
    const before = page([5, 4, 3], { before: 3 });
    assert.deepEqual(planMorePages(before, page([6, 5, 4], { before: 4 }), 2), { kind: 'refetch', pages: 2 });
  });

  it('항목은 같아도 커서가 다르면 다시 받는다', () => {
    assert.equal(planMorePages(page([5, 4], { before: 4 }), page([5, 4], { before: 3 }), 1).kind, 'refetch');
  });

  it('내용이 바뀌는 목록(제안)은 첫 페이지가 그대로여도 다시 받는다 — 아래쪽에서 반영한 제안이 「검토 중」으로 남지 않게', () => {
    const same = page([5, 4], { before: 4 });
    assert.deepEqual(planMorePages(same, same, 3, true), { kind: 'refetch', pages: 3 });
  });

  it('첫 페이지가 전부가 됐거나 펼친 것이 없으면 버린다', () => {
    assert.equal(planMorePages(page([5, 4], { before: 4 }), page([5, 4], null), 2).kind, 'drop');
    assert.equal(planMorePages(page([5], { before: 5 }), page([5], { before: 5 }), 0).kind, 'drop');
  });

  it('다시 받는 동안 첫 페이지로 올라온 항목이 두 번 보이지 않는다', () => {
    const id = (n: number) => n;
    assert.deepEqual(joinPages([5, 4, 3], [3, 2, 1], id), [5, 4, 3, 2, 1]);
    assert.deepEqual(joinPages([5, 4], [], id), [5, 4]);
  });
});
