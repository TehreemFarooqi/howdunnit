import type { Node as SyntaxNode } from 'web-tree-sitter';
import type { Piece, PieceKind } from '../../model/piece';
import { MAX_LINE_CHARS } from '../chunks';
import type { SymbolRow } from '../store';
import { indentOf, scopesOf } from './scope';

// Cuts a file into pieces where its own structure breaks: a node of the syntax tree that is too big is split into its
// children, and neighbours that fit together are joined. Sizes count characters other than white space.

export const MAX_PIECE_CHARS = 600;
/** How far a small piece may take its neighbour past the maximum. */
export const MAX_JOINED_CHARS = MAX_PIECE_CHARS * 1.15;
const SMALL_PIECE_CHARS = MAX_PIECE_CHARS / 6;
/** A unit that cannot be split along its structure is cut every this many lines. */
const PLAIN_LINES = 28;
const MAX_DEPTH = 40;
const MAX_NAMES = 40;
const BRACKET_LANGUAGES = /\.(swift|kts?|ex|exs|java|proto|gradle|tf|cpp|php)$/i;

/** A line as a piece stores it: a minified one is cut. */
export const cutLine = (line: string): string =>
  line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)} [line cut]` : line;

/** First and last line, 1-based and inclusive. */
export type Span = [number, number];

/** A stretch of lines that belongs together, with the stretches inside it. */
interface Unit {
  a: number;
  z: number;
  kids: () => Unit[];
}

function unitsOfTree(node: SyntaxNode): Unit[] {
  const out: Unit[] = [];
  // The nodes of the last unit: statements that share lines are one unit, and its kids are the units of each of them.
  let nodes: SyntaxNode[] = [];
  let lead = -1;
  const children = node.namedChildren;
  children.forEach((c, i) => {
    if (!c) return;
    const a = c.startPosition.row + 1;
    const end = c.endPosition;
    const z = Math.max(a, end.column === 0 && end.row > c.startPosition.row ? end.row : end.row + 1);
    // A comment or an annotation belongs to what follows it.
    if (/comment|attribute|decorator|annotation/.test(c.type)) {
      if (lead < 0) lead = a;
      if (i === children.length - 1) out.push({ a: lead, z, kids: () => [] });
      return;
    }
    const from = lead > 0 ? lead : a;
    lead = -1;
    const last = out.at(-1);
    if (last && from <= last.z) {
      last.z = Math.max(last.z, z);
      nodes.push(c);
    } else {
      const own = (nodes = [c]);
      out.push({ a: from, z, kids: () => own.flatMap(unitsOfTree) });
    }
  });
  return out;
}

// The lines below come from project files and can be very long, so whatever looks at a whole line does it in one pass.

/** The line without what follows `//`. */
const beforeComment = (line: string): string => {
  const at = line.indexOf('//');
  return at < 0 ? line : line.slice(0, at);
};

const LINE_END = /[\n\r\u2028\u2029]/;

/** The line with what stands between quotes taken out: its brackets are text, not structure. A quote that is never closed stays. */
function withoutStrings(line: string): string {
  let out = '';
  let kept = 0;
  // Up to here a quote of this kind is known to have no end, so no later one is followed again.
  const open: Record<string, number> = { '"': -1, "'": -1 };
  for (let i = 0; i < line.length; i++) {
    const quote = line[i];
    if ((quote !== '"' && quote !== "'") || i <= open[quote]) continue;
    let j = i + 1;
    while (j < line.length && line[j] !== quote) {
      if (line[j] !== '\\') j++;
      else if (j + 1 < line.length && !LINE_END.test(line[j + 1])) j += 2;
      else break;
    }
    if (line[j] === quote) {
      out += `${line.slice(kept, i)}""`;
      kept = j + 1;
      i = j;
    } else open[quote] = j;
  }
  return out + line.slice(kept);
}

