// The account session token. Kept encrypted by the secrets store under an id pages cannot write (it is not in SECRET_IDS),
// and written only by the account service. This file is the only one that names the id (ESLint, no-restricted-syntax).
import { getSecret, setSecret } from '../config/secrets';

export const ACCOUNT_SECRET_ID = 'howdunnit';

/** An origin in its one written form, or null when it is not a URL: a comparison of origins never depends on spelling. */
function normalised(origin: unknown): string | null {
  if (typeof origin !== 'string') return null;
  try {
    const o = new URL(origin).origin;
    return o === 'null' ? null : o;
  } catch {
    return null;
  }
}

/** The token for this origin, or null: a token issued by another server (laptop, staging, production) is never returned. */
export function readAccountToken(origin: string): string | null {
  const want = normalised(origin);
  if (!want) return null;
  const raw = getSecret(ACCOUNT_SECRET_ID);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { origin?: unknown; token?: unknown } | null;
    if (!v || typeof v !== 'object') return null;
    return normalised(v.origin) === want && typeof v.token === 'string' && v.token ? v.token : null;
  } catch {
    return null;
  }
}

export async function writeAccountToken(origin: string, token: string): Promise<void> {
  const issuer = normalised(origin);
  if (!token || !issuer) throw new Error('An account token is stored only with its origin.');
  await setSecret(ACCOUNT_SECRET_ID, JSON.stringify({ origin: issuer, token }));
}

export async function clearAccountToken(): Promise<void> {
  await setSecret(ACCOUNT_SECRET_ID, '');
}
