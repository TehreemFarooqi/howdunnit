import { describe, expect, it } from 'vitest';
import { MAX_JOINED_CHARS } from '../../../../src/main/brain/index/pieces/cut';
import { pieceKind } from '../../../../src/main/brain/index/pieces/product';
import { scopesOf } from '../../../../src/main/brain/index/pieces/scope';
import { indexRepoFile } from '../../../../src/main/brain/index/repo-index';
import { Store } from '../../../../src/main/brain/index/store';
import type { StoredPiece } from '../../../../src/main/brain/model/piece';

async function piecesOf(rel: string, text: string): Promise<StoredPiece[]> {
  const s = new Store(':memory:');
  try {
    await indexRepoFile(s, { abs: `/p/${rel}`, rel, size: Buffer.byteLength(text), mtimeMs: 1 }, text);
    return s.pieces.ofFile(rel);
  } finally {
    s.close();
  }
}

/** Every line that holds something is in exactly one piece, the pieces run in order, and each holds its own lines. */
function expectWholeCover(pieces: StoredPiece[], text: string): void {
  const lines = text.replace(/\n$/, '').split('\n');
  const held = new Array<number>(lines.length).fill(0);
  let last = 0;
  for (const p of pieces) {
    expect(p.l0).toBeGreaterThan(last);
    last = p.l1;
    expect(p.text).toBe(lines.slice(p.l0 - 1, p.l1).join('\n'));
    for (let i = p.l0; i <= p.l1; i++) held[i - 1]++;
  }
  lines.forEach((l, i) => expect(held[i], `line ${i + 1}: ${l}`).toBe(l.trim() === '' ? Math.min(held[i], 1) : 1));
}

const solid = (s: string): number => s.replace(/\s+/g, '').length;

const NUMBERS = Array.from({ length: 14 }, (_, i) => i);
const statements = (indent: string, line: (k: number) => string): string =>
  [0, 1, 2, 3].map((k) => indent + line(k)).join('\n');

interface Language {
  rel: string;
  /** A function of about 200 characters. */
  fn: (i: number) => string;
  head?: string;
  tail?: string;
}

const LANGUAGES: Language[] = [
  {
    rel: 'a.ts',
    fn: (i) =>
      `export function send${i}(total: number): number {\n${statements('  ', (k) => `total = total + computeShare(total, ${k});`)}\n  return total;\n}\n`,
  },
  {
    rel: 'a.js',
    fn: (i) =>
      `function send${i}(total) {\n${statements('  ', (k) => `total = total + computeShare(total, ${k});`)}\n  return total;\n}\n`,
  },
  {
    rel: 'a.py',
    fn: (i) =>
      `def send${i}(total):\n${statements('    ', (k) => `total = total + compute_share(total, ${k})`)}\n    return total\n`,
  },
  {
    rel: 'a.go',
    head: 'package mail\n',
    fn: (i) =>
      `func Send${i}(total int) int {\n${statements('\t', (k) => `total = total + computeShare(total, ${k})`)}\n\treturn total\n}\n`,
  },
  {
    rel: 'a.rs',
    fn: (i) =>
      `fn send${i}(mut total: u64) -> u64 {\n${statements('    ', (k) => `total = total + compute_share(total, ${k});`)}\n    total\n}\n`,
  },
  {
    rel: 'A.java',
    head: 'class Mail {',
    tail: '}',
    fn: (i) =>
      `  int send${i}(int total) {\n${statements('    ', (k) => `total = total + computeShare(total, ${k});`)}\n    return total;\n  }\n`,
  },
  {
    rel: 'A.cs',
    head: 'class Mail {',
    tail: '}',
    fn: (i) =>
      `  int Send${i}(int total) {\n${statements('    ', (k) => `total = total + ComputeShare(total, ${k});`)}\n    return total;\n  }\n`,
  },
  {
    rel: 'a.cpp',
    fn: (i) =>
      `int send${i}(int total) {\n${statements('  ', (k) => `total = total + computeShare(total, ${k});`)}\n  return total;\n}\n`,
  },
  {
    rel: 'a.rb',
    fn: (i) =>
      `def send${i}(total)\n${statements('  ', (k) => `total = total + compute_share(total, ${k})`)}\n  total\nend\n`,
  },
  {
    rel: 'a.php',
    head: '<?php',
    fn: (i) =>
      `function send${i}($total) {\n${statements('  ', (k) => `$total = $total + compute_share($total, ${k});`)}\n  return $total;\n}\n`,
  },
  {
    rel: 'a.swift',
    fn: (i) =>
      `func send${i}(total: Int) -> Int {\n${statements('  ', (k) => `let part${k} = computeShare(total, ${k})`)}\n  return total\n}\n`,
  },
];

