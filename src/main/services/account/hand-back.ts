const CODE = /^[A-Za-z0-9]{32}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_LINK = 512;
const STATE = /^[A-Za-z0-9_-]{22}$/;

/** The one link the sign-in page hands back. Anything else is null and is dropped without a word. */
export function parseHandBack(link: string): { code: string; state: string } | null {
  // The URL parser silently drops tabs and newlines, so a link with any control character is refused before it is parsed.
  if (link.length > MAX_LINK || CONTROL.test(link)) return null;
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  if (u.protocol !== 'howdunnit:' || u.hostname !== 'signed-in' || u.username || u.password || u.port) return null;
  if (u.pathname !== '' && u.pathname !== '/') return null;
  if (u.hash) return null;
  const keys = [...u.searchParams.keys()].sort();
  if (keys.length !== 2 || keys[0] !== 'code' || keys[1] !== 'state') return null;
  const code = u.searchParams.get('code') ?? '';
  const state = u.searchParams.get('state') ?? '';
  return CODE.test(code) && STATE.test(state) ? { code, state } : null;
}

export function normalisePastedCode(text: string): string | null {
  const t = text.trim();
  return CODE.test(t) ? t : null;
}
