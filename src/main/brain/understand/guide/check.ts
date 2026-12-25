import type { Fact, FactKind } from '../../model/fact';
import { citationsOf, isFileWord, MARKED, type ProjectIndex } from './citations';

// What the guide cites is compared with the project. A name or path in brackets that does not exist is taken out of the
// brackets, the sentence stays. "(checked across all files)" is left only where the facts of one kind, which a program read out of
// all files, hold every name the line cites. Brackets and code marks are paired one line at a time, by going through the line once.

const CHECKED = /checked across all files/gi;
const CHECKED_HERE = /checked across all files/i;

/** A document the app does not read, and a product written like a file: neither can be judged by the files. */
const UNREAD = /\.(?:md|mdx|markdown|rst|txt|adoc)(?::\d{1,7}(?:-\d{1,7})?)?$/i;
const PRODUCT = /^[A-Z][A-Za-z0-9]{0,30}\.js$/;
const unjudged = (name: string): boolean => UNREAD.test(name) || PRODUCT.test(name);

/** Words that only join a citation to its sentence: a piece left with nothing else says nothing. */
const JOINING = new Set(
  'a an the this that its and or in on at of to by for from with as is see also both here there under via set read defined declared listed named called line lines file files e g i eg ie'.split(
    ' ',
  ),
);
const LINE_NUMBER = /\blines? \d{1,7}(?:-\d{1,7})?/gi;
const saysSomething = (text: string): boolean =>
  (text.replace(LINE_NUMBER, 'line').match(/[\p{L}\p{N}]+/gu) ?? []).some((w) => !JOINING.has(w.toLowerCase()));

/** Words that led to a citation that is gone. */
const LEADING_TO = new Set(['in', 'at', 'on', 'from', 'of', 'by', 'via', 'under']);
function trimLeadingTo(text: string): string {
  const words = text.split(' ');
  while (words.length > 1 && LEADING_TO.has(words[words.length - 1])) words.pop();
  return words.join(' ');
}

/** A text without the separators at its end. */
function trimEndMarks(text: string): string {
  let end = text.length;
  while (end > 0 && (',;:'.includes(text[end - 1]) || /\s/.test(text[end - 1]))) end--;
  return text.slice(0, end);
}

/** Where the brackets of a line open and close, outermost only. Code marks are stepped over. */
function brackets(line: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let depth = 0;
  let open = 0;
  let marks = true;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '`' && marks) {
      const end = line.indexOf('`', i + 1);
      if (end < 0) marks = false;
      else i = end;
    } else if (c === '(') {
      if (depth++ === 0) open = i;
    } else if (c === ')' && depth > 0) {
      if (--depth === 0) out.push([open, i]);
    }
  }
  return out;
}

/** The pieces of a bracket's inside, split at commas and semicolons that stand outside code marks and inner brackets. */
function pieces(inside: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  let marked = false;
  for (let i = 0; i < inside.length; i++) {
    const c = inside[i];
    if (c === '`') marked = !marked;
    else if (marked) continue;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && (c === ',' || c === ';')) {
      out.push(inside.slice(from, i + 1));
      from = i + 1;
    }
  }
  out.push(inside.slice(from));
  return out;
}

/** The inside of a bracket without the citations that do not exist, or null when nothing was taken out. */
function cleaned(inside: string, index: ProjectIndex): string | null {
  let taken = false;
  const kept = pieces(inside).flatMap((piece) => {
    let gone = false;
    let text = piece.replace(MARKED, (all, name: string) => {
      if (name.trim().length < 2 || name.length > 160 || unjudged(name) || index.exists(name)) return all;
      gone = true;
      return '';
    });
    // Asked once: the text is as long as the bracket, and it may hold very many words.
    const coded = text.includes('`');
    text = text.replace(/[\w./-]+/g, (word) => {
      // A word inside code marks was judged with them.
      if (!word.includes('.') || !isFileWord(word) || unjudged(word) || coded || index.exists(word)) return word;
      gone = true;
      return '';
    });
    if (!gone) return [piece];
    taken = true;
    // What is left of a piece whose citation went: keep it only if it still says something. Brackets left empty go.
    const rest = trimLeadingTo(
      text
        .replace(/\s+/g, ' ')
        .replace(/(^| )\( ?\)/g, '')
        .trim(),
    );
    return saysSomething(rest) ? [` ${rest}`] : [];
  });
  return taken ? trimEndMarks(kept.join('').trim()) : null;
}

/** For each word of a complete list of facts, the kinds of those facts. */
type Holding = ReadonlyMap<string, ReadonlySet<FactKind>>;

/**
 * Whether the facts of one kind together hold every name a line cites, and the line cites one. A citation that has no name
 * to look for, such as "-k", is held by no fact.
 */
function saidByFacts(line: string, holding: Holding): boolean {
  let kinds: FactKind[] | undefined;
  for (const cited of citationsOf(line.replace(CHECKED, ''))) {
    // A path is asked for by its file name.
    const own = cited.slice(cited.lastIndexOf('/') + 1).match(/[A-Za-z_]\w+/g);
    if (!own) return false;
    for (const word of own) {
      const held = holding.get(word);
      if (!held) return false;
      // There are only as many kinds as there are fact kinds, so this is little work per word.
      kinds = kinds ? kinds.filter((k) => held.has(k)) : [...held];
      if (!kinds.length) return false;
    }
  }
  return kinds !== undefined;
}

const readInCode = (found: string): string => (found.startsWith('C') ? 'Read in the code' : 'read in the code');

function checkLine(given: string, index: ProjectIndex, holding: Holding): string {
  const line = CHECKED_HERE.test(given) && !saidByFacts(given, holding) ? given.replace(CHECKED, readInCode) : given;
  if (!line.includes('(')) return line;
  let out = '';
  let from = 0;
  for (const [open, close] of brackets(line)) {
    const inside = cleaned(line.slice(open + 1, close), index);
    if (inside === null) continue;
    const before = line.slice(from, open);
    out += inside === '' ? before.replace(/ $/, '') : `${before}(${inside})`;
    from = close + 1;
  }
  return out + line.slice(from);
}

/** `facts` are those the writer was given; `incomplete` the kinds whose lists are not complete. */
export function checkText(
  text: string,
  index: ProjectIndex,
  facts: readonly Fact[],
  incomplete: ReadonlySet<FactKind>,
): string {
  const holding = new Map<string, Set<FactKind>>();
  for (const f of facts) {
    if (incomplete.has(f.kind)) continue;
    for (const m of `${f.name ?? ''} ${f.text}`.matchAll(/[A-Za-z_]\w+/g)) {
      const has = holding.get(m[0]);
      if (has) has.add(f.kind);
      else holding.set(m[0], new Set([f.kind]));
    }
  }
  return text
    .split('\n')
    .map((line) => checkLine(line, index, holding))
    .join('\n');
}
