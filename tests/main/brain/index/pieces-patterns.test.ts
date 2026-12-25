import { describe, expect, it } from 'vitest';
import { cutCode } from '../../../../src/main/brain/index/pieces/cut';
import { pieceKind } from '../../../../src/main/brain/index/pieces/product';
import { scopesOf } from '../../../../src/main/brain/index/pieces/scope';
import { REGEX_BACKTRACK_CEILING_MS } from '../../../helpers/regex-ceiling';

const N = 100_000;
const fill = (unit: string): string => unit.repeat(Math.ceil(N / unit.length));

/** Long lines shaped to make a pattern try every place again from every other. */
const CRAFTED: Array<[string, string]> = [
  ['open brackets', fill('(')],
  ['bracket and name pairs', `${fill('(a')}!`],
  ['bracket and space pairs', `x${fill('{ ')}!`],
  ['spaces', `a${fill(' ')}b`],
  ['leading spaces', `${fill(' ')}b`],
  ['punctuation', `${fill('#!')}x`],
  ['quotes', `"${fill('\\"')}`],
  ['single quotes', `'${fill("\\'")}`],
  ['slashes before a lone return', `${fill('/')}\rx`],
  ['names', fill('in ')],
  ['dots', `test_${fill('a.')}`],
  ['folders', fill('aTest')],
];

const within = (name: string, run: () => void): void => {
  const started = performance.now();
  run();
  expect(performance.now() - started, name).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
};

describe('crafted long lines do not stall the patterns that cut and sort files', () => {
  it.each(CRAFTED)(
    'cutting: %s',
    (name, line) => {
      for (const rel of ['a.swift', 'a.yaml'])
        within(name, () => void cutCode(rel, [line, '  body {', '  x', line, '  }', '}']));
    },
    20_000,
  );

  it.each(CRAFTED)('what a piece stands in: %s', (name, line) => {
    const lines = [`class ${line}`, `  ${line}`, `    key${line}:`, '      value'];
    within(name, () => void scopesOf(lines, [], 'code')(4, 4));
    within(name, () => void scopesOf(lines, [], 'config')(4, 4));
    within(
      name,
      () => void scopesOf(lines, [{ name: 'x', kind: 'class', startLine: 1, endLine: 4, depth: 0 }], 'code')(4, 4),
    );
  });

  it.each(CRAFTED)('which kind a file is: %s', (name, line) => {
    within(name, () => void pieceKind('src/a.ts', 'code', `${line}\n${line}\n`));
    within(name, () => void pieceKind(`${line}.py`, 'code', 'x = 1\n'));
  });

  it('cuts a line that holds a very many statements', () => {
    within('one line of statements', () => void cutCode('a.swift', [fill('a();'), 'b']));
  });
});

describe('what the pieces of a large flat file stand in', () => {
  const block = (head: string, line: string): string[] => {
    const lines = [head];
    for (let size = 0; size < 1_000_000; size += line.length + 1) lines.push(line);
    return lines;
  };

  it.each([
    ['settings', 'a.yaml', 'config', block('root:', '  key: value'), 'root'],
    ['code without a grammar', 'a.swift', 'code', block('struct Flat {', '    let value = 1'), 'struct Flat'],
  ] as const)(
    'is worked out in one pass over the file: %s',
    (name, rel, kind, lines, outer) => {
      const spans = cutCode(rel, lines);
      let last = '';
      within(name, () => {
        const scope = scopesOf(lines, [], kind);
        for (const [a, z] of spans) last = scope(a, z);
      });
      expect(last).toBe(outer);
    },
    60_000,
  );
});
