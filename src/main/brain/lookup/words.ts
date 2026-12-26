// The words a lookup counts, from a question and from a project alike: parts of names taken apart, endings cut off, common
// words left out, and two words that stand next to each other taken once more as a word of their own.

const STOP = new Set(
  'the and for are but not you all any can had has her was one our out day get him his how its may new now old see two way who did does what when where which why with that this from have will into they them then than there their about would could should just like also some been being more most only other over such very is it in on of to a an be by or as at we do if so up yes no currently actually really right okay well anything something thing things going want need project repo repository code'.split(
    ' ',
  ),
);

const ENDINGS = [
  'ational',
  'ization',
  'isation',
  'ations',
  'ation',
  'ition',
  'ments',
  'ment',
  'ness',
  'ingly',
  'ings',
  'ing',
  'edly',
  'ed',
  'ion',
  'ive',
  'able',
  'ible',
  'ers',
  'er',
  'or',
  'ize',
  'ise',
  'ity',
  'al',
  'ly',
];
/** A longer run of letters is data, not a word. */
const WORD_CHARS = 40;

export function stem(word: string): string {
  if (word.length < 4 || /\d/.test(word)) return word;
  let x = word
    .replace(/(sses)$/, 'ss')
    .replace(/ies$/, 'y')
    .replace(/([^su])s$/, '$1');
  for (const end of ENDINGS)
    if (x.endsWith(end) && x.length - end.length >= 4) {
      x = x.slice(0, -end.length);
      break;
    }
  return x
    .replace(/([bdfgmnprt])\1$/, '$1')
    .replace(/e$/, '')
    .replace(/y$/, 'i');
}

export const terms = (text: string): string[] =>
  (
    text
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      // "HTTPServer" is "HTTP Server". Looked for from the capital that starts the second word, so a long run is read once.
      .replace(/(?<=[A-Z])(?=[A-Z][a-z])/g, ' ')
      .toLowerCase()
      .match(/[a-z]+|\d+/g) ?? []
  )
    .filter((w) => w.length > 1 && w.length < WORD_CHARS && !STOP.has(w))
    .map(stem);

/**
 * A text's words and the pairs of words next to each other, line by line. Two numbers make no word, and neither does one
 * word twice.
 */
export function wordsAndPairs(text: string): { words: string[]; pairs: string[] } {
  const words: string[] = [];
  const pairs: string[] = [];
  for (const line of text.split('\n')) {
    const own = terms(line);
    for (let i = 0; i < own.length; i++) {
      words.push(own[i]);
      const [a, b] = [own[i - 1], own[i]];
      if (i > 0 && a !== b && !/^\d+$/.test(a + b)) pairs.push(`${a}~${b}`);
    }
  }
  return { words, pairs };
}
