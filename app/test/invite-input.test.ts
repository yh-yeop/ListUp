import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { asksForInvite, inviteCodeFrom } from '../src/lib/pure/invite-input';

const CODE = 'ABCDE23456';

describe('초대 코드 또는 링크', () => {
  it('코드는 하이픈·소문자·띄어쓰기가 있어도', () => {
    for (const raw of [CODE, 'ABCDE-23456', ' abcde 23456 ']) assert.equal(inviteCodeFrom(raw), CODE);
  });

  it('초대 링크와 앱 링크에서 코드만', () => {
    assert.equal(inviteCodeFrom(`https://listup.example/join?code=${CODE}`), CODE);
    assert.equal(inviteCodeFrom(`listup://join?server=https%3A%2F%2Flistup.example&code=${CODE}`), CODE);
    assert.equal(inviteCodeFrom(`http://192.168.0.10:4000/join?code=ABCDE-23456#x`), CODE);
  });

  it('받은 메시지를 통째로 붙여넣어도', () => {
    assert.equal(inviteCodeFrom(`ListUp 저장소 '사진첩' 에 초대합니다.\nhttps://a.example/join?code=${CODE}\n링크를 열면…`), CODE);
  });

  it('코드가 아니면 null', () => {
    for (const raw of ['', 'hello', 'https://a.example/join', 'https://a.example/join?code=짧음', 'https://a.example/join?code=%E0%A4%A']) {
      assert.equal(inviteCodeFrom(raw), null, raw);
    }
  });
});

describe('가입 화면의 초대 칸', () => {
  const none = { policy: null, pending: null, refused: false } as const;
  it('초대받은 사람만 받는 서버에서만', () => {
    assert.equal(asksForInvite({ ...none, policy: 'invite' }), true);
    assert.equal(asksForInvite({ ...none, policy: 'open' }), false);
    // 옛 서버는 알려 주지 않는다 — 누구나.
    assert.equal(asksForInvite(none), false);
  });
  it('초대 링크로 들어왔으면 묻지 않는다', () => {
    assert.equal(asksForInvite({ ...none, policy: 'invite', pending: CODE }), false);
  });
  it('정책을 몰랐는데 서버가 초대를 요구하면 칸을 연다', () => {
    assert.equal(asksForInvite({ ...none, refused: true }), true);
  });
});
