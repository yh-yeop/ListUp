import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { nextRestart, RESTART_WINDOW_MS, startupPlan } from '../src/host-policy.ts';

describe('앱을 켤 때 서버도 켤지', () => {
  const settings = { autoStart: false, resumeServerAfterUpdate: false };

  test('자동 켜기·로그인 때 켜짐·업데이트 뒤 이어서 켜기', () => {
    assert.equal(startupPlan({ hidden: false, settings, problem: null }).start, false);
    assert.equal(startupPlan({ hidden: true, settings, problem: null }).start, true);
    assert.equal(startupPlan({ hidden: false, settings: { ...settings, autoStart: true }, problem: null }).start, true);
    assert.equal(startupPlan({ hidden: false, settings: { ...settings, resumeServerAfterUpdate: true }, problem: null }).start, true);
  });

  test('설정을 읽지 못했거나 깨져서 기본값이면 켜지 않고 이유를 준다', () => {
    assert.deepEqual(startupPlan({ hidden: true, settings: null, problem: 'EBUSY' }), { start: false, blocked: 'EBUSY' });
    assert.deepEqual(startupPlan({ hidden: true, settings, problem: '손상' }), { start: false, blocked: '손상' });
  });
});

describe('멈춘 서버를 다시 켤지', () => {
  test('점점 늦게 세 번까지, 10분이 지나면 다시 처음부터', () => {
    let restarts: number[] = [];
    const delays: (number | null)[] = [];
    for (const now of [0, 1000, 2000, 3000]) {
      const plan = nextRestart(restarts, now);
      restarts = plan.restarts;
      delays.push(plan.delayMs);
    }
    assert.deepEqual(delays, [2000, 10_000, 30_000, null]);
    assert.equal(nextRestart(restarts, 2000 + RESTART_WINDOW_MS).delayMs, 2000);
  });
});
