import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../helpers/temp';

describe.runIf(process.platform === 'win32')('where programs are looked for', () => {
  afterEach(() => {
    delete process.env.NoDefaultCurrentDirectoryInExePath;
  });

  it('is never the folder the app runs in, once the app has started', async () => {
    const dir = tempDir('no-cwd-');
    copyFileSync(join(process.env.SystemRoot!, 'System32', 'hostname.exe'), join(dir, 'hd-probe.exe'));
    const start = () => execFileSync('hd-probe', [], { cwd: dir, stdio: 'pipe' });
    delete process.env.NoDefaultCurrentDirectoryInExePath;
    expect(start).not.toThrow();

    vi.resetModules();
    await import('../../../src/main/platform/no-cwd-programs');
    expect(start).toThrow(/ENOENT/);
  });
});
