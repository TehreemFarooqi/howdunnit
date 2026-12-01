import { tempDir } from '../../../helpers/temp';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isBuildOutputDir } from '../../../../src/main/brain/index/file-policy';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';

describe('file and folder names that are properties of every object', () => {
  it('a folder with such a name is not build output', () => {
    expect(isBuildOutputDir('constructor', ['package.json'])).toBe(false);
    expect(isBuildOutputDir('hasOwnProperty', [])).toBe(false);
  });

  it('a repository holding such a file still indexes its other files', async () => {
    const base = tempDir('odd-names-');
    const project = join(base, 'proj');
    mkdirSync(join(project, 'constructor'), { recursive: true });
    writeFileSync(join(project, 'x.constructor'), 'plain text\n');
    writeFileSync(join(project, 'constructor', 'a.valueof'), 'more text\n');
    writeFileSync(join(project, 'ok.ts'), 'export function okFunction() { return 1; }\n');
    const db = join(base, 'index.db');
    await syncProject({ git: fakeGit(), projectDir: project, dbPath: db, claudeDir: join(base, 'claude') });
    const store = new Store(db);
    try {
      expect(store.files.all('repo').map((r) => r.path)).toContain(join(project, 'ok.ts'));
    } finally {
      store.close();
    }
  });
});
