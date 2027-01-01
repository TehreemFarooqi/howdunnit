import { describe, expect, it, type Mock } from 'vitest';
import type { SttProvider } from '../../../../src/main/services/stt/provider';
import { LISTEN_SENTENCES, ListenRefusal, type ListenReason } from '../../../../src/shared/account-reasons';
import { MIC_LOST, note, OVERLAY, setup } from '../../../helpers/meeting-service';

// At a meeting's start the account hands a pass for each stream. A refusal of the microphone's is the meeting's too.

/** The PC audio's stream opens; the microphone's pass is refused. */
function rig(reason: ListenReason) {
  const t = setup({ takeAgreement: () => note({ microphone: true }) });
  const open = t.open.getMockImplementation()!;
  (t.open as unknown as Mock<SttProvider['open']>).mockImplementation((handlers, source) =>
    source === 'mic' ? Promise.reject(new ListenRefusal(reason)) : open(handlers),
  );
  return t;
}

describe('a refusal of the microphone’s pass at the start', () => {
  it.each(['meeting_elsewhere', 'allowance_used'] as const)('with %s ends the meeting with its sentence', async (r) => {
    const t = rig(r);
    expect(await t.svc.start(OVERLAY)).toEqual({ ok: false, message: LISTEN_SENTENCES[r] });
    expect(t.svc.status()).toMatchObject({ state: 'error', message: LISTEN_SENTENCES[r] });
    expect(t.session.close).toHaveBeenCalledTimes(1);
  });

  it('for too many starts leaves the meeting listening without the microphone', async () => {
    const t = rig('rate_limited');
    expect(await t.svc.start(OVERLAY)).toMatchObject({ ok: true, microphone: false });
    expect(t.svc.status()).toMatchObject({ state: 'listening', ...MIC_LOST });
  });
});
