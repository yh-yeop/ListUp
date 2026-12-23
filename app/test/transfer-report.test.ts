import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  canCancel,
  describeCommitFailure,
  describeTransferStop,
  transferStopReason,
  describeUploadOutcome,
  phaseLabel,
  type UploadSummary,
} from '../src/lib/pure/transfer-report';

const summary = (over: Partial<UploadSummary>): UploadSummary => ({
  total: 3,
  uploaded: 3,
  failures: [],
  cancelled: false,
  commit: { added: 3, updated: 0 },
  ...over,
});

describe('describeUploadOutcome', () => {
  it('첫 파일 도중 멈춤 — 저장소는 그대로라고 알린다', () => {
    const notice = describeUploadOutcome(summary({ uploaded: 0, cancelled: true, commit: null }));
    assert.deepEqual(notice, { tone: 'info', title: '멈췄습니다 — 0/3개 올림', message: '저장소는 그대로입니다.' });
  });

  it('둘째 파일 도중 멈춤 — 다 올린 것은 반영했다고 알린다', () => {
    const notice = describeUploadOutcome(summary({ uploaded: 1, cancelled: true, commit: { added: 1, updated: 0 } }));
    assert.equal(notice?.title, '멈췄습니다 — 1/3개 올림');
    assert.equal(notice?.message, '다 올린 파일은 저장소에 반영했습니다. 나머지는 올리지 않았습니다.');
  });

  it('실패는 앞의 3건만 적고 나머지는 「외 N건 더」', () => {
    const failures = ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name, message: '너무 큽니다' }));
    const notice = describeUploadOutcome(summary({ total: 6, uploaded: 1, failures }));
    assert.equal(notice?.tone, 'error');
    assert.equal(notice?.title, '1개 올렸습니다.');
    assert.equal(notice?.message, '5개는 올리지 못했습니다.\na: 너무 큽니다\nb: 너무 큽니다\nc: 너무 큽니다\n외 2건 더');
  });

  it('실패가 3건 이하면 「외」 줄이 없다', () => {
    const notice = describeUploadOutcome(summary({ uploaded: 2, failures: [{ name: 'x', message: '권한 없음' }] }));
    assert.equal(notice?.message, '1개는 올리지 못했습니다.\nx: 권한 없음');
  });

  it('여러 개를 올리면 추가·수정 수를 알린다', () => {
    const notice = describeUploadOutcome(summary({ commit: { added: 2, updated: 1 } }));
    assert.deepEqual(notice, { tone: 'success', title: '3개 올렸습니다 — 추가 2 · 수정 1' });
  });

  it('여러 개를 올렸는데 바뀐 것이 없으면 그렇게 알린다', () => {
    const notice = describeUploadOutcome(summary({ commit: { added: 0, updated: 0 } }));
    assert.equal(notice?.title, '바뀐 파일이 없습니다.');
  });

  it('1개를 그대로 올렸으면 토스트 없음', () => {
    assert.equal(describeUploadOutcome(summary({ total: 1, uploaded: 1, commit: { added: 1, updated: 0 } })), null);
  });

  it('연결이 끊겨 그만뒀으면 몇 개 올렸는지와 다시 올리면 이어 간다는 안내', () => {
    const failures = [
      { name: 'b', message: '연결이 끊겼습니다.' },
      { name: 'c', message: '연결이 끊겨 보내지 못했습니다' },
    ];
    const none = describeUploadOutcome(summary({ uploaded: 0, failures, offline: true, commit: null }));
    assert.deepEqual(none, {
      tone: 'error',
      title: '연결이 끊겼습니다 — 0/3개 올림',
      message: '연결되면 같은 파일을 다시 올리세요. 받은 데서 이어 갑니다.',
    });
    const some = describeUploadOutcome(summary({ uploaded: 1, failures, offline: true, commit: { added: 1, updated: 0 } }));
    assert.equal(some?.title, '연결이 끊겼습니다 — 1/3개 올림');
    assert.equal(some?.message, '다 올린 파일은 저장소에 반영했습니다.\n연결되면 같은 파일을 다시 올리세요. 받은 데서 이어 갑니다.');
  });
});

