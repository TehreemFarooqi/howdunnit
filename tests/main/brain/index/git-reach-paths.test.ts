import type { realpath as Realpath } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, parse, sep } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { reachesOut } from '../../../../src/main/brain/index/git-reach';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';
import { tempDir } from '../../../helpers/temp';

// On macOS and Linux the system follows a link before a `..` behind it; Windows drops both from the text first. Here the
// system's answer is the first, on every computer, so that what is asked of it can be told from a path already tidied.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<{ realpath: typeof Realpath }>();
  const realpath = async (path: string): Promise<string> => {
    const top = parse(path).root;
    let at = top;
    for (const part of path.slice(top.length).split(process.platform === 'win32' ? /[\\/]/ : sep)) {
      if (part === '..') at = join(at, '..');
      else if (part && part !== '.') at = await real.realpath(join(at, part));
    }
    return at;
  };
  return { ...real, realpath };
});

const git = (cwd: string, ...args: string[]): void =>
  void execFileSync(
    'git',
    ['-c', 'user.name=A', '-c', 'user.email=a@example.test', '-c', 'maintenance.auto=false', ...args],
    { cwd, stdio: 'pipe' },
  );

const realTemp = (): string => realpathSync.native(tempDir('git-paths-'));

function repository(): string {
  const dir = realTemp();
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'one');
  return dir;
}

/** A link in `dir` to a folder just below the top of another repository: `<link>/..` is that top. */
function linkBelowAnother(dir: string): void {
  const below = join(repository(), 'below');
  mkdirSync(below);
  symlinkSync(below, join(dir, 'link'), 'junction');
}

describe('a path with .. behind a link', { timeout: REAL_GIT_LIMIT }, () => {
  it.each<[string, () => string]>([
    [
      'in a .git file',
      () => {
        const dir = realTemp();
        linkBelowAnother(dir);
        writeFileSync(join(dir, '.git'), 'gitdir: link/../.git\n');
        return dir;
      },
    ],
    [
      'in commondir',
      () => {
        const dir = repository();
        linkBelowAnother(join(dir, '.git'));
        writeFileSync(join(dir, '.git', 'commondir'), 'link/../.git\n');
        return dir;
      },
    ],
  ])('is taken as the system follows it: %s', async (_what, make) => {
    expect(await reachesOut(make())).toBe('not-own');
  });
});
