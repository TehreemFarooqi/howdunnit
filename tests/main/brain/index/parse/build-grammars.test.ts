import { tempDir } from '../../../../helpers/temp';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { copyGrammars, copyGrammarsPlugin, GRAMMAR_IDS } from '../../../../../scripts/copy-grammars.mjs';
import { GRAMMARS } from '../../../../../src/main/brain/index/parse/runtime';

const expected = [...GRAMMAR_IDS.map((g) => `tree-sitter-${g}.wasm`), 'web-tree-sitter.wasm'].sort();

describe('grammar assets', () => {
  it('lists exactly the grammars the runtime knows', () =>
    expect([...GRAMMAR_IDS].sort()).toEqual([...GRAMMARS].sort()));

  it('copies the 11 grammars and the runtime and nothing else', () => {
    expect(copyGrammars(join(tempDir('cg-'), 'grammars'))).toEqual(expected);
  });
});

describe('the copy-grammars build plugin', () => {
  it('copies after the bundle is written, replacing whatever the output folder held', () => {
    const dest = join(tempDir('cgp-'), 'grammars');
    const plugin = copyGrammarsPlugin(dest);
    expect(plugin.name).toBe('copy-grammars');
    plugin.writeBundle();
    expect(readdirSync(dest).sort()).toEqual(expected);
    rmSync(dest, { recursive: true }); // what Vite does to out/main before the next build
    plugin.writeBundle();
    expect(readdirSync(dest).sort()).toEqual(expected);
  });
});
