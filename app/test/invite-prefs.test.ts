import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_INVITE_PREFS,
  EXPIRY_OPTIONS,
  INVITE_ROLES,
  USE_OPTIONS,
  isDefaultInvitePrefs,
  parseInvitePrefs,
  serializeInvitePrefs,
  type InvitePrefs,
} from '../src/lib/pure/invite-prefs';

describe('초대 만들기 설정 기억', () => {
  it('기억한 것이 없으면 기본값(열람 · 7일 · 횟수 무제한)', () => {
    assert.deepEqual(parseInvitePrefs(null), DEFAULT_INVITE_PREFS);
    assert.deepEqual(parseInvitePrefs(undefined), DEFAULT_INVITE_PREFS);
    assert.deepEqual(parseInvitePrefs(''), DEFAULT_INVITE_PREFS);
    assert.deepEqual(DEFAULT_INVITE_PREFS, { role: 'viewer', expiryDays: 7, maxUses: null });
  });

  it('화면의 선택지 조합은 모두 왕복한다', () => {
    for (const role of INVITE_ROLES) {
      for (const { days } of EXPIRY_OPTIONS) {
        for (const { uses } of USE_OPTIONS) {
          const prefs: InvitePrefs = { role, expiryDays: days, maxUses: uses };
          assert.deepEqual(parseInvitePrefs(serializeInvitePrefs(prefs)), prefs);
        }
      }
    }
  });

  it('깨진 값 · JSON 이지만 객체가 아닌 값은 기본값', () => {
    for (const raw of ['{', 'editor', '"editor"', '3', 'null', '[]', '["editor",1,1]']) {
      assert.deepEqual(parseInvitePrefs(raw), DEFAULT_INVITE_PREFS, raw);
    }
  });

  it('선택지에 없는 값은 그 항목만 기본값으로 — 나머지는 살린다', () => {
    // 소유자 권한은 초대로 주지 않는다. 저장된 값을 손대도 화면에 없는 권한이 실려 가지 않는다.
    assert.deepEqual(parseInvitePrefs('{"role":"owner","expiryDays":1,"maxUses":5}'), {
      role: 'viewer',
      expiryDays: 1,
      maxUses: 5,
    });
    // 선택지에서 빠진 기간(14일) · 횟수(3회).
    assert.deepEqual(parseInvitePrefs('{"role":"editor","expiryDays":14,"maxUses":1}'), {
      role: 'editor',
      expiryDays: 7,
      maxUses: 1,
    });
    assert.deepEqual(parseInvitePrefs('{"role":"editor","expiryDays":30,"maxUses":3}'), {
      role: 'editor',
      expiryDays: 30,
      maxUses: null,
    });
    // 숫자가 글자로 들어온 것도 모르는 값이다.
    assert.deepEqual(parseInvitePrefs('{"role":"editor","expiryDays":"1","maxUses":"1"}'), {
      role: 'editor',
      expiryDays: 7,
      maxUses: null,
    });
  });

  it('빠진 키는 「무제한」이 아니라 기본값 — 없는 기간을 기한 없음으로 읽지 않는다', () => {
    assert.deepEqual(parseInvitePrefs('{"role":"editor"}'), { role: 'editor', expiryDays: 7, maxUses: null });
    assert.deepEqual(parseInvitePrefs('{}'), DEFAULT_INVITE_PREFS);
    // 명시한 null 은 무제한으로 살린다.
    assert.deepEqual(parseInvitePrefs('{"role":"viewer","expiryDays":null,"maxUses":null}'), {
      role: 'viewer',
      expiryDays: null,
      maxUses: null,
    });
  });

  it('기본값과 같은지 — 화면이 「지난번 설정」 안내를 띄울지 가른다', () => {
    assert.equal(isDefaultInvitePrefs(DEFAULT_INVITE_PREFS), true);
    assert.equal(isDefaultInvitePrefs(parseInvitePrefs('{"role":"owner"}')), true);
    assert.equal(isDefaultInvitePrefs({ ...DEFAULT_INVITE_PREFS, role: 'editor' }), false);
    assert.equal(isDefaultInvitePrefs({ ...DEFAULT_INVITE_PREFS, expiryDays: null }), false);
    assert.equal(isDefaultInvitePrefs({ ...DEFAULT_INVITE_PREFS, maxUses: 1 }), false);
  });
});
