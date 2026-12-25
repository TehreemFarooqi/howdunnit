import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { storedCoverageSummary } from '../../../../src/main/brain/index/coverage';
import type { GitRunner } from '../../../../src/main/brain/index/git';
import { listRepoFiles } from '../../../../src/main/brain/index/repo';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit, filesUnder } from '../../../helpers/fake-git';
import { tempDir } from '../../../helpers/temp';

/** A folder that is a git repository, as far as anything but git can tell. */
function repo(): string {
  const root = tempDir('git-problem-');
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, 'a.ts'), 'export const a = 1;\n');
  return root;
}

const failing =
  (error: object): GitRunner =>
  async () =>
    Promise.reject(Object.assign(new Error('git failed'), error));

const FAILURES: Array<[string, object]> = [
  ['no-git', { code: 'ENOENT' }],
  [
    'not-trusted',
    { code: 128, stderr: "fatal: detected dubious ownership in repository at '/srv/secret-client'\nTo add...\n" },
  ],
  ['remote', { code: 128, reachesAway: true }],
  ['other', { code: 128, stderr: 'fatal: bad config line 3 in file /srv/secret-client/.git/config\n' }],
];

describe('a folder git cannot read', () => {
  it.each(FAILURES)('is told apart as %s', async (reason, error) => {
    expect((await listRepoFiles(repo(), [], failing(error))).problemReason).toBe(reason);
  });

  it('keeps nothing of what git wrote, in the listing or in the index', async () => {
    const root = repo();
    const git = failing(FAILURES[3][1]);
    expect((await listRepoFiles(root, [], git)).problem).not.toMatch(/secret-client|bad config/);
    const dbPath = join(tempDir('git-problem-db-'), 'index.db');
    await syncProject({ projectDir: root, dbPath, claudeDir: root + '-c', cursorDir: root + '-u', git });
    const store = new Store(dbPath);
    expect(store.meta.get('coverage')).not.toMatch(/secret-client|bad config/);
    store.close();
  });

  it('is asked for messages in one language', async () => {
    let env: Record<string, string> | undefined;
    await listRepoFiles(repo(), [], async (_f, _a, o) => ((env = o.env), { stdout: '' }));
    expect(env).toMatchObject({ LC_ALL: 'C' });
  });

  it('gives each reason its own sentence, with nothing of what git wrote', async () => {
    const said = new Set<string>();
    for (const [, error] of FAILURES) {
      const root = repo();
      const dbPath = join(tempDir('git-problem-db-'), 'index.db');
      await syncProject({
        projectDir: root,
        dbPath,
        claudeDir: root + '-c',
        cursorDir: root + '-u',
        git: failing(error),
      });
      const summary = storedCoverageSummary(dbPath)!;
      expect(summary.problems).toContain(summary.codeProblem);
      expect(summary.codeProblem).not.toMatch(/secret-client|fatal|ENOENT/);
      said.add(summary.codeProblem!);
      const store = new Store(dbPath);
      expect(store.fileTable.hasCurrentFileIndex()).toBe(false);
      store.close();
    }
    expect(said.size).toBe(FAILURES.length);
  });

  it('keeps what an earlier read found usable, also when that read was due to be made anew', async () => {
    const root = repo();
    const dbPath = join(tempDir('git-problem-db-'), 'index.db');
    const read = (git: GitRunner) =>
      syncProject({ projectDir: root, dbPath, claudeDir: root + '-c', cursorDir: root + '-u', git });
    await read(fakeGit({ files: () => filesUnder(root) }));
    const before = storedCoverageSummary(dbPath)!;
    expect(before.codeFiles).toBe(1);
    const stale = new Store(dbPath);
    stale.meta.set('index-version', '0');
    stale.close();

    await read(failing(FAILURES[1][1]));
    const after = storedCoverageSummary(dbPath)!;
    expect(after.codeProblem).toBeDefined();
    expect(after.codeFiles).toBe(1);
    const store = new Store(dbPath);
    expect(store.fileTable.hasCurrentFileIndex()).toBe(true);
    store.close();
  });
});
