import type { NewDoc } from '../types';
import type { FileFacts } from './facts';
import type { SymbolRow } from './store';

export const MAX_CHUNK_LINES = 60;
export const MAX_CHUNK_CHARS = 2000;
export const MAX_LINE_CHARS = 4000;
export const MIN_CHUNK_LINES = 8;
const COMMENT_ABOVE = /^\s*(\/\/|#|\/\*|\*|@|--)/;

export interface Range {
  /** 0-based first line. */
  a: number;
  /** 0-based line after the last. */
  b: number;
}

/**
 * Cut the file's lines at `starts`, cut any piece longer than the line or character cap on line boundaries, and trim
 * blank lines off both ends, then merge small neighbours. Pieces are sorted and never overlap; every non-blank line lands in exactly one.
 */
export function planRanges(lines: string[], starts: number[], minLines: number = MIN_CHUNK_LINES): Range[] {
  const cuts = [...new Set([0, ...starts.filter((s) => s > 0 && s < lines.length)])].sort((x, y) => x - y);
  const out: Range[] = [];
  const push = (a: number, b: number): void => {
    while (a < b && lines[a].trim() === '') a++;
    while (b > a && lines[b - 1].trim() === '') b--;
    if (a < b) out.push({ a, b });
  };
  cuts.forEach((from, i) => {
    const to = cuts[i + 1] ?? lines.length;
    let a = from;
    let chars = 0;
    for (let j = from; j < to; j++) {
      const len = Math.min(lines[j].length, MAX_LINE_CHARS) + 1;
      if (j > a && (j - a >= MAX_CHUNK_LINES || chars + len > MAX_CHUNK_CHARS)) {
        push(a, j);
        a = j;
        chars = 0;
      }
      chars += len;
    }
    push(a, to);
  });
  if (minLines <= 0) return out;
  // A one-line chunk (a lone constant, a brace, a key) is a poor unit of evidence and BM25 favours short documents:
  // merge a small piece forward while the result still fits the caps. A symbol span is never split by this.
  const nonBlank = (r: Range): number => {
    let n = 0;
    for (let i = r.a; i < r.b; i++) if (lines[i].trim() !== '') n++;
    return n;
  };
  const size = (a: number, b: number): number => {
    let n = 0;
    for (let i = a; i < b; i++) n += Math.min(lines[i].length, MAX_LINE_CHARS) + 1;
    return n;
  };
  const merged: Range[] = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && nonBlank(last) < minLines && r.b - last.a <= MAX_CHUNK_LINES && size(last.a, r.b) <= MAX_CHUNK_CHARS)
      last.b = r.b;
    else merged.push({ ...r });
  }
  return merged;
}

/**
 * Where chunks of a code file should begin (0-based line indexes). `spans` is true when symbols carry real end lines
 * (a parse); a regex symbol only knows where it starts.
 */
export function symbolStarts(lines: string[], symbols: SymbolRow[], spans: boolean): number[] {
  const out: number[] = [];
  const above = (idx: number): number => {
    let i = Math.min(idx, lines.length); // a malformed symbol row past the end of the file must not throw
    while (i > 0 && lines[i - 1].trim() !== '' && COMMENT_ABOVE.test(lines[i - 1])) i--;
    return i;
  };
  const top = symbols.filter((s) => s.depth === 0);
  for (const s of symbols) {
    if (s.depth === 0) {
      out.push(above(s.startLine - 1));
      if (spans && s.endLine < lines.length) out.push(s.endLine);
    } else if (spans && s.depth === 1) {
      const parent = top.find((p) => p.startLine <= s.startLine && p.endLine >= s.endLine);
      if (parent && parent.endLine - parent.startLine + 1 > MAX_CHUNK_LINES) out.push(above(s.startLine - 1));
    }
  }
  return out;
}

/** Chunks of already-redacted lines; `firstLine` is the 1-based number of `lines[0]`, `starts` are symbol cut points. */
function chunksOf(
  rel: string,
  lines: string[],
  firstLine: number,
  abs: string,
  mtimeMs: number,
  starts: number[],
  label: (a: number, b: number) => string,
): NewDoc[] {
  const off = firstLine - 1;
  return planRanges(lines, starts).map(({ a, b }) => {
    const tag = label(a, b);
    const body = lines
      .slice(a, b)
      .map((l) => (l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)} [line cut]` : l))
      .join('\n');
    return {
      kind: 'code' as const,
      source: abs,
      locator: `L${a + 1 + off}-${b + off}`,
      ts: mtimeMs,
      text: `File: ${rel} (lines ${a + 1 + off}-${b + off})${tag ? ` | ${tag}` : ''}\n${body}`,
    };
  });
}

/** Chunks of one stretch of a large file (no symbols), in line windows. `lines` must already be redacted. */
export function chunkLines(rel: string, lines: string[], firstLine: number, abs: string, mtimeMs: number): NewDoc[] {
  return chunksOf(rel, lines, firstLine, abs, mtimeMs, [], () => '');
}

/**
 * Chunks of one file, every one naming its file and exact lines. Code is cut along symbol spans; without facts, in line windows. `text` must already be redacted.
 */
export function chunkFile(rel: string, text: string, abs: string, mtimeMs: number, facts?: FileFacts): NewDoc[] {
  const lines = text.split(/\r?\n/);
  const starts =
    facts && facts.symbols.length > 0 ? symbolStarts(lines, facts.symbols, facts.method === 'tree-sitter') : [];
  const label = (a: number, b: number): string =>
    (facts?.symbols ?? [])
      .filter((s) => s.depth <= 1 && s.startLine > a && s.startLine <= b)
      .slice(0, 3)
      .map((s) => `${s.kind} ${s.name}`)
      .join('; ');
  return chunksOf(rel, lines, 1, abs, mtimeMs, starts, label);
}
