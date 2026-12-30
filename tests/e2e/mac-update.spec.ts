// The Restart button on a real Mac: the packed paid app downloads version B, says so on Home, and a press installs it
// and starts it. It runs only where HOWDUNNIT_PACKED_APP names a copy of version A in an Applications folder, registered
// with macOS (the CI step does both), and version B was packed (`node scripts/ci-mac-update.mjs pack`). The quit that
// installs without a press is that script's `quit`.
import { expect, test, type ElectronApplication } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import pkg from '../../package.json';
import { tempDir } from '../helpers/temp';
import { startFakeAccountServer } from './app/fake-account-server';
import { beginSignIn, launchPackedMac, mainPage, openSignInLink, packedServerPort, removeTempDir } from './helpers';

const packed = process.env.HOWDUNNIT_PACKED_APP;

test('Restart installs the downloaded version and starts it', async () => {
  test.skip(!packed, 'HOWDUNNIT_PACKED_APP names no packed app');
  test.setTimeout(15 * 60_000);
  const update = await import('../../scripts/ci-mac-update.mjs');
  expect(update.versionAt(packed!)).toBe(pkg.version);
  update.clearUpdateCaches();
  update.forgetKey();

  const requests: { line: string; agent: string }[] = [];
  const updates = await update.serve(update.NEXT_ZIP, requests);
  const server = await startFakeAccountServer('person@example.test', 'active', packedServerPort());
  const userData = tempDir('howdunnit-mac-update-');
  let app: ElectronApplication | undefined;
  let output = '';
  try {
    app = await launchPackedMac(packed!, userData);
    for (const stream of [app.process().stdout, app.process().stderr])
      stream?.on('data', (chunk) => (output += String(chunk)));
    const main = await mainPage(app);
    const { code, state } = await beginSignIn(main, server);
    openSignInLink(code, state);
    await expect(main.getByText('An update is ready.')).toBeVisible({ timeout: 5 * 60_000 });
    expect(update.versionAt(packed!)).toBe(pkg.version);

    // Version B is signed with a certificate of no Apple team, so macOS would ask before it read the key item that A
    // made, and no one is there to answer. A has its key in memory; B makes an item of its own.
    update.forgetKey();
    // The app may be gone before the click is reported done; what the press did is checked below.
    await main
      .getByRole('button', { name: 'Restart' })
      .click()
      .catch((error: unknown) => console.log(`the click was not reported done: ${String(error)}`));

    await expect
      .poll(
        () => {
          try {
            return update.versionAt(packed!);
          } catch {
            return null; // the bundle is being swapped
          }
        },
        { timeout: 3 * 60_000 },
      )
      .toBe(update.NEXT);
    // Only a running version B asks with its own version in the user agent, a minute after it starts.
    await expect
      .poll(() => requests.some((r) => r.line === 'GET /releases.json' && r.agent.includes(`/${update.NEXT} `)), {
        timeout: 5 * 60_000,
      })
      .toBe(true);
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', packed!]);
  } catch (error) {
    console.log(`--- the app printed\n${output}\n--- requests\n${JSON.stringify(requests, null, 2)}`);
    update.evidence();
    throw error;
  } finally {
    // Version B was started by macOS, not by this test, so it is stopped by the path of its bundle.
    try {
      execFileSync('/usr/bin/pkill', ['-9', '-f', `${packed}/Contents/`]);
    } catch {
      // Nothing was running.
    }
    updates.closeAllConnections();
    updates.close();
    await Promise.allSettled([server.close(), app?.close()]);
    removeTempDir(userData);
  }
});
