import { isToolDirective } from '../index/comments';
import type { CommentRange, FileIndexRow, Store } from '../index/store';

// The writers of the notes read code without its comments: a comment says what someone meant,
// and the notes describe what the code does. Each comment's characters are replaced by spaces and every line break is
// kept, so line numbers and the columns of the code do not move and a link still points at the lines it names. Only what a
// writer is shown changes; the index keeps the files as they are.
//
// The spans come from the file's own parse, stored when the folder was read (index/comments.ts). A file with no stored
// spans (a language without a grammar, a file with more comments than the cap, a file indexed before they were stored) is
// shown as it is. Nothing here looks at the text to guess what a comment is.

/** The stored lines of a file, 1-based by position (index 0 is line 1); `held` says which lines the index holds (a blank line is held). */
export function storedLines(store: Store, row: FileIndexRow): { lines: string[]; held: boolean[] } {
  const lines: string[] = Array.from({ length: row.lines }, () => '');
  const held: boolean[] = Array.from({ length: row.lines }, () => false);
  for (const c of store.docs.chunksOf(row.path)) {
    const m = /^L(\d+)-(\d+)$/.exec(c.locator);
    if (!m) continue;
    const a = Number(m[1]);
    // A chunk is one header line ("File: ... (lines a-b)") then lines a..b.
    const body = c.text.split('\n').slice(1);
    for (let i = 0; i < body.length && a + i <= Number(m[2]) && a + i <= row.lines; i++) {
      lines[a + i - 1] = body[i];
      held[a + i - 1] = true;
    }
  }
  return { lines, held };
}

/** The first line of a span: only that line is ever tested, and only that line of a directive is kept. */
function firstLineOf(lines: string[], r: CommentRange): string {
  const line = lines[r.startRow] ?? '';
  return line.slice(r.startCol, r.startRow === r.endRow ? r.endCol : line.length);
}

/** The lines with each span replaced by spaces, except a comment a tool reads (index/comments.ts): same number of lines, and the code outside the spans where it was. A span past a line's end or past the last line is cut to what exists. */
export function blankComments(lines: string[], ranges: CommentRange[]): string[] {
  if (ranges.length === 0) return lines;
  const out = [...lines];
  for (const r of ranges) {
    // A directive keeps its first line; the rest of a longer span is ordinary comment text and is blanked.
    const directive = isToolDirective(firstLineOf(lines, r), r.startRow === 0 && r.startCol === 0);
    if (directive && r.endRow === r.startRow) continue;
    for (let row = directive ? r.startRow + 1 : r.startRow; row <= r.endRow && row < out.length; row++) {
      const line = out[row];
      const from = Math.min(row === r.startRow ? r.startCol : 0, line.length);
      const to = Math.min(row === r.endRow ? r.endCol : line.length, line.length);
      if (to > from) out[row] = line.slice(0, from) + ' '.repeat(to - from) + line.slice(to);
    }
  }
  return out;
}

/** A per-file cache so that a tool answers many calls on one file with one read of the index. */
export function commentFreeReader(store: Store): {
  lines(row: FileIndexRow): string[];
  held(row: FileIndexRow): boolean[];
} {
  const cache = new Map<number, { lines: string[]; held: boolean[] }>();
  const get = (row: FileIndexRow): { lines: string[]; held: boolean[] } => {
    let e = cache.get(row.id);
    if (!e) {
      const { lines, held } = storedLines(store, row);
      e = { lines: blankComments(lines, store.symbols.commentRangesOf(row.id)), held };
      cache.set(row.id, e);
    }
    return e;
  };
  return { lines: (row) => get(row).lines, held: (row) => get(row).held };
}

/** The text of one chunk (header line, then its lines from line `from`) with the lines of the file as they are shown to a writer. */
export function chunkAsShown(text: string, from: number, shown: string[], held: boolean[]): string {
  const [head, ...body] = text.split('\n');
  return [head, ...body.map((l, i) => (held[from + i - 1] ? shown[from + i - 1] : l))].join('\n');
}

/**
 * Lines `start` to `end` of a file as a writer is shown them: each held line as `<number>: <text>`, comments blanked. The one place this
 * is made, so what `read_range` returns and what a page's starting material holds are the same text.
 */
export function numberedLines(
  reader: { lines(row: FileIndexRow): string[]; held(row: FileIndexRow): boolean[] },
  row: FileIndexRow,
  start: number,
  end: number,
): string[] {
  const shown = reader.lines(row);
  const held = reader.held(row);
  const out: string[] = [];
  for (let n = start; n <= end; n++) if (held[n - 1]) out.push(`${n}: ${shown[n - 1]}`);
  return out;
}
