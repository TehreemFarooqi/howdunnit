import type { PieceKind } from '../../model/piece';
import type { SymbolRow } from '../store';

/** How far a line is set in, a tab counting as four spaces. */
export const indentOf = (line: string): number => /^\s*/.exec(line)![0].replace(/\t/g, '    ').length;

const ENCLOSING = 3;
const HEAD_CHARS = 110;
const DECLARES =
  /\b(class|struct|enum|protocol|extension|interface|object|actor|func|fun|init|defmodule|defp?|get|set|val|var)\b/;
/** A declaration's first line without the bracket or `=` it ends on. Written out: a pattern for it would try every space. */
const headOf = (line: string): string => {
  const t = line.trim();
  return (/[{(=]$/.test(t) ? t.slice(0, -1).trimEnd() : t).replace(/\s+/g, ' ').slice(0, HEAD_CHARS);
};

const KEY = /^["']?[\w./ -]+["']?$/;

/** The key a settings line starts (`name:`, `- "a name" :`), or null. */
function keyOf(line: string): string | null {
  const t = line.trim();
  const colon = t.indexOf(':');
  if (colon < 0) return null;
  const before = t.slice(0, colon).trimEnd();
  const item = before.startsWith('- ') ? before.slice(2) : before;
  return KEY.test(before) || KEY.test(item) ? item.replace(/["']/g, '') : null;
}

/** An open level of indentation: a line that the lines set further in below it stand in. */
interface Level<T> {
  indent: number;
  up: Level<T> | null;
  trail: T;
}

/**
 * One pass over the file, keeping the levels that are open after each line. `read` says what a line adds to the trail of
 * the levels around it, or null for a line that opens no level. The result gives the trail that line `a`, set in by
 * `depth`, stands in.
 */
function levels<T>(
  lines: readonly string[],
  none: T,
  read: (line: string) => ((outer: T) => T) | null,
): (a: number, depth: number) => T {
  const after: Array<Level<T> | null> = [null];
  let top: Level<T> | null = null;
  for (const line of lines) {
    const add = line.trim() ? read(line) : null;
    if (add) {
      const indent = indentOf(line);
      while (top && top.indent >= indent) top = top.up;
      top = { indent, up: top, trail: add(top ? top.trail : none) };
    }
    after.push(top);
  }
  return (a, depth) => {
    let level = after[a - 1] ?? null;
    while (level && level.indent >= depth) level = level.up;
    return level ? level.trail : none;
  };
}

/**
 * What the lines `a` to `z` of a code or settings file stand in, outermost first: the first lines of the declarations
 * around them, or in a settings file the keys above them. The file is read once; the answer is then asked per piece.
 */
export function scopesOf(
  lines: readonly string[],
  symbols: readonly SymbolRow[],
  kind: PieceKind,
): (a: number, z: number) => string {
  if (kind === 'config') return keysAbove(lines);
  const spans = symbols
    .filter((s) => s.kind !== 'key' && s.endLine > s.startLine)
    .sort((x, y) => x.startLine - y.startLine || y.endLine - x.endLine);
  if (spans.length === 0) return declarationsAbove(lines);
  return (a, z) =>
    spans
      .filter((s) => s.startLine < a && s.endLine >= z)
      .slice(-ENCLOSING)
      .map((s) => headOf(lines[s.startLine - 1] ?? s.name))
      .join(' > ');
}

/** Without a parse that says where a declaration ends (no grammar): the declarations above that are set further out. */
function declarationsAbove(lines: readonly string[]): (a: number, z: number) => string {
  const above = levels<readonly string[]>(lines, [], (l) => {
    if (/^\s*(\/\/|\*|\/\*|[)}\]])/.test(l)) return null;
    return DECLARES.test(l) ? (outer) => [...outer, headOf(l)].slice(-ENCLOSING) : (outer) => outer;
  });
  return (a, z) => above(a, indentOf(lines.slice(a - 1, z).find((l) => l.trim()) ?? '')).join(' > ');
}

function keysAbove(lines: readonly string[]): (a: number) => string {
  const above = levels(lines, '', (l) => {
    if (/^\s*(#|\/\/)/.test(l)) return null;
    const key = keyOf(l);
    return key === null ? null : (outer) => (outer ? `${outer} > ${key}` : key);
  });
  return (a) => above(a, indentOf(lines[a - 1] ?? ''));
}
