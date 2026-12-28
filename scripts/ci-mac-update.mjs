// The packed paid Mac app really updates itself (T40). Run on a Mac in CI, after `npm run dist:store-mac` packed version A with
// HOWDUNNIT_UPDATES_URL naming FEED below, the test certificate (CSC_NAME) and HOWDUNNIT_MAC_TEST_SIGNING=1.
// It packs version B from the same out-store/, serves it from this machine, starts A from an Applications folder, waits for the
// download, quits A, and checks that B is in its place and starts. The first check comes a minute after a start, as for a user.
// Usage: node scripts/ci-mac-update.mjs
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import { macAccountConfig, withTestEntitlements } from './store-package.mjs';

const PORT = 47824;
const FEED = `http://127.0.0.1:${PORT}/releases.json`;
const NEXT = '99.0.0';
const OUT = 'release/update-test';

const root = resolve(import.meta.dirname, '..');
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
const versionAt = (app) => run('defaults', 'read', join(app, 'Contents', 'Info'), 'CFBundleShortVersionString');

async function until(what, ms, done) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (done()) return;
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Version B: the paid package again with only the version changed, from what is already built. */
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
  return join(root, OUT, `Howdunnit-${NEXT}-arm64.zip`);
}

/** The releases file and the download, as the update address serves them. Every request is kept. */
async function serve(zip, requests) {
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
    console.log('request', request.method, request.url, request.headers['user-agent']);
    requests.push(`${request.method} ${request.url}`);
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

/** Starts the installed app and keeps what it prints. */
function start() {
  // The key item an earlier package made is not this one's to read without macOS asking.
  quietly('security', 'delete-generic-password', '-s', `${pkg.name}-store Safe Storage`);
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
function evidence() {
  for (const name of ['ShipIt_stderr.log', 'ShipItState.plist']) {
    try {
      console.log(`--- ${name}\n${readFileSync(join(caches, 'com.howdunnit.app.ShipIt', name), 'utf8')}`);
    } catch {
      console.log(`--- no ${name}`);
    }
  }
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('This runs on a Mac.');
  if (process.env.HOWDUNNIT_UPDATES_URL !== FEED)
    throw new Error(`version A must be packed with HOWDUNNIT_UPDATES_URL=${FEED}`);
  const packed = join(root, 'release/store-mac/mac-arm64/Howdunnit.app');
  if (versionAt(packed) !== pkg.version) throw new Error(`version A is not ${pkg.version}`);
  const zip = await packNext();
  rmSync(installed, { recursive: true, force: true });
  run('ditto', packed, installed);
  for (const name of ['com.howdunnit.app', 'com.howdunnit.app.ShipIt'])
    rmSync(join(caches, name), { recursive: true, force: true });

  const requests = [];
  const server = await serve(zip, requests);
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
    const other = requests.filter((r) => r !== 'GET /releases.json' && r !== 'GET /next.zip');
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

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
