import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeStorageUse } from '../src/lib/pure/storage-use';

const GB = 1024 ** 3;

describe('저장소 용량 표시', () => {
  it('편집자·소유자에게 한도와 함께', () => {
    assert.deepEqual(describeStorageUse(3.2 * GB, 10 * GB, 'editor'), { label: '3.2 GB / 10 GB', warn: false });
    assert.equal(describeStorageUse(3.2 * GB, 10 * GB, 'owner').label, '3.2 GB / 10 GB');
  });
  it('90% 부터 경고, 넘었으면 가득 참', () => {
    assert.equal(describeStorageUse(8.99 * GB, 10 * GB, 'editor').warn, false);
    assert.deepEqual(describeStorageUse(9 * GB, 10 * GB, 'editor'), { label: '9.0 GB / 10 GB · 거의 참', warn: true });
    assert.deepEqual(describeStorageUse(12 * GB, 10 * GB, 'editor'), { label: '12 GB / 10 GB · 가득 참', warn: true });
  });
  it('열람자와 한도를 모르는 서버(옛 서버)에서는 쓴 양만', () => {
    assert.deepEqual(describeStorageUse(9.9 * GB, 10 * GB, 'viewer'), { label: '9.9 GB', warn: false });
    assert.deepEqual(describeStorageUse(3.2 * GB, null, 'owner'), { label: '3.2 GB', warn: false });
    assert.deepEqual(describeStorageUse(3.2 * GB, undefined, 'owner'), { label: '3.2 GB', warn: false });
  });
});
