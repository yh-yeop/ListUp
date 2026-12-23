import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { settleSize, type SizeProbe } from '../src/lib/pure/file-size';

const probe = (measured: number | null | undefined, first: number | Error): SizeProbe => ({
  measure: () => measured,
  peek: () => {
    if (first instanceof Error) throw first;
    return first;
  },
});
const untouched: SizeProbe = {
  measure: () => assert.fail('재지 않는다'),
  peek: () => assert.fail('읽지 않는다'),
};

describe('settleSize', () => {
  it('알려 준 크기가 있으면 파일을 열지 않는다', () => {
    assert.equal(settleSize(1234, untouched), 1234);
  });

  it('모르거나 0 이라고 하면 다시 잰다', () => {
    assert.equal(settleSize(undefined, probe(500, 1)), 500);
    assert.equal(settleSize(0, probe(500, 1)), 500);
  });

  it('정말 빈 파일만 0', () => {
    assert.equal(settleSize(undefined, probe(0, 0)), 0);
    assert.equal(settleSize(0, probe(null, 0)), 0);
  });

  it('크기는 0 이라는데 내용이 있거나 열지 못하면 모르는 것 — 0바이트로 올리지 않는다', () => {
    assert.equal(settleSize(0, probe(0, 1)), null);
    assert.equal(settleSize(undefined, probe(null, 1)), null);
    assert.equal(settleSize(undefined, probe(0, new Error('권한 없음'))), null);
  });
});
