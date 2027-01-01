import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fromRoot } from '../helpers/paths';
import { tempDir } from '../helpers/temp';
import { builtFile } from '../helpers/built';

// The account server's address is fixed when the app is built: the Store build carries it, the GitHub build must carry none of what a
// build names. One Store build is made here, with an address no real build uses, so the check cannot match anything else.
const BAKED = 'https://baked-origin.example.test';
const CONSTANT = '__HOWDUNNIT_SERVER_ORIGIN__';
const STORE_DIR = 'out-built-store';

/** Every .js file under a folder, as text. */
function bundleText(dir: string): string {
  return readdirSync(dir, { withFileTypes: true })
    .map((e) => {
      const p = join(dir, e.name);
      if (e.isDirectory()) return bundleText(p);
      return e.name.endsWith('.js') ? readFileSync(p, 'utf8') : '';
    })
    .join('\n');
}

const mentions = (dir: string, needle: string): boolean => bundleText(dir).includes(needle);

describe('the account server address in the built app', () => {
  const githubMain = join(builtFile('main/index.js'), '..');
  const storeMain = fromRoot(STORE_DIR, 'main');

  beforeAll(() => {
    rmSync(fromRoot(STORE_DIR), { recursive: true, force: true });
    execFileSync(process.execPath, [fromRoot('node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build'], {
      cwd: fromRoot(),
      stdio: 'pipe',
      env: {
        ...process.env,
        HOWDUNNIT_FLAVOUR: 'store',
        HOWDUNNIT_OUT_DIR: STORE_DIR,
        HOWDUNNIT_SERVER_URL: BAKED,
      },
    });
  }, 180_000);
  afterAll(() => rmSync(fromRoot(STORE_DIR), { recursive: true, force: true }));

  it('the Store build carries the address it was built with, in its main process', () => {
    expect(existsSync(join(storeMain, 'index.js'))).toBe(true);
    expect(mentions(storeMain, BAKED)).toBe(true);
  });

  it('the GitHub build carries neither that address nor the constant that holds it', () => {
    expect(mentions(githubMain, BAKED)).toBe(false);
    expect(mentions(githubMain, CONSTANT)).toBe(false);
    expect(mentions(fromRoot('out', 'renderer'), BAKED)).toBe(false);
  });

  it('the GitHub build has nothing that names a run or reports one, which the Store build has', () => {
    for (const needle of ['/app/run', '/app/project/remove', 'x-howdunnit-run']) {
      expect(mentions(storeMain, needle), needle).toBe(true);
      expect(mentions(githubMain, needle), needle).toBe(false);
    }
  });

  it('the checks can fail: the same scan finds the address in a GitHub bundle that is given one, and in the Store bundle', () => {
    const copy = join(tempDir('howdunnit-origin-'), 'main');
    mkdirSync(copy, { recursive: true });
    cpSync(githubMain, copy, { recursive: true });
    expect(mentions(copy, BAKED)).toBe(false);
    writeFileSync(join(copy, 'index.js'), `${readFileSync(join(copy, 'index.js'), 'utf8')}\n// "${BAKED}"\n`);
    expect(mentions(copy, BAKED)).toBe(true);
    expect(mentions(storeMain, BAKED)).toBe(true);
  });
});
