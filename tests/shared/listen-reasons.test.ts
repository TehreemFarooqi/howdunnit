import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_REASONS,
  accountReasonOfBody,
  LISTEN_REASONS,
  LISTEN_SENTENCES,
  LISTEN_UNREACHABLE_SENTENCE,
  ListenRefusal,
  listenReasonOfBody,
} from '../../src/shared/account-reasons';

describe('listening refusals', () => {
  it('knows exactly the codes the server sends for /listen/*', () => {
    expect([...LISTEN_REASONS]).toEqual([
      'not_signed_in',
      'account_pending',
      'account_stopped',
      'hosted_paused',
      'listening_paused',
      'allowance_used',
      'answers_used',
      'meeting_elsewhere',
      'rate_limited',
      'request_not_allowed',
    ]);
  });

  it('reads the code from the server error shape only', () => {
    expect(listenReasonOfBody({ type: 'error', error: { type: 'listening_paused', message: 'x' } })).toBe(
      'listening_paused',
    );
    expect(listenReasonOfBody({ type: 'error', error: { type: 'allowance_used' } })).toBe('allowance_used');
    expect(listenReasonOfBody({ type: 'error', error: { type: 'model_not_allowed' } })).toBeNull(); // a gateway code, not a listening one
    expect(listenReasonOfBody({ error: 'listening_paused' })).toBeNull();
    expect(listenReasonOfBody('listening_paused')).toBeNull();
    expect(listenReasonOfBody(null)).toBeNull();
  });

  it('does not make the answer path accept the listening-only code', () => {
    expect(accountReasonOfBody({ type: 'error', error: { type: 'listening_paused' } })).toBeNull();
    expect(accountReasonOfBody({ type: 'error', error: { type: 'model_not_allowed' } })).toBe('model_not_allowed');
    expect(ACCOUNT_REASONS).not.toContain('listening_paused');
  });

  it('has one non-empty sentence per code, different from the others and from the unreachable sentence', () => {
    const shown = LISTEN_REASONS.map((r) => LISTEN_SENTENCES[r]);
    for (const [i, r] of LISTEN_REASONS.entries()) {
      expect(shown[i]!.trim(), r).not.toBe('');
      expect(shown[i], r).not.toBe(LISTEN_UNREACHABLE_SENTENCE);
    }
    expect(new Set(shown).size).toBe(LISTEN_REASONS.length);
    expect(LISTEN_UNREACHABLE_SENTENCE.trim()).not.toBe('');
  });

  it('a refusal carries its code, and its message carries only the code', () => {
    for (const r of LISTEN_REASONS) {
      const e = new ListenRefusal(r);
      expect(e).toBeInstanceOf(Error);
      expect(e.reason).toBe(r);
      expect(e.name).toBe('ListenRefusal');
      expect(e.message).toContain(r);
      expect(e.message).not.toContain(LISTEN_SENTENCES[r]);
    }
  });
});
