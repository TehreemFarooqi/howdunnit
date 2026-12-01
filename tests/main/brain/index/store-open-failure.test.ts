import { tempDir } from '../../../helpers/temp';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';

describe('Store on a file that is not a database', () => {
  it('throws and leaves no open handle, so the file can be deleted at once', () => {
    const dir = tempDir('store-bad-');
    const file = join(dir, 'x.db');
    writeFileSync(file, 'this is not a database, '.repeat(50));
    expect(() => new Store(file)).toThrow();
    rmSync(file);
    expect(existsSync(file)).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});
