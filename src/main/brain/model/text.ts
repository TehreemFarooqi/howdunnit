// Pure text helpers shared by the layers of the brain.

/** Control characters (a run of them) to one space. Line breaks and tabs are control characters too. */
export const controlToSpace = (text: string): string => text.replace(/\p{Cc}+/gu, ' ');

/**
 * Untrusted text as one line: control characters and runs of white space become one space, ends trimmed, then cut to `max`
 * UTF-16 units when given (a cut may split a surrogate pair: text already stored was cut this way, and the same input must give the same text).
 */
export function clean(text: string, max?: number): string {
  const line = controlToSpace(text).replace(/\s+/g, ' ').trim();
  return max === undefined ? line : line.slice(0, max);
}

/** Words of a question as a safe FTS5 query: quoted terms joined with OR, so no operator or syntax in the input can matter. */
export function matchQuery(question: string): string {
  const words = [
    ...new Set(
      [
        ...question
          .slice(0, 2000)
          .toLowerCase()
          .matchAll(/[\p{L}\p{N}]{2,40}/gu),
      ].map((m) => m[0]),
    ),
  ].slice(0, 24);
  return words.map((w) => `"${w}"`).join(' OR ');
}

/** "runAnswer" → ["run", "Answer"]; "HTTPServer" → ["HTTP", "Server"]. */
export function splitCamel(word: string): string[] {
  return word
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(' ');
}
