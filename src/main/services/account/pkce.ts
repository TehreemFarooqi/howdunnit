import { createHash, randomBytes } from 'node:crypto';

export interface PendingSignIn {
  verifier: string;
  challenge: string;
  state: string;
  startedAt: number;
  used: boolean;
}

const b64url = (b: Buffer): string => b.toString('base64url');

export function newSignIn(now: number): PendingSignIn {
  const verifier = b64url(randomBytes(32));
  return {
    verifier,
    challenge: b64url(createHash('sha256').update(verifier).digest()),
    state: b64url(randomBytes(16)),
    startedAt: now,
    used: false,
  };
}
