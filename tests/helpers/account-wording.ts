import { anthropicSpec } from '../../src/shared/provider-specs/anthropic';
import { DEEPGRAM } from '../../src/shared/stt-providers';

/**
 * The services the account uses underneath, as the app knows them. With answers on the Howdunnit account no screen names them; the names
 * come from the same constants the screens insert, so the list follows the app.
 */
const UNDERNEATH = [anthropicSpec.displayName.replace(/\s*\(.*\)\s*$/, ''), 'Claude', DEEPGRAM.name];

/** Which of those names a shown text contains. "Claude Code" is a feature (the history read from disk), not the service, so it is set aside. */
export function servicesNamedIn(text: string): string[] {
  const t = text.replace(/Claude Code/g, '');
  const found = UNDERNEATH.filter((n) => t.includes(n));
  if (/Howdunnit((['\u2019]|&#x27;|&apos;)s)? server/.test(t)) found.push('Howdunnit server');
  return found;
}
