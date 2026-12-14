import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { newSignIn } from '../../../../src/main/services/account/pkce';

describe('PKCE sign-in values', () => {
  it('the challenge is base64url(SHA-256(verifier)), and lengths are 43, 43 and 22', () => {
    const s = newSignIn(5);
    expect(s.challenge).toBe(createHash('sha256').update(s.verifier).digest('base64url'));
    expect(s.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.state).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(s.startedAt).toBe(5);
    expect(s.used).toBe(false);
  });
  it('two sign-ins never share a verifier or a state', () => {
    const a = newSignIn(0);
    const b = newSignIn(0);
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.state).not.toBe(b.state);
  });
});
