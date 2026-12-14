import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { appRoot, built, STORE_BUILD_DIR } from './helpers';

// Runs once before the end-to-end suite. The account specs need a Store flavour build (HOWDUNNIT_FLAVOUR=store, fixed when the app is built),
// and the rest of the suite and the installer need `out/` to stay the GitHub flavour, so the Store build is made into `out-store/` and the
// state of `out/` is read before and after to prove the build left it alone. Nothing is built when `out/` is missing: the specs then skip
// (or fail in CI) with the message that says to run `npm run build`.

/** Every file under a folder with its size and modification time: equal before and after means nothing in it was written. */
function signature(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => {
      const p = join(dir, e.name);
      if (e.isDirectory()) return signature(p);
      const s = statSync(p);
      return [`${relative(appRoot, p)}:${s.size}:${s.mtimeMs}`];
    })
    .sort();
}

export default function globalSetup(): void {
  if (!built) return;
  const out = join(appRoot, 'out');
  const before = signature(out);
  rmSync(join(appRoot, STORE_BUILD_DIR), { recursive: true, force: true }); // a partial or stale folder must not pass the check below
  execFileSync(process.execPath, [join(appRoot, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build'], {
    cwd: appRoot,
    stdio: 'inherit',
    env: { ...process.env, HOWDUNNIT_FLAVOUR: 'store', HOWDUNNIT_OUT_DIR: STORE_BUILD_DIR },
  });
  if (!existsSync(join(appRoot, STORE_BUILD_DIR, 'main', 'index.js')))
    throw new Error(`The Store build did not produce ${STORE_BUILD_DIR}/main/index.js`);
  const after = signature(out);
  if (JSON.stringify(before) !== JSON.stringify(after))
    throw new Error('The Store build wrote into out/, which the installer packs and must stay the GitHub flavour');
}
