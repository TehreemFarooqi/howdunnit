import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { builtFile } from '../helpers/built';

const OUT = dirname(builtFile('main/index.js'));
const MARKERS = [
  'HOWDUNNIT_E2E_NOTES',
  'HOWDUNNIT_E2E_AUDIO',
  'HOWDUNNIT_E2E_PICK_FOLDER',
  'HOWDUNNIT_E2E_MAX_RETRIES',
  'HOWDUNNIT_E2E_OPEN_EXTERNAL',
  '__howdunnitOpenedUrls',
  'fake-model',
  'Fake (end-to-end tests)',
  'Fake speech (end-to-end tests)',
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

describe('the packaged app holds no test code', () => {
  it('no shipped main file carries a test double', () => {
    const shipped = files(OUT).filter((f) => !relative(OUT, f).startsWith('testing') && f.endsWith('.js'));
    const hits = shipped.flatMap((f) =>
      MARKERS.filter((m) => readFileSync(f, 'utf8').includes(m)).map((m) => `${relative(OUT, f)}: ${m}`),
    );
    expect(hits).toEqual([]);
  });

  it('builds the testing entries where the loader looks for them', () => {
    expect(existsSync(join(OUT, 'testing', 'install.js'))).toBe(true);
    expect(existsSync(join(OUT, 'testing', 'notes-smoke.js'))).toBe(true);
    expect(existsSync(join(OUT, 'notes-smoke.js'))).toBe(false);
  });
});
