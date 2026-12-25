import { posix } from 'node:path';
import { matcher, type Budget } from './pattern';
import { row, type Missed, type Row, type Source } from './source';

// A find-and-replace in a script whose pattern matches no line of the file it is meant to change does nothing.

const SCRIPT_SUFFIXES = new Set(['.sh', '.bash', '.mk', '.yml', '.yaml', '.ps1']);
const SCRIPT_BYTES = 300_000;
/** A longer line is not a command somebody wrote. */
const LINE_CHARS = 2000;
/** How many quotes after one `sed` are tried as the start of its expression. */
const QUOTES_TRIED = 8;
/** How many steps of matching all commands of a project may take together. */
const MATCH_STEPS = 50_000_000;

interface Replace {
  /** The command from `sed` to the file it names. */
  whole: string;
  pattern: string;
  target: string;
  end: number;
}

/** The `sed 's/a/b/' file` whose quote opens at `quote`, or null. */
function replaceAt(line: string, start: number, quote: number): Replace | null {
  const mark = line[quote];
  const cut = line[quote + 2];
  if (line[quote + 1] !== 's' || cut === undefined || !'/|#,@~'.includes(cut)) return null;
  const nextCut = (from: number): number => {
    let i = line.indexOf(cut, from);
    while (i > 0 && line[i - 1] === '\\') i = line.indexOf(cut, i + 1);
    return i;
  };
  const first = nextCut(quote + 3);
  if (first < 0) return null;
  const tail = new RegExp(`[a-zA-Z]*${mark}?\\s+(\\S+)`, 'y');
  for (let i = nextCut(first + 1); i >= 0; i = nextCut(i + 1)) {
    tail.lastIndex = i + 1;
    const m = tail.exec(line);
    if (m)
      return {
        whole: line.slice(start, tail.lastIndex),
        pattern: line.slice(quote + 3, first),
        target: m[1],
        end: tail.lastIndex,
      };
  }
  return null;
}

function replaces(line: string, missed: Missed): Replace[] {
  const out: Replace[] = [];
  for (let start = line.indexOf('sed'); start >= 0; start = line.indexOf('sed', start + 1)) {
    if (/\w/.test(line[start + 3] ?? '')) continue;
    let tried = 0;
    for (let i = start + 3; i < line.length && line[i] !== '|' && line[i] !== ';'; i++) {
      if (line[i] !== '"' && line[i] !== "'") continue;
      if (++tried > QUOTES_TRIED) {
        missed.add('no-effect');
        break;
      }
      const found = replaceAt(line, start, i);
      if (!found) continue;
      out.push(found);
      start = found.end - 1;
      break;
    }
  }
  return out;
}

const QUOTES = '"\'`)';
function unwrapped(word: string): string {
  let a = 0;
  let z = word.length;
  while (a < z && QUOTES.includes(word[a])) a++;
  while (z > a && QUOTES.includes(word[z - 1])) z--;
  return word.slice(a, z);
}

/** The pattern of a `sed` command in the notation the matcher reads: without `-E`, brackets and `+ ? |` are plain unless escaped. */
function usualNotation(replace: Replace): string {
  let p = replace.pattern;
  if (!replace.whole.includes('-E') && !replace.whole.includes('-r'))
    p = p.replace(/\\([(){}|+?])|([(){}|+?])/g, (_, escaped: string | undefined, plain: string | undefined) =>
      escaped === undefined ? `\\${plain}` : escaped,
    );
  return p.replaceAll('[[:space:]]', '\\s').replaceAll('[:alnum:]', 'A-Za-z0-9').replaceAll('[:digit:]', '0-9');
}

export function noEffect(files: readonly Source[], missed: Missed): Row[] {
  const byRel = new Map(files.map((f) => [f.rel, f]));
  const budget: Budget = { left: MATCH_STEPS };
  const rows: Row[] = [];
  for (const file of files) {
    if (!SCRIPT_SUFFIXES.has(file.suffix) && file.base !== 'Makefile') continue;
    if (file.text.length > SCRIPT_BYTES) {
      missed.add('no-effect');
      continue;
    }
    file.lines.forEach((line, i) => {
      if (line.length > LINE_CHARS) {
        if (line.includes('sed')) missed.add('no-effect');
        return;
      }
      for (const replace of replaces(line, missed)) {
        const written = unwrapped(replace.target).replace(/^\$\{?\w+\}?\//, '');
        if (written.includes('$') || replace.pattern.replace(/\$$/, '').includes('$')) continue;
        const target = [written, posix.join(posix.dirname(file.rel), written)]
          .map((p) => byRel.get(posix.normalize(p)))
          .find(Boolean);
        if (!target) continue;
        const found = matcher(usualNotation(replace))?.(target.text, budget);
        // A pattern that cannot be followed, or no budget left to try it: nothing is known about this command.
        if (found === undefined || found === null) missed.add('no-effect');
        if (found !== false) continue;
        // The match it looks for may stand behind the cut of a line.
        if (target.cut) {
          missed.add('no-effect');
          continue;
        }
        rows.push(
          row({
            kind: 'no-effect',
            name: file.rel,
            text: `${file.rel} line ${i + 1}: the find-and-replace there looks for \`${replace.pattern.slice(0, 120)}\` in ${target.rel}, and no line of that file matches, so the command changes nothing`,
            rel: file.rel,
            line: i + 1,
          }),
        );
      }
    });
  }
  return rows;
}
