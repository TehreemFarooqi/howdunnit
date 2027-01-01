import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { rawSql } from '../../../helpers/raw-sql';
import { tempDir } from '../../../helpers/temp';

// How much was read of a project: counted as each file is read, and kept for a file that is not read again.

describe('the lines and characters of the files read', () => {
  it('count what was read, a large file included, and stay after a read that opens nothing again', async () => {
    const base = tempDir('hd-totals-');
    const project = join(base, 'project');
    mkdirSync(project);
    const small = 'export const a = 1;\nexport const b = 2;\n';
    const large = 'export const value = "abcdefghij";\n'.repeat(40_000); // over 1 MiB: read in windows
    writeFileSync(join(project, 'small.ts'), small);
    writeFileSync(join(project, 'large.ts'), large);
    writeFileSync(join(project, 'blank.ts'), '\n\n');
    const dbPath = join(base, 'index.db');
    const totals = async () => {
      await syncProject({ git: fakeGit(), projectDir: project, dbPath, claudeDir: join(base, 'claude') });
      const store = new Store(dbPath);
      try {
        return store.fileTable.readTotals();
      } finally {
        store.close();
      }
    };
    const expected = { lines: 40_002, characters: small.length + large.length };
    expect(await totals()).toEqual(expected);
    expect(await totals()).toEqual(expected);
    // One file whose characters the index does not have: no total of characters is given.
    const store = new Store(dbPath);
    rawSql(store, "UPDATE files SET info = '{}' WHERE path LIKE '%small.ts'").run();
    expect(store.fileTable.readTotals()).toEqual({ lines: 40_002 });
    store.close();
  });
});
