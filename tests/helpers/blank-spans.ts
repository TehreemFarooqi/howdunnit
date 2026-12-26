import type { CommentRange } from '../../src/main/brain/index/store';

/** The lines with each comment span replaced by spaces, so a test can see which characters the stored positions cover. */
export function blankSpans(lines: string[], ranges: CommentRange[]): string[] {
  const out = [...lines];
  for (const r of ranges) {
    for (let row = r.startRow; row <= r.endRow && row < out.length; row++) {
      const line = out[row];
      const from = Math.min(row === r.startRow ? r.startCol : 0, line.length);
      const to = Math.min(row === r.endRow ? r.endCol : line.length, line.length);
      if (to > from) out[row] = line.slice(0, from) + ' '.repeat(to - from) + line.slice(to);
    }
  }
  return out;
}
