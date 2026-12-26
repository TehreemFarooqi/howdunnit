import { Slicer } from '../../lookup/slicer';
import type { CommentRange, FileIndexRow, Store } from '../../index/store';
import type { FileRole } from '../../index/facts';
import { pieceKind } from '../../index/pieces/product';
import { breaksLine } from '../sentences/batches';
import { storedLines } from '../comment-free';

// The project's own code as one text of at most so many characters: every product file, with what carries no fact taken out
// (comments, docstrings, imports, lone brackets, passing an error on, long runs of plain data). Tests, change logs, lock and
// generated files never. The same project gives the same bytes, or the provider's cache is lost. Every line is cut before it
// is looked at, and only the files that are taken are held.

const SETTINGS_LEAST = 60_000;
/** Examples and archives only fill a room that is still small. */
const SIDE_UNTIL = 500_000;
/** A settings file longer than this waits with the examples. */
const SETTINGS_LONG = 80_000;
const LINE_CHARS = 2_000;
/** The most of one comment that its first sentence is looked for in. */
const COMMENT_CHARS = 2_000;
/** A JSON file longer than this is read line by line like any other. */
const JSON_CHARS = 1_000_000;
const JSON_DEPTH = 32;

const SIDE =
  /(^|\/)(examples?|samples?|benchmarks?[^/]*|archive|archived|old|legacy|docs?|playground|demo-apps?)(\/|$)/i;
const LOCK =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|go\.sum|poetry\.lock|Cargo\.lock|composer\.lock|Gemfile\.lock)$/i;
/** Code for the guide beyond what the app calls code: schemas that say what travels between the parts. */
const SCHEMAS = /\.(tmdl|proto)$/i;
const CONFIG =
  /\.(ya?ml|json5?|toml|xml|ini|conf|cfg|properties|tpl|j2|flagd|gradle|mod|env|data)$|(^|\/)(Makefile|Dockerfile[^/]*|\.env[^/]*|data)$/i;
const LEGAL =
  /copyright|licen[sc]e|spdx|all rights reserved|eslint|swiftlint|swiftformat|nolint|noqa|type: ignore|pylint|pragma|go:(build|generate|embed)|^=+$|^-+$|MARK: -?\s*$/i;
const SLASHES = /\.(kts?|java|jsx?|tsx?|mjs|cjs|cs|php|rs|c|cc|cpp|h|hpp|scala|proto|go|swift|gradle)$/i;
const HASH = /\.(ya?ml|toml|sh|properties|ini|conf|cfg|ps1|env)$|Makefile$|Dockerfile/i;
/** The header a tool writes into what it generates, in the first lines. */
const GENERATED =
  // eslint-disable-next-line regexp/no-super-linear-backtracking, regexp/no-super-linear-move -- Tried on at most 600 characters: under 5 ms.
  /^\W*(code generated\b|@generated|(this (file|code) (is|was|has been) )?(auto-?|automatically )?generated (by|from|with|using)\b|.*\bdo not edit\b)/im;
// A bare name is taken whole, and one mark at most stands between it and its value: a line is tried in one way only.
const PLAIN =
  /^(["'][^"']*["']|[\w.$-]+(?![\w.$-]))\s*(?:[:=,]\s*)?(["'][^"']*["']|-?[\d.]+|true|false|null|None|True|False)?,?$/;

