const STOP_WORDS = new Set(
  'about above after again also because been before being between both could does doing done down during each either from have having here into just like made make many more most much must only other over same should since some such than that their them then there these they this those through under until upon used uses using very want were what when where which while will with within without would your'.split(
    ' ',
  ),
);

/** One word reduced: the common endings (ing, ed, es, s) and a final e removed so that "stored", "stores" and "store" meet. */
function stem(w: string): string {
  let s = w;
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 4 && s.endsWith('es')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  if (s.length > 3 && s.endsWith('e')) s = s.slice(0, -1);
  return s;
}

/** An identifier cut at its case changes ("claimJob" to "claim Job", "SQLiteStore" to "SQLite Store"). */
const splitCase = (token: string): string[] =>
  token
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .split(' ');

/**
 * The words of a text that say something: lower-cased, without stop words and words under 4 letters, lightly stemmed
 * (see `stem`). Text is cut at anything that is not a letter or digit, so identifiers split at underscores; a name with
 * case changes ("claimJob") counts as itself and as its parts.
 */
export function contentWords(text: string): Set<string> {
  const out = new Set<string>();
  const add = (w: string): void => {
    const lower = w.toLowerCase();
    if (lower.length < 4 || STOP_WORDS.has(lower)) return;
    out.add(stem(lower));
  };
  for (const token of text.split(/[^\p{L}\p{N}]+/u)) {
    if (!token) continue;
    add(token);
    const parts = splitCase(token);
    if (parts.length > 1) for (const p of parts) add(p);
  }
  return out;
}

/** The share of the words of a statement, a reason or an alternative that must be in the quotes that back it. */
export const QUOTED_SHARE = 0.5;

/** True when `words` is not empty and at least `share` (`QUOTED_SHARE` unless told) of them are in `quoted`; false for no words at all. */
export function mostlyIn(words: Set<string>, quoted: Set<string>, share = QUOTED_SHARE): boolean {
  if (words.size === 0) return false;
  let found = 0;
  for (const w of words) if (quoted.has(w)) found++;
  return found >= words.size * share - 1e-9;
}

/** True when one of the alternative's key words appear in the quotes (a name too short to have key words is looked up as written). */
export function alternativeStated(alt: string, quoted: Set<string>, quotesText: string): boolean {
  const words = contentWords(alt);
  if (words.size > 0) return mostlyIn(words, quoted);
  const plain = alt.trim().toLowerCase();
  return plain.length > 0 && quotesText.toLowerCase().includes(plain);
}
