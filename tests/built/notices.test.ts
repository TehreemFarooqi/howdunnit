import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GRAMMAR_IDS } from '../../scripts/copy-grammars.mjs';
import { GRAMMAR_NOTICES } from '../../scripts/notices.mjs';
import { builtFile } from '../helpers/built';

describe('the notices shipped with the built app', () => {
  const text = readFileSync(builtFile('THIRD_PARTY_NOTICES.txt'), 'utf8');

  it('name every grammar file the app copies, with the copyright holder of its upstream grammar', () => {
    expect(GRAMMAR_IDS).toHaveLength(11);
    for (const id of GRAMMAR_IDS) {
      expect(text, id).toContain(`tree-sitter-${id}.wasm`);
      expect(text, id).toContain(GRAMMAR_NOTICES.grammars[id].copyright);
    }
  });

  it('name the package the grammar files come from, with its copyright holder', () => {
    expect(text).toContain(`${GRAMMAR_NOTICES.package.name}@${GRAMMAR_NOTICES.package.version}`);
    expect(text).toContain(GRAMMAR_NOTICES.package.copyright);
  });
});
