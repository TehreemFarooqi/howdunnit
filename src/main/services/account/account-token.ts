// The account session token. Kept encrypted by the secrets store under an id pages cannot write (it is not in SECRET_IDS),
// and written only by the account service.
import { getSecret, setSecret } from '../config/secrets';

export const ACCOUNT_SECRET_ID = 'howdunnit';

/** The token for this origin, or null: a token issued by another server (laptop, staging, production) is never returned. */
export function readAccountToken(origin: string): string | null {
  const raw = getSecret(ACCOUNT_SECRET_ID);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { origin?: unknown; token?: unknown };
    return v.origin === origin && typeof v.token === 'string' && v.token ? v.token : null;
  } catch {
    return null;
  }
}

export async function writeAccountToken(origin: string, token: string): Promise<void> {
  if (!token || !origin) throw new Error('An account token is stored only with its origin.');
  await setSecret(ACCOUNT_SECRET_ID, JSON.stringify({ origin, token }));
}

export async function clearAccountToken(): Promise<void> {
  await setSecret(ACCOUNT_SECRET_ID, '');
}
