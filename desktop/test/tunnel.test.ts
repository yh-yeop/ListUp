import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { funnelIsOff, turnFunnelOff, type CommandResult } from '../src/tunnel.ts';

const fail = (stderr = ''): CommandResult => ({ ok: false, stdout: '', stderr });
const ok = (stdout = ''): CommandResult => ({ ok: true, stdout, stderr: '' });
const ON = JSON.stringify({ AllowFunnel: { 'pc.example:443': true } });

/** `funnel … off` 와 `funnel status --json` 에 이 답을 주는 tailscale. */
const answering = (off: CommandResult, status: CommandResult) => async (args: string[]) => (args.includes('off') ? off : status);

describe('Tailscale Funnel 끄기', () => {
  test('명령이 되면 끝', async () => {
    await turnFunnelOff(answering(ok(), fail()));
  });

  test('실패했고 아직 켜져 있으면 이유와 함께 던진다', async () => {
    await assert.rejects(turnFunnelOff(answering(fail('warn\naccess denied\n'), ok(ON))), /끄지 못해.*access denied/);
  });

  test('실패했고 상태도 알 수 없으면 켜져 있다고 본다', async () => {
    await assert.rejects(turnFunnelOff(answering(fail('10초 안에 답이 없습니다.'), fail())), /10초/);
    await assert.rejects(turnFunnelOff(answering(fail(), ok('not json'))), /끄지 못해/);
  });

  test('원래 꺼져 있어서 실패한 것은 괜찮다', async () => {
    await turnFunnelOff(answering(fail('handler does not exist'), ok('{}')));
  });

  test('상태 읽기', () => {
    assert.equal(funnelIsOff(ON), false);
    assert.equal(funnelIsOff('null'), true);
    assert.equal(funnelIsOff(JSON.stringify({ AllowFunnel: { 'pc.example:443': false, 'pc.example:8443': true } })), true);
    assert.equal(funnelIsOff(''), false);
  });
});
