import { describe, expect, it } from 'vitest';
import {
  chunkFile,
  MAX_CHUNK_CHARS,
  MAX_CHUNK_LINES,
  planRanges,
  symbolStarts,
} from '../../../../src/main/brain/index/chunks';
import { extractFacts } from '../../../../src/main/brain/index/facts';
import { expectExactCover } from '../../../helpers/exact-cover';

describe('planRanges', () => {
  it('cuts at the given starts, trims blank edges and covers each non-blank line once', () => {
    const lines = ['a', '', 'b', 'c', '', '', 'd'];
    expect(planRanges(lines, [2, 6], 0)).toEqual([
      { a: 0, b: 1 },
      { a: 2, b: 4 },
      { a: 6, b: 7 },
    ]);
  });

  it('merges tiny neighbours into one chunk, but never past the caps and never a piece that is already big enough', () => {
    expect(planRanges(['a', '', 'b', 'c', '', '', 'd'], [2, 6])).toEqual([{ a: 0, b: 7 }]);
    const big = (n: string): string[] => Array.from({ length: 9 }, (_, i) => `${n}${i}`);
    const lines = [...big('x'), ...big('y')];
    expect(planRanges(lines, [9])).toEqual([
      { a: 0, b: 9 },
      { a: 9, b: 18 },
    ]); // 9 non-blank lines each: kept apart
    const wide = ['p', 'q'.repeat(1998), 'r'];
    expect(planRanges(wide, [1, 2])).toEqual([
      { a: 0, b: 1 },
      { a: 1, b: 2 },
      { a: 2, b: 3 },
    ]); // the 1,999-character line cannot merge with either neighbour
  });

  it('cuts a long run at MAX_CHUNK_LINES and at MAX_CHUNK_CHARS, on line boundaries', () => {
    const many = Array.from({ length: 130 }, (_, i) => `l${i}`);
    expect(planRanges(many, []).map((r) => r.b - r.a)).toEqual([MAX_CHUNK_LINES, MAX_CHUNK_LINES, 10]);
    const wide = Array.from({ length: 10 }, () => 'x'.repeat(900));
    const r = planRanges(wide, []);
    expect(r.every((x) => (x.b - x.a) * 901 <= MAX_CHUNK_CHARS + 901)).toBe(true);
    expect(r.reduce((n, x) => n + (x.b - x.a), 0)).toBe(10);
  });

  it('returns nothing for a blank file', () => expect(planRanges(['', '  ', '\t'], [])).toEqual([]));
});

