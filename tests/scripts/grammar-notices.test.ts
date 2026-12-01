import { describe, expect, it } from 'vitest';
import { GRAMMAR_IDS } from '../../scripts/copy-grammars.mjs';
import { GRAMMAR_NOTICES, generateNotices, LINGUIST_SOURCE } from '../../scripts/notices.mjs';
import { tempDir } from '../helpers/temp';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

/** The ids of `grammars` that have no usable attribution: an upstream address, a licence and a copyright line. */
function unattributed(
  ids: string[],
  grammars: Record<string, { source?: string; license?: string; copyright?: string }>,
): string[] {
  return ids.filter((id) => {
    const g = grammars[id];
    return (
      !g || !g.source?.startsWith('https://') || g.license !== 'MIT' || !/^Copyright \(c\) \S/.test(g.copyright ?? '')
    );
  });
}

describe('grammar attribution', () => {
  it('every grammar the app ships has an attribution, and no entry is left for a grammar it does not ship', () => {
    expect(unattributed(GRAMMAR_IDS, GRAMMAR_NOTICES.grammars)).toEqual([]);
    expect(Object.keys(GRAMMAR_NOTICES.grammars).sort()).toEqual([...GRAMMAR_IDS].sort());
  });

  it('the check finds a grammar with no attribution', () => {
    expect(unattributed(['x'], {})).toEqual(['x']);
    expect(unattributed(['x'], { x: { source: 'https://e.org', license: 'MIT', copyright: '' } })).toEqual(['x']);
    expect(
      unattributed(['x'], { x: { source: 'https://e.org', license: 'MIT', copyright: 'Copyright (c) 2020 A' } }),
    ).toEqual([]);
  });
});

describe('generated notices for the grammars', () => {
  it('print the grammar package and each grammar with its copyright holder and the MIT text', () => {
    const root = tempDir('grammar-notices-');
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', version: '1.0.0' }));
    const text = generateNotices({
      root,
      packages: new Map(),
      linguistSource: LINGUIST_SOURCE,
      grammars: GRAMMAR_NOTICES,
    });
    expect(text).toContain(`${GRAMMAR_NOTICES.package.name}@${GRAMMAR_NOTICES.package.version}`);
    expect(text).toContain(GRAMMAR_NOTICES.package.copyright);
    for (const [id, g] of Object.entries(GRAMMAR_NOTICES.grammars)) {
      expect(text, id).toContain(`tree-sitter-${id}.wasm`);
      expect(text, id).toContain(g.source);
      expect(text, id).toContain(g.copyright);
    }
    expect(text).toContain('Permission is hereby granted, free of charge');
  });

  it('refuse a grammar under a licence the generator has no text for', () => {
    const root = tempDir('grammar-notices-');
    const grammars = {
      package: GRAMMAR_NOTICES.package,
      grammars: {
        x: { source: 'https://e.org/x', builtFrom: '1', license: 'GPL-3.0', copyright: 'Copyright (c) 2020 Someone' },
      },
    };
    expect(() => generateNotices({ root, packages: new Map(), linguistSource: LINGUIST_SOURCE, grammars })).toThrow(
      /GPL-3\.0/,
    );
  });
});
