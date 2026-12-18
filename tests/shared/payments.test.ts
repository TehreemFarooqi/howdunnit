import { describe, expect, it } from 'vitest';
import { isCreemUrl, PAYMENT_REASONS, PAYMENT_SENTENCES, paymentReasonOfBody } from '../../src/shared/payments';

describe('the addresses the app opens for a payment', () => {
  it('accepts https on creem.io and its subdomains', () => {
    expect(isCreemUrl('https://creem.io/checkout/abc')).toBe(true);
    expect(isCreemUrl('https://www.creem.io/x?y=1')).toBe(true);
    expect(isCreemUrl('https://test-checkout.creem.io/p/abc')).toBe(true);
  });

  it.each([
    'http://creem.io/x',
    'https://creem.io.evil.example/x',
    'https://evilcreem.io/x',
    'https://creem.io@evil.example/x',
    'https://user:pw@creem.io/x',
    'https://creem.io:8443/x',
    'https://www.creem.io:444/x',
    'https://.creem.io/x',
    'https://a..creem.io/x',
    'https://creem.io./x',
    'https://-.creem.io/x',
    'https://evil.example/?next=https://creem.io/',
    'javascript:alert(1)',
    'file:///C:/Windows/System32/calc.exe',
    'creem.io/x',
    '',
  ])('refuses %s', (url) => {
    expect(isCreemUrl(url)).toBe(false);
  });

  it('refuses anything that is not a string', () => {
    for (const v of [null, undefined, 5, {}, ['https://creem.io/']]) expect(isCreemUrl(v)).toBe(false);
  });
});

describe('the code in a payment refusal', () => {
  it('reads the server error shape and only codes from the list', () => {
    for (const code of PAYMENT_REASONS)
      expect(paymentReasonOfBody({ type: 'error', error: { type: code, message: 'x' } })).toBe(code);
    expect(paymentReasonOfBody({ type: 'error', error: { type: 'overloaded_error' } })).toBeNull();
    expect(paymentReasonOfBody({ error: 'already_subscribed' })).toBeNull();
    expect(paymentReasonOfBody(null)).toBeNull();
    expect(paymentReasonOfBody('already_subscribed')).toBeNull();
  });

  it('has a sentence for every code and for an unreachable server', () => {
    for (const code of [...PAYMENT_REASONS, 'unreachable' as const])
      expect(PAYMENT_SENTENCES[code].length).toBeGreaterThan(0);
  });
});
