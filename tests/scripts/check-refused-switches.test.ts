import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { launchWithSwitch, refusalProblem } from '../../scripts/check-refused-switches.mjs';
import { tempDir } from '../helpers/temp';

/** What the check says of a program that runs `code`, given the switch as its last argument. */
async function verdict(code: string, waitMs?: number): Promise<string | null> {
  const script = join(tempDir('refused-'), 'app.cjs');
  writeFileSync(script, code);
  return refusalProblem(await launchWithSwitch(process.execPath, [script], waitMs));
}

describe('a packed app must refuse the page debugger', () => {
  it('passes an app that names the switch it was given and exits 1', async () => {
    expect(await verdict('console.error(`no ${process.argv.at(-1)}`); process.exit(1)')).toBeNull();
  });

  it('fails an app that keeps running, and stops it', async () => {
    expect(await verdict('setInterval(() => {}, 1000)', 500)).toContain('kept running');
  });

  it.each([
    ['ends well', 'process.exit(0)', 'code 0'],
    ['ends for another reason', 'console.error("no display"); process.exit(1)', 'no display'],
  ])('fails an app that %s', async (_what, code, said) => {
    expect(await verdict(code)).toContain(said);
  });
});
