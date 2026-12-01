import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { fromRoot } from '../helpers/paths';

// The app runs on the Node inside Electron, so it must be the Node the repository pins (.nvmrc). Resolving the Electron
// executable downloads the binary once on a fresh install.
describe('Electron bundled Node', () => {
  it('is the Node pinned in .nvmrc', { timeout: 300_000 }, () => {
    const pinned = readFileSync(fromRoot('.nvmrc'), 'utf8').trim();
    const electronPath = createRequire(import.meta.url)('electron') as string;
    const r = spawnSync(electronPath, ['-p', 'process.versions.node'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
    });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(pinned);
  });
});
