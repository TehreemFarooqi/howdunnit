import { howdunnitSpec } from './provider-specs/howdunnit';
import type { Flavour } from './flavour';

/** The account server a Store build talks to unless it is built for another (staging). */
export const DEFAULT_SERVER_ORIGIN = new URL(howdunnitSpec.host).origin;

/** A bare origin the app accepts for its account server: https anywhere, http only for this machine, nothing but scheme, host and port. */
export function isAcceptableServerOrigin(u: URL): boolean {
  const bare = (u.pathname === '/' || u.pathname === '') && !u.search && !u.hash && !u.username && !u.password;
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  return bare && (u.protocol === 'https:' || (u.protocol === 'http:' && loopback));
}

/**
 * The account server's address as the build bakes it in. The GitHub build has none. The Store build uses the one named at build time
 * (HOWDUNNIT_SERVER_URL, a bare https origin, or http for localhost) and otherwise the default. A value that is not a bare origin stops the build: a staging
 * build must never quietly point at production, nor at an address the app would not accept.
 */
export function serverOriginFor(flavour: Flavour, raw: string | undefined): string | null {
  if (flavour !== 'store') return null;
  if (!raw) return DEFAULT_SERVER_ORIGIN;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(
      'HOWDUNNIT_SERVER_URL must be a bare https origin (http only for localhost), such as https://api.example.com.',
    );
  }
  if (!isAcceptableServerOrigin(u))
    throw new Error(
      'HOWDUNNIT_SERVER_URL must be a bare https origin (http only for localhost), such as https://api.example.com.',
    );
  return u.origin;
}
