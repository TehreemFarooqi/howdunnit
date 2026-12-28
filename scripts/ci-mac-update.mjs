// The packed paid Mac app really updates itself (T40). Run on a Mac in CI, after the test copy of the paid app was
// packed (HOWDUNNIT_TEST_COPY=1) with HOWDUNNIT_UPDATES_URL naming FEED below, the test certificate (CSC_NAME) and
// HOWDUNNIT_MAC_TEST_SIGNING=1. That copy is version A.
//
//   node scripts/ci-mac-update.mjs pack           packs version B from the same out-store/, keeping only its zip. It runs
//                                                 before any Playwright run, whose set-up builds out-store/ again.
//   node scripts/ci-mac-update.mjs quit <A.zip>   starts A from an Applications folder, waits for the download, quits
//                                                 A, and checks that B is in its place and starts.
//
// The other way in, the Restart button, is tests/e2e/mac-update.spec.ts, which serves B with `serve` below. The first
// check comes a minute after a start, as for a user.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { macAccountConfig, withTestEntitlements } from './store-package.mjs';

export const PORT = 47824;
const FEED = `http://127.0.0.1:${PORT}/releases.json`;
export const NEXT = '99.0.0';
const OUT = 'release/update-test';

// Not import.meta.dirname: the end-to-end test imports this file through Playwright's loader too.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const installed = join(homedir(), 'Applications', 'update-test', 'Howdunnit.app');
const caches = join(homedir(), 'Library', 'Caches');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const quietly = (command, ...args) => {
  try {
    execFileSync(command, args, { stdio: 'ignore' });
  } catch {
    // Nothing to stop or delete.
  }
};
export const versionAt = (app) => run('defaults', 'read', join(app, 'Contents', 'Info'), 'CFBundleShortVersionString');