const source = (l: Language): string =>
  [l.head, ...NUMBERS.map((i) => l.fn(i)), l.tail].filter((x) => x !== undefined).join('\n') + '\n';

describe('cutting code into pieces', () => {
  it.each(LANGUAGES)('keeps each small function of $rel whole, and every line in one piece', async (l) => {
    const text = source(l);
    const pieces = await piecesOf(l.rel, text);
    expectWholeCover(pieces, text);
    expect(pieces.length).toBeGreaterThan(3);
    for (const p of pieces) expect(solid(p.text)).toBeLessThanOrEqual(MAX_JOINED_CHARS);
    for (const i of NUMBERS) {
      const body = l.fn(i).trimEnd();
      expect(
        pieces.filter((p) => p.text.includes(body)),
        `function ${i}`,
      ).toHaveLength(1);
    }
  });

  it('splits a function that is too long on its own, losing no line', async () => {
    const text = `export function long(total: number) {\n${Array.from({ length: 200 }, (_, i) => `  total = total + computeShare(total, ${i});`).join('\n')}\n  return total;\n}\n`;
    const pieces = await piecesOf('long.ts', text);
    expectWholeCover(pieces, text);
    for (const p of pieces) expect(solid(p.text)).toBeLessThanOrEqual(MAX_JOINED_CHARS);
    expect(pieces.every((p) => p.kind === 'code' && p.names.includes('long'))).toBe(true);
    expect(pieces.at(-1)?.scope).toContain('function long(total: number)');
  });

  it.each([
    [
      'a parsed language',
      'mail.ts',
      'export class Mail {',
      (i: number) => `  send${i}(to: string) {\n    return deliver(to, 'a long subject line number ${i}', ${i});\n  }`,
      '}',
    ],
    [
      'a language without a grammar',
      'mail.swift',
      'class Mail {',
      (i: number) => `  func send${i}(to: String) {\n    deliver(to, "a long subject line number ${i}", ${i})\n  }`,
      '}',
    ],
  ])('says what a piece stands in, in %s', async (_name, rel, head, member, tail) => {
    const text = [head, ...Array.from({ length: 30 }, (_, i) => member(i)), tail, ''].join('\n');
    const pieces = await piecesOf(rel, text);
    expectWholeCover(pieces, text);
    expect(pieces.length).toBeGreaterThan(2);
    for (const p of pieces.slice(1)) expect(p.scope).toContain('class Mail');
  });

  it('cuts settings by their keys and names the keys above a piece', async () => {
    const env = Array.from(
      { length: 30 },
      (_, i) => `            - name: VARIABLE_${i}\n              value: "value number ${i} of this list"`,
    );
    const text = ['spec:', '  template:', '    containers:', '      - name: mail', '        env:', ...env, ''].join(
      '\n',
    );
    const pieces = await piecesOf('deploy.yaml', text);
    expectWholeCover(pieces, text);
    expect(pieces.length).toBeGreaterThan(2);
    expect(pieces.every((p) => p.kind === 'config')).toBe(true);
    expect(pieces.at(-1)?.scope).toMatch(/^spec > template > containers > .*env$/);
  });

  it('keeps every line of a file that has no grammar and no brackets', async () => {
    const text =
      Array.from({ length: 80 }, (_, i) => `step_${i}:\n\techo "building part ${i} of the project"`).join('\n') + '\n';
    const pieces = await piecesOf('Makefile', text);
    expectWholeCover(pieces, text);
    expect(pieces.length).toBeGreaterThan(2);
  });
});

