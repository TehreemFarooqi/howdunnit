// Comment text in indexed code, found from the index's stored (already redacted) lines. Nothing here opens a file or
// calls a model: the callers pass lines read from the index. A comment states what a developer meant at the time; it may
// be out of date, so it is evidence of intent and is checked against the code before a decision counts as current.

/** A comment: 1-based inclusive line numbers, and its words without the comment marks. */
export interface CommentBlock {
  start: number;
  end: number;
  text: string;
}

export interface ScanOptions {
  /** The language name the index stores for the file ('python' reads docstrings). */
  lang: string;
  /** The index has symbols for the file (a parse or line patterns): block comments and docstrings are read too. */
  structured: boolean;
}

/** A comment is a candidate when it is at least this long (whitespace runs counted as one character). */
export const CANDIDATE_MIN_CHARS = 120;
/** The most characters of one comment that are shown to a model and kept as its source text. */
export const COMMENT_CHARS = 5_000;
/** Lines after a comment that are looked at for the code it sits on, and the most characters of that code shown. */
export const IMPL_LINES = 40;
export const IMPL_CHARS = 2_000;

const cueRegex = (w: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/ /g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu');

const RATIONALE = [
  'because',
  'so that',
  'otherwise',
  'instead',
  'rather than',
  'to avoid',
  'would',
  'used to',
  'no longer',
  'chosen',
  'deliberately',
  'on purpose',
  'reason',
  'why',
].map(cueRegex);
const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DATE = new RegExp(
  `\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}/\\d{1,2}/\\d{2,4}\\b|\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}\\b|\\b${MONTH}\\s+\\d{4}\\b`,
  'i',
);
const LICENCE = /\bcopyright\b|spdx-license-identifier|\bwarrant(?:y|ies)\b|all rights reserved/i;
/** A line of a parameter list: not prose, whatever words it holds. */
const PARAMETER_LINE =
  /^\s*(?:@(?:param|returns?|type|throws|arg|typedef|template|yields?)\b|:(?:param|type|returns?|rtype|raises?)\b)/i;

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** True when the comment text is long enough, is not a licence header and holds a rationale cue or a date. */
export function isCandidate(text: string): boolean {
  const t = squash(text);
  if (t.length < CANDIDATE_MIN_CHARS) return false;
  if (LICENCE.test(t)) return false;
  return RATIONALE.some((re) => re.test(t)) || DATE.test(t);
}

const LINE_MARKERS: Array<{ kind: 'slash' | 'hash' | 'dash' | 'star'; re: RegExp; strip: RegExp }> = [
  { kind: 'slash', re: /^\s*\/\//, strip: /^\s*\/\/+\s?/ },
  { kind: 'hash', re: /^\s*#(?![!A-Za-z])/, strip: /^\s*#+\s?/ },
  { kind: 'dash', re: /^\s*--(?=\s|-|$)/, strip: /^\s*--+\s?/ },
  { kind: 'star', re: /^\s*\*(?!\/)/, strip: /^\s*\*+\s?/ },
];

function lineMarker(line: string, structured: boolean): (typeof LINE_MARKERS)[number] | undefined {
  // A leading "*" belongs to a block comment in a file with symbols; only a file without them gets runs of it.
  return LINE_MARKERS.find((m) => (m.kind !== 'star' || !structured) && m.re.test(line));
}

/** The prose of a comment's lines: marks removed, parameter lines left out. */
function proseOf(lines: string[]): string {
  return lines
    .filter((l) => !PARAMETER_LINE.test(l))
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

const stripBlockLine = (line: string): string =>
  line
    .replace(/^\s*\/\*+\s?/, '')
    .replace(/\s*\*+\/\s*$/, '')
    .replace(/^\s*\*+(?!\/)\s?/, '')
    .trimEnd();

const stripDocLine = (line: string): string =>
  line
    .replace(/^\s*[rRuUbB]{0,2}("""|''')/, '')
    .replace(/("""|''')\s*$/, '')
    .trim();

/**
 * Every comment of a file, in line order. `lines[0]` is line 1; a line the index does not hold is an empty string.
 * Block comments and docstrings (Python) are read when the file has symbol support. Every file is read for runs of
 * at least two lines starting with `//`, `#`, `--` or, without symbol support, `*`. Single comment lines are not blocks
 * (see `commentLineSet`).
 */
export function findCommentBlocks(lines: string[], o: ScanOptions): CommentBlock[] {
  const out: CommentBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (o.structured && trimmed.startsWith('/*')) {
      let j = i;
      let at = line.indexOf('/*') + 2;
      let closed = false;
      for (; j < lines.length; j++) {
        if (lines[j].indexOf('*/', j === i ? at : 0) >= 0) {
          closed = true;
          break;
        }
        at = 0;
      }
      if (closed) {
        out.push({ start: i + 1, end: j + 1, text: proseOf(lines.slice(i, j + 1).map(stripBlockLine)) });
        i = j + 1;
        continue;
      }
    }
    if (o.structured && o.lang === 'python') {
      const m = /^[rRuUbB]{0,2}("""|''')/.exec(trimmed);
      if (m) {
        const quote = m[1];
        let j = i;
        let closed = trimmed.indexOf(quote, m[0].length) >= 0;
        while (!closed && j + 1 < lines.length) {
          j++;
          closed = lines[j].includes(quote);
        }
        if (closed) {
          out.push({ start: i + 1, end: j + 1, text: proseOf(lines.slice(i, j + 1).map(stripDocLine)) });
          i = j + 1;
          continue;
        }
      }
    }
    const marker = lineMarker(line, o.structured);
    if (marker) {
      let j = i;
      while (j + 1 < lines.length && lineMarker(lines[j + 1], o.structured)?.kind === marker.kind) j++;
      if (j > i)
        out.push({
          start: i + 1,
          end: j + 1,
          text: proseOf(lines.slice(i, j + 1).map((l) => l.replace(marker.strip, '').trimEnd())),
        });
      i = j + 1;
      continue;
    }
    i++;
  }
  return out;
}

/**
 * The 1-based numbers of the lines that are comments: those of every block, and every single line that starts with a
 * comment mark. Code left after these are taken out is "the code" of the file.
 */
export function commentLineSet(lines: string[], blocks: CommentBlock[], o: ScanOptions): Set<number> {
  const set = new Set<number>();
  for (const b of blocks) for (let n = b.start; n <= b.end; n++) set.add(n);
  lines.forEach((l, k) => {
    if (lineMarker(l, o.structured)) set.add(k + 1);
  });
  return set;
}

/** How to read a stored file: block comments and docstrings only when the index has symbols for it. */
export const scanOptionsOf = (f: { lang: string; method: string }): ScanOptions => ({
  lang: f.lang,
  structured: f.method === 'tree-sitter' || f.method === 'regex',
});

/** The comment text kept as a ref's source: clipped to COMMENT_CHARS. */
export const commentText = (b: CommentBlock): string =>
  b.text.length > COMMENT_CHARS ? b.text.slice(0, COMMENT_CHARS) : b.text;

/** The code that follows a comment: the lines after it (at most IMPL_LINES), without comment lines and blank lines, at most IMPL_CHARS. */
export function codeBelow(
  lines: string[],
  comments: Set<number>,
  end: number,
): { from: number; to: number; text: string } | null {
  const kept: Array<{ n: number; text: string }> = [];
  let chars = 0;
  for (let n = end + 1; n <= Math.min(lines.length, end + IMPL_LINES); n++) {
    const l = lines[n - 1];
    if (comments.has(n) || l.trim() === '') continue;
    if (chars + l.length + 1 > IMPL_CHARS) break;
    kept.push({ n, text: l });
    chars += l.length + 1;
  }
  if (kept.length === 0) return null;
  return { from: kept[0].n, to: kept[kept.length - 1].n, text: kept.map((k) => k.text).join('\n') };
}

/** The refs of a code episode: `code:<rel>:<start>-<end>` is a comment, `impl:<rel>:<start>-<end>` the code under it. */
export function parseCodeRef(ref: string): { kind: 'code' | 'impl'; rel: string; start: number; end: number } | null {
  const m = /^(code|impl):(.+):(\d+)-(\d+)$/.exec(ref);
  return m ? { kind: m[1] as 'code' | 'impl', rel: m[2], start: Number(m[3]), end: Number(m[4]) } : null;
}
export const codeRef = (rel: string, start: number, end: number): string => `code:${rel}:${start}-${end}`;
export const implRef = (rel: string, start: number, end: number): string => `impl:${rel}:${start}-${end}`;

/** What a file holds now, for a check with no model: the words of its comments, and its code outside comments. */
export interface FileView {
  comments: string;
  code: string;
}

/** Whitespace runs to one space, curly quotes to straight (the same folding `normaliseQuote` applies to quotes). */
const fold = (s: string): string =>
  s
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();

export function viewOf(lines: string[], o: ScanOptions): FileView {
  const blocks = findCommentBlocks(lines, o);
  const comment = commentLineSet(lines, blocks, o);
  return {
    comments: fold(blocks.map(commentText).join('\n')),
    code: fold(lines.filter((_, k) => !comment.has(k + 1)).join('\n')),
  };
}

/**
 * True when a comment block of the file's current lines overlaps `start..end` and its words hold `quote` (whitespace folded).
 * A reference to lines is only as good as this: after an edit the same line numbers may hold other code.
 */
export function commentHoldsQuote(lines: string[], o: ScanOptions, start: number, end: number, quote: string): boolean {
  const needle = fold(quote);
  if (needle === '') return false;
  return findCommentBlocks(lines, o).some((b) => b.start <= end && b.end >= start && fold(b.text).includes(needle));
}