describe('canCancel', () => {
  it('보내는 중에는 멈출 수 있다(phase 가 없으면 sending)', () => {
    assert.equal(canCancel({ phase: 'sending', doneFiles: 0, totalFiles: 1 }), true);
    assert.equal(canCancel({ doneFiles: 2, totalFiles: 3 }), true);
  });

  it('마지막 파일을 마무리하는 중에는 멈추지 못한다', () => {
    assert.equal(canCancel({ phase: 'finishing', doneFiles: 2, totalFiles: 3 }), false);
    assert.equal(canCancel({ phase: 'finishing', doneFiles: 0, totalFiles: 1 }), false);
  });

  it('중간 파일을 마무리하는 중에는 멈출 수 있다', () => {
    assert.equal(canCancel({ phase: 'finishing', doneFiles: 0, totalFiles: 3 }), true);
    assert.equal(canCancel({ phase: 'finishing', doneFiles: 0, totalFiles: 4, activeFiles: 3 }), true);
  });

  it('함께 보내던 마지막 파일들을 마무리하는 중에도 멈추지 못한다', () => {
    assert.equal(canCancel({ phase: 'finishing', doneFiles: 1, totalFiles: 4, activeFiles: 3 }), false);
  });

  it('커밋 중에는 멈추지 못한다', () => {
    assert.equal(canCancel({ phase: 'committing', doneFiles: 3, totalFiles: 3 }), false);
  });

  it('다 보내고 커밋으로 넘어가기 직전에는 멈출 것이 없다', () => {
    assert.equal(canCancel({ phase: 'sending', doneFiles: 3, totalFiles: 3 }), false);
    // 첫 보고 전(파일 수를 모름)에는 멈출 수 있다.
    assert.equal(canCancel({ phase: 'sending', doneFiles: 0, totalFiles: 0 }), true);
  });
});

describe('describeCommitFailure', () => {
  const serverError = (message: string, details?: unknown) => Object.assign(new Error(message), { status: 409, details });

  it('올린 파일이 반영되지 않았다는 것을 제목에, 서버 메시지를 본문에', () => {
    const notice = describeCommitFailure(serverError('상위 경로에 파일이 있습니다: 사진'), 2);
    assert.equal(notice.tone, 'error');
    assert.equal(notice.title, '반영하지 못했습니다 — 올린 2개는 반영되지 않았습니다.');
    assert.equal(notice.message, '상위 경로에 파일이 있습니다: 사진');
  });

  it('겹친 경로는 3개까지, 나머지는 건수로', () => {
    const notice = describeCommitFailure(serverError('이름이 겹칩니다.', { conflicts: ['a', 'b/c', 'd', 'e', 'f'] }), 5);
    assert.equal(notice.message, '이름이 겹칩니다.\na\nb/c\nd\n외 2건 더');
  });

  it('메시지에 이미 나온 경로는 다시 적지 않는다', () => {
    const notice = describeCommitFailure(
      serverError('기존 파일·폴더와 이름이 겹치는 경로가 있습니다: x/y.txt', { conflicts: ['x/y.txt'] }),
      1,
      'proposal',
    );
    assert.equal(notice.title, '제안을 만들지 못했습니다 — 올린 1개는 제안에 담기지 않았습니다.');
    assert.equal(notice.message, '기존 파일·폴더와 이름이 겹치는 경로가 있습니다: x/y.txt');
  });

  it('서버 오류가 아니면 제목만', () => {
    const notice = describeCommitFailure(new TypeError('x is undefined'), 3);
    assert.equal(notice.title, '반영하지 못했습니다 — 올린 3개는 반영되지 않았습니다.');
    assert.equal(notice.message, undefined);
  });
});

