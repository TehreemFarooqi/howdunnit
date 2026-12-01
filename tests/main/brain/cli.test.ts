import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveTarget } from '../../../src/main/brain/cli-target';
import { defaultIndexPath, projectId } from '../../../src/main/brain/index/paths';

describe('the CLI target', () => {
  it('"." and its full path name the same folder and the same index file as the app', () => {
    const dot = resolveTarget('.');
    const full = resolveTarget(resolve('.'));
    expect(dot).toEqual(full);
    expect(dot.dbPath).toBe(defaultIndexPath(resolve('.')));
    expect(dot.dbPath.endsWith(`${projectId(resolve('.'))}.db`)).toBe(true);
  });

  it('a trailing separator does not make another project', () => {
    expect(resolveTarget(`${resolve('.')}\\`).dbPath).toBe(resolveTarget('.').dbPath);
  });

  it('--db wins over the default file', () => {
    expect(resolveTarget('.', 'C:\\somewhere\\x.db').dbPath).toBe('C:\\somewhere\\x.db');
  });
});