describe('chunkFile', () => {
  const fn = (name: string, n: number): string =>
    [
      `/** ${name} */`,
      `export function ${name}() {`,
      ...Array.from({ length: n }, (_, i) => `  const v${i} = ${i};`),
      '}',
    ].join('\n');
  const SRC = [fn('alpha', 10), '', fn('beta', 70), '', 'export const tail = 1;'].join('\n');

  it('starts chunks at symbols, keeps the comment above with its function, and covers the file exactly', async () => {
    const facts = await extractFacts('src/m.ts', SRC);
    const docs = chunkFile('src/m.ts', SRC, 'C:\\p\\src\\m.ts', 7, facts);
    expectExactCover(SRC, docs);
    const alpha = docs.find((d) => d.text.includes('function alpha'))!;
    expect(alpha.text.split('\n')[1]).toBe('/** alpha */');
    expect(alpha.text.split('\n')[0]).toBe('File: src/m.ts (lines 1-13) | function alpha');
    expect(docs.filter((d) => d.text.includes('function beta')).length).toBeGreaterThanOrEqual(1); // 73 lines: split at the line cap
    expect(docs.every((d) => d.kind === 'code' && d.ts === 7 && d.source === 'C:\\p\\src\\m.ts')).toBe(true);
    expect(docs.at(-1)!.text).toContain('export const tail');
  });

  it('merges the small pieces of a short file into one chunk', async () => {
    const src = [
      '// Job queue.',
      'import { Pool } from "pg";',
      '',
      'const pool = new Pool();',
      '',
      '/** Claim jobs. */',
      'export async function claimJobs(limit: number) {',
      '  return limit;',
      '}',
    ].join('\n');
    const docs = chunkFile('src/queue.ts', src, 'C:\\p\\src\\queue.ts', 1, await extractFacts('src/queue.ts', src));
    expect(docs.map((d) => d.locator)).toEqual(['L1-9']);
    expectExactCover(src, docs);
  });

  it('falls back to line windows without facts', () => {
    const src = Array.from({ length: 130 }, (_, i) => `line${i}`).join('\n');
    const docs = chunkFile('src/a.js', src, 'C:\\p\\src\\a.js', 1);
    expect(docs.map((d) => d.locator)).toEqual(['L1-60', 'L61-120', 'L121-130']);
    expectExactCover(src, docs);
  });

  it('handles CRLF, tabs and a 5,000-character line', async () => {
    const src = ['function a() {', '\treturn 1;', '}', `const long = "${'x'.repeat(5000)}";`, 'function b() {}'].join(
      '\r\n',
    );
    const facts = await extractFacts('w.js', src);
    const docs = chunkFile('w.js', src, 'C:\\p\\w.js', 1, facts);
    expectExactCover(src, docs);
    expect(docs.some((d) => d.text.includes('[line cut]'))).toBe(true);
  });

  it('returns no chunks for a blank file', () => expect(chunkFile('e.ts', '\n\n  \n', 'C:\\p\\e.ts', 1)).toEqual([]));

  it('does not cut after a regex symbol (only its start is known)', async () => {
    const src = 'class Greeter\n  body 1\n  body 2\nfun greet() {}\n';
    const facts = await extractFacts('G.kt', src);
    expect(facts.method).toBe('regex');
    expect(symbolStarts(src.split('\n'), facts.symbols, false)).toEqual([0, 3]);
    expectExactCover(src, chunkFile('G.kt', src, 'C:\\p\\G.kt', 1, facts));
  });

  it('keeps every span of a repeated name and gives LF, CRLF and BOM files the same ranges', async () => {
    const body = (n: number): string[] => Array.from({ length: n }, (_, i) => `  int v${i} = ${i};`);
    const parts = ['#ifdef A', 'int dup() {', ...body(9), '}', '#else', 'int dup() {', ...body(9), '}', '#endif'];
    const lf = parts.join('\n');
    const facts = await extractFacts('d.c', lf);
    const dups = facts.symbols.filter((s) => s.name === 'dup');
    expect(dups.length).toBe(2);
    const docs = chunkFile('d.c', lf, 'C:\\p\\d.c', 1, facts);
    expectExactCover(lf, docs);
    for (const s of dups) {
      expect(
        docs.some((d) => {
          const [a, b] = d.locator.slice(1).split('-').map(Number);
          return a <= s.startLine && b >= s.endLine;
        }),
      ).toBe(true);
    }
    const crlf = '\uFEFF' + parts.join('\r\n');
    const docs2 = chunkFile('d.c', crlf, 'C:\\p\\d.c', 1, await extractFacts('d.c', crlf));
    expect(docs2.map((d) => d.locator)).toEqual(docs.map((d) => d.locator));
    expectExactCover(crlf, docs2);
  });

  it('keeps a 200-function file out of one-line chunks', async () => {
    const src = Array.from({ length: 200 }, (_, i) => `function f${i}() { return ${i}; }`).join('\n');
    const docs = chunkFile('many.js', src, 'C:\\p\\many.js', 1, await extractFacts('many.js', src));
    expectExactCover(src, docs);
    expect(docs.length).toBeLessThanOrEqual(30);
    expect(docs.slice(0, -1).every((d) => d.text.split('\n').length - 1 >= 8)).toBe(true);
  });
});

describe('symbolStarts with a malformed row', () => {
  it('does not throw when a symbol starts past the end of the file', () => {
    const lines = ['a', 'b'];
    const bad = [{ name: 'x', kind: 'function' as const, startLine: 99, endLine: 120, depth: 0 }];
    expect(() => symbolStarts(lines, bad, true)).not.toThrow();
  });
});
