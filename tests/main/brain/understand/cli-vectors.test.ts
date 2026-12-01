import { tempDir } from '../../../helpers/temp';
import { execFileSync } from 'node:child_process';

import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EMBED_MODEL } from '../../../../src/main/brain/embed/embedder';
import { Store } from '../../../../src/main/brain/index/store';
import { sectionVectorsComplete } from '../../../../src/main/brain/understand/section-vectors';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { ROOT } from '../../../helpers/paths';

describe('npm run brain -- vectors', () => {
  it('embeds the sections of the notes in the named index file and says how many and how long', () => {
    const dir = tempDir('cli-vectors-');
    const db = join(dir, 'index.db');
    const store = new Store(db);
    const tree = new NoteTree(store);
    const base = { links: [], related: [], model: 'm', status: 'ok' };
    tree.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: '## What\nA shop.', ...base });
    tree.attachChild('system', {
      id: 'a',
      kind: 'feature',
      title: 'Invoices',
      text: '## What\nInvoices are posted to the ledger.\n## Why\nThe accountants asked for it.',
      ...base,
    });
    store.topics.replaceMap(
      [
        {
          id: 'a',
          kind: 'functionality',
          parent: null,
          title: 'Invoices',
          summary: '',
          importance: 3,
          aliases: [],
          depth: 1,
          status: 'written',
          updatedAt: 0,
        },
      ],
      [],
      [],
    );
    store.close();

    const run = (): string =>
      execFileSync(process.execPath, ['--import', 'tsx', 'src/main/brain/cli.ts', 'vectors', dir, '--db', db], {
        cwd: ROOT,
        encoding: 'utf8',
      });
    const first = run();
    expect(first).toMatch(/^embedded 2, left 0$/m);
    expect(first).toMatch(/^\d+\.\d s$/m);
    const check = new Store(db);
    try {
      expect(sectionVectorsComplete(check, EMBED_MODEL)).toBe(true);
    } finally {
      check.close();
    }
    expect(run()).toMatch(/^embedded 0, left 0$/m); // nothing left to do the second time
  }, 120_000);
});
