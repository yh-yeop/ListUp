import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RESUME_REFRESH_MS, shouldRefreshOnResume } from '../src/lib/pure/resume-refresh';

describe('앱·탭이 다시 앞으로 왔을 때', () => {
  const last = 1_000_000;
  it('30초가 지났으면 새로 받고, 잠깐 다녀온 것이면 받지 않는다', () => {
    assert.equal(shouldRefreshOnResume(last, last + RESUME_REFRESH_MS - 1), false);
    assert.equal(shouldRefreshOnResume(last, last + RESUME_REFRESH_MS), true);
  });
  it('기기 시계가 뒤로 갔으면 받는다', () => {
    assert.equal(shouldRefreshOnResume(last, last - 60_000), true);
  });
});
