import { expect } from 'vitest';
import type { NewDoc } from '../../src/main/brain/types';

/** Every non-blank line is in exactly one chunk, and each chunk's text is exactly the lines its locator names (`bodies: false` checks the ranges only, for files whose text redaction changes). */
export function expectExactCover(text: string, docs: NewDoc[], opts: { bodies?: boolean } = {}): void {
  const lines = text.split(/\r?\n/);
  const covered = new Array<number>(lines.length).fill(0);
  for (const d of docs) {
    const m = /^L(\d+)-(\d+)$/.exec(d.locator);
    expect(m, d.locator).not.toBeNull();
    const [a, b] = [Number(m![1]), Number(m![2])];
    expect(a).toBeGreaterThanOrEqual(1);
    expect(b).toBeLessThanOrEqual(lines.length);
    expect(d.text.startsWith('File: ')).toBe(true);
    const body = d.text.slice(d.text.indexOf('\n') + 1);
    if (opts.bodies !== false)
      expect(body).toBe(
        lines
          .slice(a - 1, b)
          .map((l) => (l.length > 4000 ? `${l.slice(0, 4000)} [line cut]` : l))
          .join('\n'),
      );
    for (let i = a - 1; i < b; i++) covered[i]++;
  }
  lines.forEach((l, i) => {
    if (l.trim()) expect(covered[i], `line ${i + 1}`).toBe(1);
    else expect(covered[i]).toBeLessThanOrEqual(1);
  });
}
