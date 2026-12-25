import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { linkTargetSkip, listRepoFiles } from '../../../../src/main/brain/index/repo';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';
import { tempDir } from '../../../helpers/temp';

describe('linkTargetSkip', () => {
  const listed = new Set(['src/a.ts', 'README.md', 'src/deep/b.ts']);

  it('lets a link read a file git lists, and one the walk does not ignore', () => {
    expect(linkTargetSkip('src/a.ts', listed)).toBeNull();
    expect(linkTargetSkip('src/a.ts', undefined)).toBeNull();
  });

  it('skips a target git does not list: inside .git, ignored, or untracked and ignored', () => {
    expect(linkTargetSkip('.git/config', listed)).toBe('link-target-unlisted');
    expect(linkTargetSkip('local/scratch.txt', listed)).toBe('link-target-unlisted');
    expect(linkTargetSkip('SRC/a.ts', listed)).toBe('link-target-unlisted'); // the listing is exact
  });

  it('applies the walk’s ignore rules to a target when there is no git listing', () => {
    expect(linkTargetSkip('.git/config', undefined)).toBe('link-target-ignored');
    expect(linkTargetSkip('node_modules/pkg/index.js', undefined)).toBe('link-target-ignored');
    expect(linkTargetSkip('app/.venv/lib/x.py', undefined)).toBe('link-target-ignored');
    expect(linkTargetSkip('app/node_modules/x.js', undefined)).toBe('link-target-ignored');
  });
});

// On a disk that keeps upper and lower case apart the two spellings are two files.
describe.runIf(process.platform !== 'linux')(
  'a folder whose capitals on disk differ from the ones git lists',
  { timeout: REAL_GIT_LIMIT },
  () => {
    it('is read', async () => {
      const root = tempDir('capitals-');
      mkdirSync(join(root, 'server'));
      writeFileSync(join(root, 'server', 'a.ts'), 'export const a = 1;\n');
      execFileSync('git', ['-C', root, 'init', '-q']);
      execFileSync('git', ['-C', root, 'add', '.']);
      renameSync(join(root, 'server'), join(root, 'moved'));
      renameSync(join(root, 'moved'), join(root, 'Server'));
      const { files, skipped } = await listRepoFiles(root);
      expect(files.map((f) => f.rel)).toEqual(['server/a.ts']);
      expect(skipped).toEqual({});
    });
  },
);
