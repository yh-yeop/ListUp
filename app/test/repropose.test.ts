import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeReproposal, planReproposal } from '../src/lib/pure/repropose';

const change = (path: string, blobHash: string | null, baseBlobHash: string | null) => ({ path, blobHash, baseBlobHash });

describe('최신 상태로 다시 제안', () => {
  it('같은 blobHash 로, 그 사이 남이 바꾼 파일을 덮어쓰는 것으로 센다', () => {
    const plan = planReproposal(
      [change('a.txt', 'mine', 'old'), change('b.txt', 'mine-b', 'base-b'), change('new.txt', 'n', null)],
      new Map([['a.txt', 'theirs'], ['b.txt', 'base-b']]),
    );
    assert.deepEqual(plan.changes, [
      { path: 'a.txt', blobHash: 'mine' },
      { path: 'b.txt', blobHash: 'mine-b' },
      { path: 'new.txt', blobHash: 'n' },
    ]);
    // b.txt 는 제안 뒤 그대로라 덮어쓰는 남의 내용이 없다.
    assert.deepEqual(plan.overwrites, ['a.txt']);
  });

  it('새로 넣으려던 자리에 남이 다른 파일을 올렸으면 그것도 덮어쓰기', () => {
    assert.deepEqual(planReproposal([change('x', 'mine', null)], new Map([['x', 'theirs']])).overwrites, ['x']);
  });

  it('이미 지워진 파일의 삭제와 이미 같은 내용은 뺀다 — 하나만 남아도 서버가 제안 전체를 거절한다', () => {
    const plan = planReproposal(
      [change('gone.txt', null, 'h'), change('same.txt', 's', 'old'), change('keep.txt', 'k', null)],
      new Map([['same.txt', 's']]),
    );
    assert.deepEqual(plan.changes, [{ path: 'keep.txt', blobHash: 'k' }]);
    assert.deepEqual([plan.overwrites, plan.deletesNewer], [[], []]);
  });

  it('다 빠지면 바꿀 것이 없다', () => {
    assert.deepEqual(planReproposal([change('gone.txt', null, 'h')], new Map()).changes, []);
  });

  it('지우려던 파일을 남이 바꿨으면 지우되 따로 알린다', () => {
    const plan = planReproposal([change('a', null, 'old')], new Map([['a', 'theirs']]));
    assert.deepEqual(plan.changes, [{ path: 'a', blobHash: null }]);
    assert.deepEqual([plan.overwrites, plan.deletesNewer], [[], ['a']]);
  });

  it('물을 때 덮어쓸 파일 이름을 적고, 많으면 줄인다', () => {
    const overwrites = ['1', '2', '3', '4', '5', '6', '7'];
    const text = describeReproposal({ changes: overwrites.map((path) => ({ path, blobHash: 'h' })), overwrites, deletesNewer: [] }, 12);
    assert.match(text, /변경 7개/);
    assert.match(text, /#12/);
    assert.match(text, /파일 7개를 내 내용으로 덮어씁니다: 1, 2, 3, 4, 5 외 2개/);
    assert.doesNotMatch(text, /지웁니다/);
  });
});