describe('phaseLabel', () => {
  it('보내는 중은 화면이 붙인 이름, 마무리·커밋은 단계 이름', () => {
    assert.equal(phaseLabel(undefined, '올리는 중'), '올리는 중');
    assert.equal(phaseLabel('sending', '담는 중'), '담는 중');
    assert.equal(phaseLabel('finishing', '올리는 중'), '서버에서 마무리하는 중');
    assert.equal(phaseLabel('committing', '올리는 중'), '반영하는 중');
    assert.equal(phaseLabel('committing', '올리는 중', '제안 만드는 중'), '제안 만드는 중');
  });
});

describe('transferStopReason', () => {
  it('서버를 바꾸거나 로그아웃하면 그만둔다', () => {
    assert.equal(transferStopReason({ serverChanged: true, token: 'next' }), 'target');
    assert.equal(transferStopReason({ serverChanged: true, token: null }), 'target');
    assert.equal(transferStopReason({ serverChanged: false, token: null }), 'target');
  });

  it('401 로 세션이 끊기면 그만두되 이유를 따로 알린다', () => {
    assert.equal(transferStopReason({ serverChanged: false, token: null, reason: 'unauthorized' }), 'unauthorized');
    assert.notEqual(describeTransferStop('unauthorized').title, describeTransferStop('target').title);
    assert.match(describeTransferStop('unauthorized').title, /로그인이 끊겨/);
  });

  it('같은 서버에서 토큰만 갈아 끼우면 이어 간다', () => {
    assert.equal(transferStopReason({ serverChanged: false, token: 'fresh' }), null);
  });
});

describe('describeCommitFailure — 연결 때문에 못 한 커밋', () => {
  const lost = (status: number) => Object.assign(new Error('서버에 연결하지 못했습니다.'), { status });

  it('다시 올리면 바로 반영된다고 알린다', () => {
    for (const status of [0, 502, 530]) {
      assert.match(describeCommitFailure(lost(status), 40).message ?? '', /다시 보내지 않고 바로 반영합니다/, String(status));
    }
  });

  it('제안과 다른 실패에는 붙이지 않는다', () => {
    assert.doesNotMatch(describeCommitFailure(lost(0), 40, 'proposal').message ?? '', /바로 반영/);
    assert.doesNotMatch(describeCommitFailure(lost(409), 40).message ?? '', /바로 반영/);
  });
});

describe('describeUploadOutcome — 다른 사람이 바꿔 뺀 파일', () => {
  it('하나만 올리다 뺐어도 말없이 넘어가지 않는다', () => {
    const notice = describeUploadOutcome({ total: 1, uploaded: 0, failures: [], cancelled: false, commit: null, leftOut: ['가.txt'] });
    assert.deepEqual(notice, { tone: 'info', title: '올리지 않았습니다.', message: '다른 사람이 바꾼 1개는 그대로 두었습니다: 가.txt' });
  });

  it('올린 수에는 넣지 않고 이름을 셋까지', () => {
    const notice = describeUploadOutcome({
      total: 6,
      uploaded: 2,
      failures: [],
      cancelled: false,
      commit: { added: 2, updated: 0 },
      leftOut: ['a', 'b', 'c', 'd'],
    });
    assert.equal(notice?.title, '2개 올렸습니다.');
    assert.match(notice?.message ?? '', /4개는 그대로 두었습니다: a, b, c 외 1개$/);
  });

  it('실패·멈춤 안내에는 덧붙인다', () => {
    const notice = describeUploadOutcome({ total: 3, uploaded: 1, failures: [], cancelled: true, commit: { added: 1, updated: 0 }, leftOut: ['a'] });
    assert.equal(notice?.title, '멈췄습니다 — 1/3개 올림');
    assert.match(notice?.message ?? '', /\n다른 사람이 바꾼 1개는/);
  });
});

describe('describeUploadOutcome — 하나를 올렸는데 바뀐 것이 없을 때', () => {
  it('말없이 끝나지 않는다', () => {
    const one = { total: 1, uploaded: 1, failures: [], cancelled: false };
    assert.equal(describeUploadOutcome({ ...one, commit: { added: 0, updated: 0 } })?.title, '바뀐 파일이 없습니다.');
    assert.equal(describeUploadOutcome({ ...one, commit: { added: 0, updated: 1 } }), null);
  });
});
