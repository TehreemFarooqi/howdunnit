import { describe, it, expect } from 'vitest';
import { linkTargetSkip } from '../../../../src/main/brain/index/repo';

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
