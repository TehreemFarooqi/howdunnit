import { FLAVOUR, type Flavour } from './flavour';

/** Where the paid Mac app asks for a newer version, unless it is built to ask another address (a test). */
export const DEFAULT_UPDATES_URL = 'https://downloads.howdunnit.com/mac/releases.json';

const REFUSED =
  'HOWDUNNIT_UPDATES_URL must be an https address (http only for 127.0.0.1) with no user, query or fragment, such as https://example.com/releases.json.';

/**
 * The update address as the build bakes it in. The free build has none. The paid build uses the one named at build time
 * (HOWDUNNIT_UPDATES_URL) and otherwise the default. Any other value stops the build.
 */
export function updatesUrlFor(flavour: Flavour, raw: string | undefined): string | null {
  if (flavour !== 'store') return null;
  if (!raw) return DEFAULT_UPDATES_URL;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(REFUSED);
  }
  const secure = u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1');
  if (!secure || u.username || u.password || u.search || u.hash) throw new Error(REFUSED);
  return u.href;
}

declare const __HOWDUNNIT_UPDATES_URL__: string;

/** The address this build asks, fixed when it was built. */
export const BUILT_UPDATES_URL: string | null =
  FLAVOUR === 'store' && typeof __HOWDUNNIT_UPDATES_URL__ !== 'undefined' && __HOWDUNNIT_UPDATES_URL__ !== ''
    ? __HOWDUNNIT_UPDATES_URL__
    : null;
