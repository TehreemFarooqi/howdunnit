import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { builtFile } from '../helpers/built';

const built = builtFile('main/testing/notes-smoke.js');

// Runs the BUILT notes job under Electron's own Node (ELECTRON_RUN_AS_NODE=1), with fetch stubbed inside the script:
// proves the ESM-only AI SDK packages load from the CJS main bundle and the staged build's runAgent calls work there.
describe('built notes job', () => {
  it("loads under Electron's Node and runs the agent loop against a stubbed fetch", () => {
    const electron = createRequire(import.meta.url)('electron') as string;
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    const out = execFileSync(electron, [built], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true });
    const line =
      out
        .trim()
        .split(/\r?\n/)
        .filter((l) => l.startsWith('{'))
        .at(-1) ?? '';
    const r = JSON.parse(line) as {
      redacted: string;
      reason: string;
      written: string[];
      steps: number;
      stored: boolean;
      links: unknown[];
      hosts: string[];
      calls: number;
      pages: { written: number; planned: number };
      stages: string[];
    };
    expect(r.redacted).toBe('[REDACTED:digitalocean]');
    expect(r.reason).toBe('finished');
    expect([...r.written].sort()).toEqual(['a', 'b', 'c', 'settings', 'system']);
    expect(r.steps).toBe(5); // the files in one batch, the opening, the parts in two calls and the closing chapters
    expect(r.stored).toBe(true);
    expect(r.links).toEqual([{ path: 'a.ts', start: 1, end: 1, section: '' }]);
    expect(r.hosts).toEqual(['api.anthropic.com']);
    expect(r.calls).toBe(5);
    expect(r.pages).toEqual({ written: 3, planned: 3 });
    expect(r.stages.sort()).toEqual(['files', 'map', 'pages']);
  }, 90_000);
});