async function until(what, ms, done) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (done()) return;
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${what}`);
}

export const NEXT_ZIP = join(root, OUT, `Howdunnit-${NEXT}-arm64.zip`);

/** Version B: the paid package with only the version changed, from what is already built. */
async function packNext() {
  const { Arch, Platform, build } = await import('electron-builder');
  const dir = mkdtempSync(join(tmpdir(), 'howdunnit-update-'));
  try {
    const config = macAccountConfig(pkg.build, pkg);
    config.extraMetadata.version = NEXT;
    config.directories.output = OUT;
    const entitlements = join(dir, 'entitlements.plist');
    writeFileSync(
      entitlements,
      withTestEntitlements(readFileSync(join(root, 'build/mac-account/entitlements.plist'), 'utf8')),
    );
    config.mac.entitlements = entitlements;
    config.mac.entitlementsInherit = entitlements;
    const file = join(dir, 'electron-builder.json');
    writeFileSync(file, JSON.stringify(config));
    await build({
      projectDir: root,
      config: file,
      publish: 'never',
      targets: Platform.MAC.createTarget(['zip'], Arch.arm64),
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // The unpacked bundle beside the zip has the app's ID, and macOS must know no copy but the one under test.
  for (const entry of readdirSync(join(root, OUT), { withFileTypes: true }))
    if (entry.isDirectory()) rmSync(join(root, OUT, entry.name), { recursive: true, force: true });
  console.log(`Packed version ${NEXT}: ${NEXT_ZIP}`);
}

/** The releases file and the download, as the update address serves them. Every request is kept. */
export async function serve(zip, requests) {
  const bytes = readFileSync(zip);
  const feed = JSON.stringify({
    currentRelease: NEXT,
    releases: [
      {
        version: NEXT,
        updateTo: {
          version: NEXT,
          name: NEXT,
          pub_date: new Date().toISOString(),
          notes: '',
          url: `http://127.0.0.1:${PORT}/next.zip`,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          size: bytes.length,
        },
      },
    ],
  });
  const server = http.createServer((request, response) => {
    // All of it: what an update check shows of the computer is what the privacy page says.
    console.log('request', request.method, request.url, JSON.stringify(request.headers));
    requests.push({ line: `${request.method} ${request.url}`, agent: request.headers['user-agent'] ?? '' });
    if (request.url === '/releases.json') {
      response.setHeader('content-type', 'application/json');
      response.end(feed);
    } else if (request.url === '/next.zip') {
      response.setHeader('content-length', bytes.length);
      createReadStream(zip).pipe(response);
    } else {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise((done) => server.listen(PORT, '127.0.0.1', done));
  return server;
}

/** The key item an earlier package made is not this one's to read without macOS asking. */
export function forgetKey() {
  quietly('security', 'delete-generic-password', '-s', `${pkg.name}-store Safe Storage`);
}

/** Removes what an earlier update left downloaded or half installed. */
export function clearUpdateCaches() {
  for (const name of ['com.howdunnit.app', 'com.howdunnit.app.ShipIt'])
    rmSync(join(caches, name), { recursive: true, force: true });
}

/** Starts the installed app and keeps what it prints. */
function start() {
  forgetKey();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(join(installed, 'Contents', 'MacOS', 'Howdunnit'), [], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const app = { child, output: '', ended: false };
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      app.output += chunk;
      process.stdout.write(chunk);
    });
  child.on('exit', () => (app.ended = true));
  return app;
}

/** Waits for a line of the app's own, and stops early when it ends or says a check did not work. */
async function says(app, line) {
  await until(`the app to say "${line}"`, 5 * 60_000, () => {
    if (app.output.includes('a check did not work')) throw new Error('the app says a check did not work');
    if (app.ended) throw new Error(`the app ended before saying "${line}"`);
    return app.output.includes(line);
  });
}

async function quit(app) {
  app.child.kill('SIGTERM');
  await until('the app to quit', 60_000, () => app.ended);
}

/** What macOS wrote about the install, for a run that failed. */
export function evidence() {
  for (const name of ['ShipIt_stderr.log', 'ShipItState.plist']) {
    try {
      console.log(`--- ${name}\n${readFileSync(join(caches, 'com.howdunnit.app.ShipIt', name), 'utf8')}`);
    } catch {
      console.log(`--- no ${name}`);
    }
  }
}

/** An ordinary quit installs a downloaded version. */
async function updateAtQuit(zipA) {
  run('rm', '-rf', installed);
  run('ditto', '-x', '-k', zipA, dirname(installed));
  if (versionAt(installed) !== pkg.version) throw new Error(`version A is not ${pkg.version}`);
  clearUpdateCaches();

  const requests = [];
  const server = await serve(NEXT_ZIP, requests);
  let app;
  try {
    app = start();
    await says(app, '[updates] an update is ready');
    if (versionAt(installed) !== pkg.version) throw new Error('the update was installed while the app was running');
    await quit(app);
    await until(`version ${NEXT} to be installed`, 3 * 60_000, () => {
      try {
        return versionAt(installed) === NEXT;
      } catch {
        return false; // the bundle is being swapped
      }
    });
    run('codesign', '--verify', '--deep', '--strict', installed);
    console.log(`Version ${pkg.version} updated itself to ${NEXT}.`);
    // The new version starts, asks again and finds nothing newer.
    app = start();
    await says(app, '[updates] no newer version');
    await quit(app);
    const other = requests.map((r) => r.line).filter((r) => r !== 'GET /releases.json' && r !== 'GET /next.zip');
    if (other.length > 0) throw new Error(`requests nobody expected: ${other.join(', ')}`);
    console.log(`Version ${NEXT} starts and checks.`);
  } catch (error) {
    evidence();
    throw error;
  } finally {
    if (app && !app.ended) app.child.kill('SIGKILL');
    server.close();
    rmSync(installed, { recursive: true, force: true });
  }
}

async function main([command, zipA]) {
  if (process.platform !== 'darwin') throw new Error('This runs on a Mac.');
  if (command === 'pack') {
    // Version B asks the same address, so that it checks for itself once it is installed.
    if (process.env.HOWDUNNIT_UPDATES_URL !== FEED)
      throw new Error(`out-store/ must be built with HOWDUNNIT_UPDATES_URL=${FEED}`);
    await packNext();
  } else if (command === 'quit' && zipA) await updateAtQuit(resolve(zipA));
  else throw new Error('Usage: node scripts/ci-mac-update.mjs pack | quit <A.zip>');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
