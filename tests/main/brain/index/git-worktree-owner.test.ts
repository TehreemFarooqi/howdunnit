import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gitWorktrees } from '../../../../src/main/brain/index/git';
import { pathKey } from '../../../../src/main/brain/index/paths';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';
import { tempDir } from '../../../helpers/temp';

// git goes on listing a worktree whose folder was removed by hand, whatever stands there now.

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-C', cwd, ...args],
    { stdio: 'pipe' },
  ).toString();

function repository(dir: string, ...init: string[]): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a.ts'), 'export const a = 1;\n');
  git(dir, 'init', '-q', ...init);
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'one');
  return dir;
}

/** A temp folder under the name git lists it by: the system's own may be a link (macOS) or an 8.3 short name (Windows). */
const realTemp = (): string => realpathSync.native(tempDir('wt-owner-'));

function withWorktree(): { base: string; main: string; other: string } {
  const base = realTemp();
  const main = repository(join(base, 'app'));
  const other = join(base, 'app-feature');
  git(main, 'worktree', 'add', '-q', other);
  return { base, main, other };
}

const listed = async (root: string): Promise<string[]> => (await gitWorktrees(root)).map(pathKey);

describe('the worktrees of a repository', { timeout: REAL_GIT_LIMIT }, () => {
  it.each<[string, (folder: string) => void]>([
    ['nothing', () => undefined],
    ['a plain folder', (folder) => mkdirSync(folder)],
    ['another repository', (folder) => repository(folder)],
  ])('are not those removed by hand where %s stands now', async (_name, stand) => {
    const { main, other } = withWorktree();
    rmSync(other, { recursive: true, force: true });
    stand(other);
    expect(await listed(main)).toEqual([]);
  });

  it('are not a folder that is now a worktree of another repository', async () => {
    const { base, main, other } = withWorktree();
    rmSync(other, { recursive: true, force: true });
    git(repository(join(base, 'else')), 'worktree', 'add', '-q', other);
    expect(await listed(main)).toEqual([]);
  });

  it('are the main one and the others, seen from an added one', async () => {
    const { base, main, other } = withWorktree();
    const third = join(base, 'app-third');
    git(main, 'worktree', 'add', '-q', third);
    expect((await listed(other)).sort()).toEqual([pathKey(main), pathKey(third)].sort());
  });

  describe('for a project below the top of its repository', () => {
    function below(): { base: string; project: string; folder: string } {
      const base = realTemp();
      const main = join(base, 'app');
      mkdirSync(join(main, 'pkg'), { recursive: true });
      writeFileSync(join(main, 'pkg', 'b.ts'), 'export const b = 1;\n');
      repository(main);
      const other = join(base, 'app-feature');
      git(main, 'worktree', 'add', '-q', other);
      return { base, project: join(main, 'pkg'), folder: join(other, 'pkg') };
    }

    it('are the same folder of each other one, there or not', async () => {
      const { project, folder } = below();
      expect(await listed(project)).toEqual([pathKey(folder)]);
      rmSync(folder, { recursive: true });
      expect(await listed(project)).toEqual([pathKey(folder)]);
    });

    it.each<[string, (base: string) => string]>([
      ['another folder', (base) => repository(join(base, 'else'))],
      ['another folder of the same worktree', (base) => join(base, 'app-feature')],
    ])('are not that folder where it is a link to %s', async (_name, target) => {
      const { base, project, folder } = below();
      const to = target(base);
      rmSync(folder, { recursive: true });
      symlinkSync(to, folder, 'junction');
      expect(await listed(project)).toEqual([]);
    });
  });

  it('include the git folder git lists for a main one that has none inside it, or is bare', async () => {
    const base = realTemp();
    const main = repository(join(base, 'app'), '--separate-git-dir', join(base, 'app.git'));
    const other = join(base, 'app-feature');
    git(main, 'worktree', 'add', '-q', other);
    // git names the git folder, not the folder of its files.
    expect(await listed(other)).toEqual([pathKey(join(base, 'app.git'))]);
    // The folder of its files is not read: its git folder lies outside it and does not point back.
    expect(await listed(main)).toEqual([]);

    const bare = join(base, 'bare.git');
    git(base, 'clone', '-q', '--bare', repository(join(base, 'source')), bare);
    const tree = join(base, 'tree');
    git(bare, 'worktree', 'add', '-q', tree);
    expect(await listed(tree)).toEqual([pathKey(bare)]);
  });
});
