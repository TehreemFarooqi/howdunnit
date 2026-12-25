import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listRepoFiles } from '../../../../src/main/brain/index/repo';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';
import { tempDir } from '../../../helpers/temp';

// On Windows, asking where a link leads on another computer makes this one sign in there. Such a link is told from its own
// text, so that nothing follows it. No share of the name below exists.

const AWAY = '\\\\localhost\\no-such-share';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.symlinks=true', ...args],
    { stdio: 'pipe' },
  ).toString();

function project(): string {
  const root = tempDir('away-link-');
  writeFileSync(join(root, 'a.ts'), 'export const a = 1;\n');
  git(root, 'init', '-q');
  return root;
}

/** Windows makes links only for some accounts (Developer Mode or an administrator). */
function canLink(): boolean {
  try {
    const dir = tempDir('can-link-');
    symlinkSync('a', join(dir, 'b'), 'file');
    return true;
  } catch {
    return false;
  }
}

describe.runIf(process.platform === 'win32' && canLink())(
  'a link to another computer',
  { timeout: REAL_GIT_LIMIT },
  () => {
    it.each<[string, string]>([
      ['a share', `${AWAY}\\x.ts`],
      ['a long share path', '\\\\?\\UNC\\localhost\\no-such-share\\x.ts'],
    ])('is left out as a link out of the project: %s', async (_name, target) => {
      const root = project();
      symlinkSync(target, join(root, 'b.ts'), 'file');
      const { files, skipped } = await listRepoFiles(root);
      expect(files.map((f) => f.rel)).toEqual(['a.ts']);
      expect(skipped).toEqual({ 'link-outside-project': 1 });
    });

    it('is left out when another link leads to it', async () => {
      const root = project();
      symlinkSync(`${AWAY}\\x.ts`, join(root, 'hop.ts'), 'file');
      symlinkSync('hop.ts', join(root, 'b.ts'), 'file');
      const { skipped } = await listRepoFiles(root);
      expect(skipped).toEqual({ 'link-outside-project': 2 });
    });

    it('is left out when a folder of the path is that link', async () => {
      const root = project();
      mkdirSync(join(root, 'sub'));
      writeFileSync(join(root, 'sub', 'c.ts'), 'export const c = 1;\n');
      git(root, 'add', '.');
      rmSync(join(root, 'sub'), { recursive: true });
      symlinkSync(AWAY, join(root, 'sub'), 'dir');
      const { files, skipped } = await listRepoFiles(root);
      expect(files.map((f) => f.rel)).toEqual(['a.ts']);
      expect(skipped['link-outside-project']).toBeGreaterThan(0);
      expect(skipped.unreadable).toBeUndefined();
    });

    it('keeps a link inside the project', async () => {
      const root = project();
      symlinkSync('a.ts', join(root, 'b.ts'), 'file');
      expect((await listRepoFiles(root)).files.map((f) => f.rel).sort()).toEqual(['a.ts', 'b.ts']);
    });
  },
);
