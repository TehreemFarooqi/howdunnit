// The microphone hears the speakers too. When the user's turn is mostly words the other side said a moment ago, it is
// that echo and not the user. In memory only; no text is logged or kept here.

export const ECHO_WINDOW_MS = 3_000;
export const ECHO_MIN_SHARE = 0.6;
/** A real echo is near-verbatim, so it is about as long as the turn it echoes. */
export const ECHO_MIN_LENGTH_RATIO = 0.5;
const MIN_WORDS = 3;

// Tradeoff: this is a bag of words with no stopword filter. Without a length check, a short real reply built from
// words the other side just said ("that is what we do") would be covered by a long others turn and dropped as echo.
// Bounds are inclusive: exactly ECHO_WINDOW_MS apart, exactly ECHO_MIN_SHARE of the words, and exactly
// ECHO_MIN_LENGTH_RATIO of the length all still count as an echo.

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w !== '');
}

/** True when most of a "you" turn's words were just heard from "others": the microphone picked up the speakers. */
export function isEcho(
  you: { text: string; endedAt: number },
  others: ReadonlyArray<{ text: string; endedAt: number | null }>,
): boolean {
  const mine = words(you.text);
  if (mine.length < MIN_WORDS) return false;
  for (const o of others) {
    if (o.endedAt === null || Math.abs(you.endedAt - o.endedAt) > ECHO_WINDOW_MS) continue;
    const theirs = words(o.text);
    if (mine.length < theirs.length * ECHO_MIN_LENGTH_RATIO) continue;
    const heard = new Set(theirs);
    if (mine.filter((w) => heard.has(w)).length / mine.length >= ECHO_MIN_SHARE) return true;
  }
  return false;
}
