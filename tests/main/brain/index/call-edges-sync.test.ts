import { tempDir } from '../../../helpers/temp';
import { statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { storeRepoFile } from '../../../../src/main/brain/index/sync';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { PARSER_VERSION } from '../../../../src/main/brain/index/sources/constants';
import { createFixtureProject } from '../../../helpers/fixture-project';

// Call edges name symbol ids and what other files define. A pass that stops after it stored one file leaves the edges old, and the next pass
// must resolve them again even though no file looks changed to it.

const edgeTotal = (store: Store): number => store.calls.callEdgeCounts().reduce((n, c) => n + c.n, 0);

describe('the call edges after an interrupted pass', () => {
  const base = tempDir('call-edges-sync-');

  it('are resolved again by the next pass, which finds no changed file', async () => {
    const fx = createFixtureProject(base);
    const dbPath = join(base, 'index.db');
    await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath, claudeDir: fx.claudeDir });
    let store = new Store(dbPath);
    expect(store.meta.get('call-edges')).toBe(String(PARSER_VERSION));
    const before = edgeTotal(store);

    // The next pass stores the changed file, and stops before it resolves the calls.
    const abs = join(fx.project, 'src', 'billing.ts');
    writeFileSync(
      abs,
      [
        'export function invoiceTotal(lines: { cents: number }[]): number {',
        '  return lines.reduce((sum, l) => sum + l.cents, 0);',
        '}',
        '',
        'export function dueTotal(lines: { cents: number }[]): number {',
        '  return invoiceTotal(lines);',
        '}',
        '',
      ].join('\n'),
    );
    const st = statSync(abs);
    expect(await storeRepoFile(store, { abs, rel: 'src/billing.ts', size: st.size, mtimeMs: st.mtimeMs })).toBe('text');
    expect(store.meta.get('call-edges')).toBeUndefined();
    expect(edgeTotal(store)).toBe(before);
    store.close();

    // Nothing differs from what the file table holds now, yet the edges are made again.
    await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath, claudeDir: fx.claudeDir });
    store = new Store(dbPath);
    expect(store.meta.get('call-edges')).toBe(String(PARSER_VERSION));
    expect(edgeTotal(store)).toBe(before + 1);
    store.close();
  });
});
