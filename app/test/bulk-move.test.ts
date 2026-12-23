import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canUndoByCommit, describeStale, invertChanges, planBulkMove, wantsExpect } from '../src/lib/pure/bulk-move';

const a = { path: 'a.txt', name: 'a.txt', blobHash: 'ha' };
const b = { path: '사진/b.jpg', name: 'b.jpg', blobHash: 'hb' };

describe('여러 파일 옮기기 계획', () => {
  it('새 경로에 같은 내용 + 옛 경로 삭제, 커밋 하나', () => {
    const plan = planBulkMove([a, b], '보관', ['다른.txt']);
    assert.deepEqual(plan.clashes, []);
    assert.deepEqual(plan.changes, [
      { path: '보관/a.txt', blobHash: 'ha', expect: null },
      { path: 'a.txt', blobHash: null, expect: 'ha' },
      { path: '보관/b.jpg', blobHash: 'hb', expect: null },
      { path: '사진/b.jpg', blobHash: null, expect: 'hb' },
    ]);
  });

  it('맨 위로 옮기기, 이미 그 폴더에 있는 파일은 건너뛴다', () => {
    const plan = planBulkMove([a, b], '', ['a.txt', '사진']);
    assert.deepEqual(plan.unchanged, ['a.txt']);
    assert.deepEqual(plan.changes, [
      { path: 'b.jpg', blobHash: 'hb', expect: null },
      { path: '사진/b.jpg', blobHash: null, expect: 'hb' },
    ]);
  });

  it('옮길 폴더에 같은 이름(파일·폴더)이 있으면 아무것도 옮기지 않는다 — 커밋은 조용히 덮어쓰므로', () => {
    const plan = planBulkMove([a, b], '보관', ['b.jpg']);
    assert.deepEqual(plan.clashes, ['b.jpg']);
    assert.deepEqual(plan.changes, []);
  });

  it('고른 것끼리 이름이 같아도 겹침', () => {
    const plan = planBulkMove([b, { path: '그림/b.jpg', name: 'b.jpg', blobHash: 'hc' }], '보관', []);
    assert.deepEqual(plan.clashes, ['b.jpg']);
  });
});

describe('방금 한 커밋 되돌리기', () => {
  it('옮기기를 되돌리면 새 자리는 지우고 옛 자리에 같은 내용 — expect 도 맞바뀐다', () => {
    const plan = planBulkMove([a, b], '보관', []);
    assert.deepEqual(invertChanges(plan.changes), [
      { path: '보관/a.txt', blobHash: null, expect: 'ha' },
      { path: 'a.txt', blobHash: 'ha', expect: null },
      { path: '보관/b.jpg', blobHash: null, expect: 'hb' },
      { path: '사진/b.jpg', blobHash: 'hb', expect: null },
    ]);
  });

  it('지우기를 되돌리면 비어 있을 때만 같은 내용으로 다시 생긴다', () => {
    assert.deepEqual(invertChanges([{ path: 'a.txt', blobHash: null, expect: 'ha' }]), [
      { path: 'a.txt', blobHash: 'ha', expect: null },
    ]);
  });

  it('두 번 되돌리면 처음과 같다', () => {
    const plan = planBulkMove([a], '보관', []);
    assert.deepEqual(invertChanges(invertChanges(plan.changes)), plan.changes);
  });
});

describe('되돌리기를 줄 서버', () => {
  it('expect 를 아는 서버(수준 7 이상)에서만 — 옛 서버는 expect 를 무시해 그 사이 바뀐 파일을 덮을 수 있다', () => {
    assert.equal(canUndoByCommit(7), true);
    assert.equal(canUndoByCommit(8), true);
    assert.equal(canUndoByCommit(6), false);
    assert.equal(canUndoByCommit(null), false, '수준을 모르면 주지 않는다');
  });
});

describe('그 사이 바뀐 파일 알리기 (409 details.stale)', () => {
  it('경로를 앞에서 몇 개만, 나머지는 수로', () => {
    assert.equal(describeStale({ stale: ['a.txt'] }), '바뀐 파일: a.txt');
    assert.equal(describeStale({ stale: ['a', 'b', 'c', 'd', 'e'] }), '바뀐 파일: a, b, c 외 2개');
  });
  it('stale 이 없으면(옛 서버·다른 409) 덧붙이지 않는다', () => {
    assert.equal(describeStale(undefined), undefined);
    assert.equal(describeStale({}), undefined);
    assert.equal(describeStale({ stale: [] }), undefined);
    assert.equal(describeStale({ stale: 'a.txt' }), undefined);
  });
});

describe('wantsExpect — 올리기 커밋에 expect 를 붙일지', () => {
  it('무시하는 옛 서버에만 붙이지 않는다', () => {
    assert.equal(wantsExpect(6), false);
    assert.equal(wantsExpect(7), true);
    assert.equal(wantsExpect(null), true, '모르면 지키는 쪽으로');
  });
});