describe('which files give pieces', () => {
  const body = 'name: value\n';
  it.each([
    ['src/mail.ts', 'code', 'export const a = 1;\n'],
    ['deploy/app.yaml', 'config', body],
    ['requirements.txt', 'config', 'flask\n'],
    ['src/mail.test.ts', 'test', 'it();\n'],
    ['pkg/mail_test.go', 'test', 'package mail\n'],
    ['tests/fixtures/a.json', 'test', '{}\n'],
  ])('%s gives %s pieces', (rel, kind, text) => {
    expect(pieceKind(rel, rel.endsWith('.ts') || rel.endsWith('.go') ? 'code' : 'other', text)).toBe(kind);
  });

  it.each([
    ['.chloggen/fix.yaml', body],
    ['.changeset/brave-dog.yaml', body],
    ['changelog.d/12.yaml', body],
    ['changelogs/a.yaml', body],
    ['go.sum', 'x v1 h1:abc\n'],
    ['gradle.lockfile', 'a:b:1\n'],
    ['LICENSE', 'MIT\n'],
    ['data/rows.csv', 'a,b\n'],
    ['assets/icon.svg', '<svg/>\n'],
    ['config/crd.yaml', 'apiVersion: apiextensions.k8s.io/v1\nkind: CustomResourceDefinition\n'],
    ['api/openapi.yaml', 'openapi: 3.0.0\ninfo:\n  title: x\n'],
    ['api/swagger.json', '{\n  "swagger": "2.0"\n}\n'],
    ['tests/big.json', `"${'x'.repeat(500_000)}"\n`],
    ['tests/golden.txt', 'expected\n'],
  ])('%s gives none', (rel, text) => {
    expect(pieceKind(rel, 'other', text)).toBeNull();
  });

  it('keeps source files whose name only starts like a change log', () => {
    expect(pieceKind('src/history.ts', 'code', 'export {};\n')).toBe('code');
    expect(pieceKind('src/changes.go', 'code', 'package x\n')).toBe('code');
  });

  it('stores no piece for a file that gives none', async () => {
    expect(await piecesOf('.chloggen/fix.yaml', 'note: fixed\n')).toEqual([]);
  });
});

describe('cutting a block that opens with a closure', () => {
  const body = Array.from({ length: 80 }, (_, i) => `  total = total + computeShare(total, ${i})`);
  it.each([
    ['a Swift closure', 'a.swift', 'items.map { item in'],
    ['a Swift closure with typed arguments', 'b.swift', 'items.reduce(0) { (sum: Int, item) in'],
    ['a Kotlin closure', 'a.kt', 'items.map { item ->'],
    ['a Kotlin closure with two names', 'b.kt', 'items.fold(0) { sum, item ->'],
    ['a plain block', 'c.kt', 'run {'],
  ])('splits inside %s that is too long', async (_name, rel, open) => {
    const text = ['func sums() {', `  ${open}`, ...body, '  }', '}', ''].join('\n');
    const pieces = await piecesOf(rel, text);
    expectWholeCover(pieces, text);
    // Split along the statements of the closure: a plain cut would fall every so many lines from the top of it.
    expect(pieces.length).toBeGreaterThan(3);
    for (const p of pieces) expect(solid(p.text)).toBeLessThanOrEqual(MAX_JOINED_CHARS);
  });
});

describe('the keys above a settings piece', () => {
  it('names quoted keys and keys of list items', () => {
    const lines = ['"outer":', "  - 'first key': 1", '    more  words :', '      value: 2'];
    expect(scopesOf(lines, [], 'config')(4, 4)).toBe('outer > first key > more  words');
  });
});
