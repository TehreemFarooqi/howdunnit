import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GRAMMAR_IDS } from '../../scripts/copy-grammars.mjs';
import { GRAMMARS, grammarFile, runtimeFile } from '../../src/main/brain/index/parse/runtime';
import { builtFile } from '../helpers/built';

const dir = builtFile('main/grammars');

describe('grammar assets', () => {
  it('the built app holds exactly those files', () => {
    const expected = [...GRAMMAR_IDS.map((g) => `tree-sitter-${g}.wasm`), 'web-tree-sitter.wasm'].sort();
    expect(readdirSync(dir).sort()).toEqual(expected);
  });
});

describe('grammarFile', () => {
  it('the built folder out/main/grammars serves every grammar and the runtime in built mode', () => {
    for (const g of GRAMMARS) expect(grammarFile(g, dir, true)).toBe(join(dir, `tree-sitter-${g}.wasm`));
    expect(runtimeFile('web-tree-sitter.wasm', dir, true)).toBe(join(dir, 'web-tree-sitter.wasm'));
  });
});
