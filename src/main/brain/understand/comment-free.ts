import type { FileIndexRow, Store } from '../index/store';

// The lines of a file as the index stores them, for what reads the code from there.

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