/** The first sentence of a comment, without its marks. A comment that is code switched off says nothing. */
function firstSentence(comment: string): string {
  const c = comment
    .slice(0, COMMENT_CHARS)
    .split('\n')
    .map((l) =>
      l
        .replace(/^\s*(\/\*+|\*+\/|\*|\/\/+|#+|--+|"""|''')?\s?/, '')
        .trimEnd()
        .replace(/(\*\/|"""|''')$/, '')
        .trim(),
    );
  if (LEGAL.test(c.join(' ').slice(0, 300))) return '';
  const said = c
    .filter(
      (l) => !/^(- ?)?(Parameters?|Returns?|Args|Raises|Throws)( \w+)? ?:/i.test(l) && !/^@(param|return)/.test(l),
    )
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (/[;{}]$/.test(said) || /^[\w.]+\(.*\)$/.test(said) || said.split(' ').length < 4) return '';
  const one = /^.{20,}?[.!?](?=\s|$)/.exec(said)?.[0] ?? said;
  return one.length > 200 ? `${one.slice(0, 200).replace(/\s\S*$/, '')} ...` : one;
}

/** Takes the comments out; with `say`, leaves the first sentence of each. Markers for tools ("+optional") are facts and stay. */
function blank(lines: string[], ranges: readonly CommentRange[], say: boolean): string[] {
  const out = [...lines];
  const runs: Array<{ first: number; last: number; whole: boolean; text: string }> = [];
  for (const { startRow: r0, startCol: c0, endRow: r1, endCol: c1 } of ranges) {
    if (r0 >= lines.length || /^\s*\/\/\s*\+/.test(lines[r0].slice(c0, c0 + 20))) continue;
    const whole = lines[r0].slice(0, c0).trim() === '';
    const last = runs[runs.length - 1];
    const joins = whole && last !== undefined && last.whole && last.last === r0 - 1;
    const run = joins ? last : { first: r0, last: r0, whole, text: '' };
    if (!joins) runs.push(run);
    run.last = r1;
    for (let r = r0; r <= r1 && r < out.length; r++) {
      const a = r === r0 ? c0 : 0;
      const z = Math.min(r === r1 ? c1 : out[r].length, out[r].length);
      if (z <= a) continue;
      if (say && run.text.length < COMMENT_CHARS) run.text += `${lines[r].slice(a, z)}\n`;
      out[r] = out[r].slice(0, a) + ' '.repeat(z - a) + out[r].slice(z);
    }
  }
  if (say)
    for (const run of runs) {
      const s = firstSentence(run.text);
      if (s === '') continue;
      if (run.whole) out[run.first] = `${/^\s*/.exec(lines[run.first])![0]}// ${s}`;
      else out[run.first] = `${out[run.first].trimEnd()} // ${s}`;
    }
  return out;
}

/** Where the comments are, for a language the index has no parser for. Text in quotes is stepped over. */
function scan(lines: readonly string[]): CommentRange[] {
  const out: CommentRange[] = [];
  let open: { startRow: number; startCol: number } | null = null;
  let triple = false;
  for (let r = 0; r < lines.length; r++) {
    const l = lines[r];
    let quote = '';
    for (let c = 0; c < l.length; c++) {
      if (open) {
        if (l.startsWith('*/', c)) {
          out.push({ ...open, endRow: r, endCol: c + 2 });
          open = null;
          c++;
        }
      } else if (triple) {
        if (l.startsWith('"""', c)) {
          triple = false;
          c += 2;
        }
      } else if (quote) {
        if (l[c] === '\\') c++;
        else if (l[c] === quote) quote = '';
      } else if (l.startsWith('"""', c)) {
        triple = true;
        c += 2;
      } else if (l[c] === '"' || l[c] === "'" || l[c] === '`') quote = l[c];
      else if (l.startsWith('//', c)) {
        out.push({ startRow: r, startCol: c, endRow: r, endCol: l.length });
        break;
      } else if (l.startsWith('/*', c)) {
        open = { startRow: r, startCol: c };
        c++;
      }
    }
  }
  return out;
}

function withoutXmlComments(text: string): string {
  let out = '';
  let from = 0;
  for (;;) {
    const open = text.indexOf('<!--', from);
    const close = open < 0 ? -1 : text.indexOf('-->', open + 4);
    if (close < 0) return out + text.slice(from);
    out += text.slice(from, open);
    from = close + 3;
  }
}

interface Kept {
  d: number;
  t: string;
}

function lean(rel: string, code: boolean, lines: string[], ranges: readonly CommentRange[], say: boolean): string {
  let all = blank(lines, ranges, say);
  if (ranges.length === 0 && HASH.test(rel))
    all = all.map((l) => (/^\s*#(?!!)/.test(l) ? '' : l.replace(/\s#\s.*$/, '')));
  if (rel.endsWith('.sql')) all = all.map((l) => l.replace(/(^|\s)--.*$/, ''));
  if (rel.endsWith('.xml')) all = withoutXmlComments(all.join('\n')).split('\n');
  const py = rel.endsWith('.py');
  const go = rel.endsWith('.go');
  const unit = go ? 1 : /\.(ya?ml|json5?|js|ts|tsx|jsx|rb|xml|swift|tf)$/.test(rel) ? 2 : 4;
  const imports = code && !/\.(sql|tmdl|sh|ps1)$/.test(rel);
  const kept: Kept[] = [];
  const depth = (indent: string): number => {
    const tabs = indent.split('\t').length - 1;
    return Math.round(tabs + (indent.length - tabs) / unit);
  };
  let block = false;
  for (let i = 0; i < all.length; i++) {
    const l = all[i].trimEnd();
    const t = l.trim();
    const indent = l.slice(0, l.length - t.length);
    // A string standing alone is a description, not code.
    const doc = py ? /^[rRbBuU]?("""|''')/.exec(t) : null;
    if (doc) {
      let z = i;
      if (!t.slice(doc[0].length).includes(doc[1])) while (z + 1 < all.length && !all[++z].includes(doc[1]));
      const s = say
        ? firstSentence(
            all
              .slice(i, Math.min(z + 1, i + 40))
              .join('\n')
              .replace(/^\s*[rRbBuU]/, ''),
          )
        : '';
      if (s) kept.push({ d: depth(indent), t: `# ${s}` });
      i = z;
      continue;
    }
    if (block) {
      if (t === ')') block = false;
      continue;
    }
    if (go && t === 'import (') {
      block = true;
      continue;
    }
    if (t === '' || /^[\])}>;,]+$/.test(t) || t === '{' || t === '(') continue;
    if (
      imports &&
      /^(@testable import\b|import\b|from \S+ import\b|package\b|using \w[\w.]*;|#include\b|use [\w\\]+;)/.test(t)
    )
      continue;
    if (/^\/\/ ?\+optional$/.test(t)) continue;
    // A Go field tag that repeats the field's own name says nothing new; "may be left out" stays.
    const tag = go && t.length <= 300 && t.endsWith('"`') ? /^(\w+)(\s.*?)`json:"(\w+)(,omitempty)?"`$/.exec(t) : null;
    const u =
      tag && tag[1].toLowerCase() === tag[3].toLowerCase()
        ? `${tag[1]}${tag[2].trimEnd()}${tag[4] ? ' // optional' : ''}`
        : t;
    kept.push({ d: depth(indent), t: u.replace(/\s+/g, ' ') });
  }
  const out: Kept[] = [];
  for (let i = 0; i < kept.length; i++) {
    const next = kept[i + 1]?.t ?? '';
    // Go: handing an error on, with nothing else, says nothing about the project.
    if (
      kept[i].t === 'if err != nil {' &&
      /^return\b.*\berr\)?$/.test(next) &&
      !next.includes('"') &&
      (kept[i + 2]?.d ?? 0) <= kept[i].d
    ) {
      i++;
      continue;
    }
    out.push(kept[i]);
  }
  // Long runs of plain data: the first ones say what the list is.
  const res: string[] = [];
  const put = (k: Kept): void => void res.push(' '.repeat(Math.min(k.d, 40)) + k.t);
  for (let i = 0; i < out.length;) {
    let j = i;
    while (j < out.length && out[j].d === out[i].d && PLAIN.test(out[j].t)) j++;
    if (j - i > 60) {
      for (let k = i; k < i + 12; k++) put(out[k]);
      put({ d: out[i].d, t: `(${j - i - 12} more entries like these)` });
      i = j;
    } else {
      // A short run is taken whole, so no line is tested twice.
      for (const k of out.slice(i, Math.max(j, i + 1))) put(k);
      i = Math.max(j, i + 1);
    }
  }
  return res.join('\n');
}

/** JSON without its quotes and brackets: one line per value, a step in per level. */
function plainJson(x: unknown, d: number, out: string[]): void {
  const p = ' '.repeat(d);
  const scalar = (v: unknown): boolean => v === null || typeof v !== 'object';
  if (d > JSON_DEPTH) out.push(`${p}(deeper entries)`);
  else if (Array.isArray(x)) {
    if (x.every(scalar)) out.push(`${p}${JSON.stringify(x)}`.slice(0, LINE_CHARS));
    else {
      const shape = (v: unknown): string =>
        scalar(v)
          ? typeof v
          : Object.keys(v as object)
              .sort()
              .join();
      // Many records of one shape are data; three show what they look like.
      const first = x.length > 12 ? shape(x[0]) : '';
      const alike = x.length > 12 && x.every((v) => shape(v) === first);
      for (const v of alike ? x.slice(0, 3) : x) {
        const at = out.length;
        plainJson(v, d + 1, out);
        if (out.length > at) out[at] = `${p}- ${out[at].trim()}`;
      }
      if (alike) out.push(`${p}(${x.length - 3} more entries like these)`);
    }
  } else if (x !== null && typeof x === 'object') {
    for (const [k, v] of Object.entries(x)) {
      const key = `${p}${k}`.slice(0, LINE_CHARS);
      if (scalar(v))
        out.push(`${key}: ${typeof v === 'string' ? v.slice(0, LINE_CHARS).replace(/\s+/g, ' ') : String(v)}`);
      else if (Array.isArray(v) && v.every(scalar)) out.push(`${key}: ${JSON.stringify(v).slice(0, LINE_CHARS)}`);
      else {
        out.push(key);
        plainJson(v, d + 1, out);
      }
    }
  } else out.push(`${p}${String(x).slice(0, LINE_CHARS)}`);
}

/** 1 code, 2 settings and build files, 3 examples, archives and very long settings files. */
type Tier = 1 | 2 | 3;

/**
 * What the app calls code is code for the guide, but for the settings and build files the guide gives their own room; a
 * settings module written in a programming language (settings.py) is code too.
 */
const isCode = (row: FileIndexRow): boolean => SCHEMAS.test(row.rel) || (row.role !== 'other' && !CONFIG.test(row.rel));

/** A file's text for the writer, without and with the first sentences of its comments; null when the file is not for it. */
function textOf(store: Store, row: FileIndexRow): { bare: string; said: string; tier: Tier } | null {
  if (LOCK.test(row.rel) || breaksLine(row.rel)) return null;
  const code = isCode(row);
  if (!code && !CONFIG.test(row.rel)) return null;
  const stored = storedLines(store, row).lines;
  const whole = stored.join('\n');
  const kind = pieceKind(row.rel, row.role as FileRole, whole);
  if (kind === null || kind === 'test') return null;
  if (stored.slice(0, 4).some((l) => GENERATED.test(l.slice(0, 300)))) return null;
  let bare: string | undefined;
  let said = '';
  if (/\.json$|(^|\/)data$/.test(row.rel) && whole.length <= JSON_CHARS && /^\s*[[{]/.test(whole)) {
    try {
      const out: string[] = [];
      plainJson(JSON.parse(whole.replace(/^\uFEFF/, '')), 0, out);
      bare = out.join('\n');
    } catch {
      // Not JSON after all (comments, a trailing comma): read line by line below.
    }
  }
  if (bare === undefined) {
    const lines = stored.map((l) => l.slice(0, LINE_CHARS));
    let ranges: CommentRange[] = store.symbols.commentRangesOf(row.id);
    if (ranges.length === 0 && SLASHES.test(row.rel)) ranges = scan(lines);
    bare = lean(row.rel, code, lines, ranges, false);
    if (code) said = lean(row.rel, code, lines, ranges, true);
  }
  if (bare.trim() === '') return null;
  return { bare, said, tier: SIDE.test(row.rel) ? 3 : code ? 1 : bare.length > SETTINGS_LONG ? 3 : 2 };
}

interface Candidate {
  row: FileIndexRow;
  tier: Tier;
  chars: number;
  said: number;
}

/** Room a file takes besides its text: its heading and the blank lines around it. */
const around = (rel: string): number => Buffer.byteLength(rel) + 12;
/** Room is counted in UTF-8 bytes, as a request is counted where it is received. */
const bytes = (text: string): number => Buffer.byteLength(text);
/** The most characters from the start of `text` that take at most `room` bytes, with no character parted. */
function within(text: string, room: number): number {
  const all = Buffer.from(text);
  let at = Math.min(room, all.length);
  while (at > 0 && at < all.length && (all[at] & 0xc0) === 0x80) at--;
  return all.toString('utf8', 0, at).length;
}
const nameOf = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1);
const byRel = (a: Candidate, b: Candidate): number => (a.row.rel < b.row.rel ? -1 : a.row.rel > b.row.rel ? 1 : 0);

/** Said of a file that holds nothing for the writer now, so that what rests on it is judged with that known. */
const NOTHING = '(this file holds nothing the guide is written from)';

/**
 * One file as a `## path` block, for writing single paragraphs again: every file asked for is given, with its comments'
 * first sentences while they fit, and cut at a line's end only when it is larger than the whole of `room`.
 */
export function fileBlock(store: Store, row: FileIndexRow, room: number): string {
  if (breaksLine(row.rel)) return '';
  const t = textOf(store, row);
  const head = `## ${row.rel}\n`;
  if (!t) return head + NOTHING;
  const text = head + (bytes(t.said) > bytes(t.bare) && bytes(head) + bytes(t.said) <= room ? t.said : t.bare);
  if (bytes(text) <= room) return text;
  const most = within(text, room);
  const end = text.lastIndexOf('\n', most);
  // The heading stays whole: the reader is told which file it is.
  return text.slice(0, end >= head.length ? end : Math.max(head.length, most));
}

/** Whether the writer of the guide would be given any text of the project at all. */
export async function hasGuideText(store: Store): Promise<boolean> {
  const slicer = new Slicer();
  for (const row of store.fileTable.eachFileIndexRow()) {
    await slicer.pause();
    if (textOf(store, row)) return true;
  }
  return false;
}

/**
 * The code and settings as `## path` blocks, at most `budget` characters. The files that are in it are added to `given`:
 * only what a writer had can be what it wrote rests on.
 */
export async function packCode(store: Store, budget: number, given?: Set<string>): Promise<string> {
  const cand: Candidate[] = [];
  const slicer = new Slicer();
  for (const row of store.fileTable.eachFileIndexRow()) {
    await slicer.pause();
    const t = textOf(store, row);
    if (t) cand.push({ row, tier: t.tier, chars: bytes(t.bare), said: bytes(t.said) });
  }
  // A file name that comes back dozens of times is one kind of file written out by a tool; three show what it looks like.
  const names = new Map<string, { count: number; chars: number }>();
  for (const c of cand) {
    if (c.tier !== 2) continue;
    const n = names.get(nameOf(c.row.rel)) ?? { count: 0, chars: 0 };
    names.set(nameOf(c.row.rel), { count: n.count + 1, chars: n.chars + c.chars });
  }
  // Settings and build files first, small ones first, in their own room; then the code, the files most others lean on
  // first; then examples and archives.
  const order = (c: Candidate): number => (c.tier === 2 ? 0 : c.tier);
  cand.sort(
    (a, b) => order(a) - order(b) || (a.tier === 1 ? b.row.rank - a.row.rank : a.chars - b.chars) || byRel(a, b),
  );
  const code = cand.reduce((s, c) => s + (c.tier === 1 ? c.chars + around(c.row.rel) : 0), 0);
  const rooms: Record<Tier, number> = {
    1: budget,
    2: Math.min(budget, Math.max(SETTINGS_LEAST, budget - code)),
    3: Math.min(SIDE_UNTIL, budget),
  };
  const taken: Array<Candidate & { say: boolean }> = [];
  const shown = new Map<string, number>();
  let used = 0;
  for (const c of cand) {
    const n = names.get(nameOf(c.row.rel));
    if (c.tier === 2 && n && n.count > 30 && n.chars > 60_000) {
      const seen = (shown.get(nameOf(c.row.rel)) ?? 0) + 1;
      shown.set(nameOf(c.row.rel), seen);
      if (seen > 3) continue;
    }
    const cost = c.chars + around(c.row.rel);
    if (used + cost > rooms[c.tier]) continue;
    used += cost;
    taken.push({ ...c, say: false });
  }
  // The comments go back in while the whole stays within the room, code first and the most used first.
  for (const c of [...taken].sort((a, b) => a.tier - b.tier || b.row.rank - a.row.rank || byRel(a, b)))
    if (c.said > c.chars && used + c.said - c.chars <= budget) {
      used += c.said - c.chars;
      c.say = true;
    }
  const out: string[] = [];
  for (const c of taken.sort(byRel)) {
    await slicer.pause();
    const t = textOf(store, c.row)!;
    given?.add(c.row.rel);
    out.push(`## ${c.row.rel}\n${c.say ? t.said : t.bare}`);
  }
  return out.join('\n\n');
}