const BRACKET = /[{([]/;
const WORD = /\w/;
const SPACE = /\s/;

/**
 * Whether a line leaves a block open for the lines below: it ends in an opening bracket, or in one followed by the head
 * of a closure (`{ x, y in` in Swift, `{ x, y ->` in Kotlin).
 */
function opensBlock(line: string): boolean {
  const t = line.trimEnd();
  if (BRACKET.test(t.slice(-1))) return true;
  const arrow = t.endsWith('->');
  if (!arrow && !(t.endsWith('in') && !WORD.test(t.charAt(t.length - 3)))) return false;
  const head = t.length - 2; // where `->` or `in` starts
  const inHead = arrow ? /[\w\s,]/ : /[\w\s,:<>()]/;
  // Walk back over what a closure's head may hold. `next` is the first character after position i that is not a space.
  let next = head;
  for (let i = head - 1; i >= 0; i--) {
    const c = t[i];
    if (BRACKET.test(c) && next < head && WORD.test(t[next])) return true;
    if (!inHead.test(c)) return false;
    if (!SPACE.test(c)) next = i;
  }
  return false;
}

/** The statements between two lines of a language with brackets: each runs until its brackets are closed again. */
function unitsOfBrackets(lines: readonly string[], a: number, z: number): Unit[] {
  const out: Unit[] = [];
  let from = -1;
  let depth = 0;
  let lead = true;
  const unit = (x: number, y: number): Unit => ({
    a: x,
    z: y,
    kids: () => {
      let i = x;
      while (i < y && !opensBlock(beforeComment(lines[i - 1]))) i++;
      if (i >= y - 1) return [];
      const inner = unitsOfBrackets(lines, i + 1, y - 1);
      if (!inner.length) return [];
      inner.unshift({ a: x, z: i, kids: () => [] });
      inner.at(-1)!.z = y;
      return inner;
    },
  });
  for (let i = a; i <= z; i++) {
    const raw = lines[i - 1];
    const code = withoutStrings(beforeComment(raw));
    if (raw.trim() === '' && depth <= 0) {
      if (from > 0 && !lead) {
        out.push(unit(from, i - 1));
        from = -1;
      }
      continue;
    }
    if (from < 0) {
      from = i;
      lead = true;
    }
    const comment = /^\s*(\/\/|\/\*|\*|@\w|#)/.test(raw) && !/[{(]\s*$/.test(raw);
    if (!comment) lead = false;
    for (const c of code)
      if (c === '{' || c === '(' || c === '[') depth++;
      else if (c === '}' || c === ')' || c === ']') depth--;
    const goesOn =
      /^\s*[.)}\]]|^\s*(else|catch|finally|guard|where)\b/.test(lines[i] ?? '') || /[,=&|+(]\s*$/.test(code);
    if (depth <= 0 && !comment && !goesOn) {
      out.push(unit(from, i));
      from = -1;
      depth = 0;
    }
  }
  if (from > 0) out.push(unit(from, z));
  return out;
}

/** Settings and the like: a line and everything set further in below it. */
function unitsOfIndents(lines: readonly string[], a: number, z: number): Unit[] {
  const out: Unit[] = [];
  let base = Infinity;
  for (let i = a; i <= z; i++)
    if (lines[i - 1].trim() && !/^\s*#/.test(lines[i - 1])) base = Math.min(base, indentOf(lines[i - 1]));
  const unit = (x: number, y: number): Unit => ({
    a: x,
    z: y,
    kids: () => {
      let i = x;
      while (i < y && /^\s*(#|\/\/|$)/.test(lines[i - 1])) i++;
      if (i >= y - 1) return [];
      const inner = unitsOfIndents(lines, i + 1, y);
      if (inner.length < 2 && inner[0]?.a === x) return [];
      inner.unshift({ a: x, z: i, kids: () => [] });
      return inner;
    },
  });
  let from = a;
  let lead = true;
  for (let i = a; i <= z; i++) {
    const l = lines[i - 1];
    if (!l.trim()) continue;
    if (indentOf(l) <= base && !/^\s*[)}\]]/.test(l) && !lead) {
      out.push(unit(from, i - 1));
      from = i;
      lead = true;
    }
    if (!/^\s*(#|\/\/)/.test(l)) lead = false;
  }
  if (from <= z) out.push(unit(from, z));
  return out;
}

/**
 * Where the pieces of a code or settings file lie: along the syntax tree when the file was parsed (`root`; the spans are
 * worked out at once, so the tree may be freed after), else by brackets, else by indentation. Together they hold every line once.
 */
export function cutCode(rel: string, lines: readonly string[], root?: SyntaxNode): Span[] {
  const solid = [0];
  for (const l of lines) solid.push(solid[solid.length - 1] + l.replace(/\s+/g, '').length);
  const size = (a: number, z: number): number => solid[Math.min(z, lines.length)] - solid[Math.min(a, z + 1) - 1];
  const units = root
    ? unitsOfTree(root)
    : BRACKET_LANGUAGES.test(rel)
      ? unitsOfBrackets(lines, 1, lines.length)
      : unitsOfIndents(lines, 1, lines.length);
  const starts: number[] = [];
  const walk = (list: Unit[], depth: number): void => {
    let a = -1;
    let n = 0;
    const push = (): void => {
      if (a > 0) starts.push(a);
      a = -1;
      n = 0;
    };
    for (const x of list) {
      const s = size(x.a, x.z);
      if (n + s > MAX_PIECE_CHARS) {
        push();
        if (s > MAX_PIECE_CHARS) {
          let kids = depth < MAX_DEPTH ? x.kids() : [];
          // A node that only wraps another of the same lines says nothing about where to cut.
          for (let i = 0; i < 30 && kids.length === 1 && kids[0].a <= x.a && kids[0].z >= x.z; i++)
            kids = kids[0].kids();
          if (kids.length > 1 || (kids.length === 1 && (kids[0].a > x.a || kids[0].z < x.z))) {
            kids[0].a = Math.min(kids[0].a, x.a);
            kids.at(-1)!.z = Math.max(kids.at(-1)!.z, x.z);
            walk(kids, depth + 1);
          } else for (let i = x.a; i <= x.z; i += PLAIN_LINES) starts.push(i);
          continue;
        }
      }
      if (a < 0) a = x.a;
      n += s;
    }
    push();
  };
  walk(units, 0);
  // Whole lines: each piece runs up to where the next one starts.
  const ends = [...new Set([...starts.filter((a) => a > 1).map((a) => a - 1), lines.length])].sort((x, y) => x - y);
  const joined: Span[] = [];
  let from = 1;
  for (const end of ends) {
    if (end < from || end > lines.length) continue;
    const prev = joined.at(-1);
    if (
      prev &&
      (size(from, end) < SMALL_PIECE_CHARS || size(prev[0], prev[1]) < SMALL_PIECE_CHARS) &&
      size(prev[0], end) <= MAX_JOINED_CHARS
    )
      prev[1] = end;
    else joined.push([from, end]);
    from = end + 1;
  }
  return joined;
}

/**
 * The pieces of one file. `lines` are its redacted lines and `symbols` its redacted symbols; `spans` is what `cutCode`
 * gave for a code or settings file from its syntax tree, and is worked out here for a file that was not parsed.
 */
export function piecesOf(
  rel: string,
  lines: readonly string[],
  kind: PieceKind,
  symbols: readonly SymbolRow[],
  spans?: Span[],
): Piece[] {
  const scope = scopesOf(lines, symbols, kind);
  const cuts = (spans ?? cutCode(rel, lines)).map((span) => ({ span, scope: scope(span[0], span[1]) }));
  const named = symbols
    .filter((s) => s.kind !== 'key')
    .sort((x, y) => x.startLine - y.startLine || y.endLine - x.endLine);
  const out: Piece[] = [];
  for (const {
    span: [l0, l1],
    scope,
  } of cuts) {
    const text = lines
      .slice(l0 - 1, l1)
      .map(cutLine)
      .join('\n');
    if (text.trim() === '') continue;
    const names = named.filter((s) => s.startLine <= l1 && s.endLine >= l0).map((s) => s.name);
    out.push({ ord: out.length, l0, l1, kind, names: [...new Set(names)].slice(0, MAX_NAMES), scope, text });
  }
  return out;
}
