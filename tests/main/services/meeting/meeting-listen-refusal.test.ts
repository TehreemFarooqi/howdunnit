import { describe, expect, it } from 'vitest';
import { LISTEN_SENTENCES, ListenRefusal } from '../../../../src/shared/account-reasons';
import { openFailedMessage } from '../../../../src/main/services/meeting/meeting';
import { OVERLAY, setup } from '../../../helpers/meeting-service';

describe('a meeting the account server refuses to listen for', () => {
  it.each(['listening_paused', 'allowance_used', 'account_stopped'] as const)(
    'a refused pass at the start (%s) ends the start with the sentence for that code',
    async (code) => {
      const t = setup({}, async () => {
        throw new ListenRefusal(code);
      });
      const r = await t.svc.start(OVERLAY);
      expect(r).toEqual({ ok: false, message: LISTEN_SENTENCES[code] });
      expect(t.svc.status()).toMatchObject({ state: 'error', message: LISTEN_SENTENCES[code] });
    },
  );

  it('a refusal while listening ends the meeting with the sentence for its code and closes the stream', async () => {
    const t = setup();
    expect((await t.svc.start(OVERLAY)).ok).toBe(true);
    t.handlers().onRefused!('allowance_used');
    expect(t.svc.status()).toMatchObject({ state: 'error', message: LISTEN_SENTENCES.allowance_used });
    expect(t.session.close).toHaveBeenCalled();
  });

  it('a speech service that cannot be reached says the sentence the wiring gives', async () => {
    const t = setup({ openFailedMessage: () => 'SENTENCE-FROM-WIRING' }, async () => {
      throw new Error('listen-unreachable');
    });
    expect(await t.svc.start(OVERLAY)).toEqual({ ok: false, message: 'SENTENCE-FROM-WIRING' });
  });

  it('without one, the sentence names the provider, as before', async () => {
    const t = setup({}, async () => {
      throw new Error('open-failed');
    });
    expect(await t.svc.start(OVERLAY)).toEqual({ ok: false, message: openFailedMessage('Deepgram') });
  });
});
