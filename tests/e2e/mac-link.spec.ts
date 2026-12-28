// The sign-in link on a real Mac: the operating system itself hands `howdunnit://signed-in` to the packed app. It runs only
// where HOWDUNNIT_PACKED_APP names a test copy of the paid app (scripts/store-package.mjs, HOWDUNNIT_TEST_COPY=1), packed
// with HOWDUNNIT_SERVER_URL naming a port on this machine, which is where the fake account server listens. The packed app
// has no test doubles: the test clicks as a person would, and the sign-in page opens in the system browser.
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { tempDir } from '../helpers/temp';
import { startFakeAccountServer } from './app/fake-account-server';
import { mainPage, removeTempDir } from './helpers';

const packed = process.env.HOWDUNNIT_PACKED_APP;

test('a howdunnit:// link opened by macOS signs the packed app in, once, and only with the right state', async () => {
  test.skip(!packed, 'HOWDUNNIT_PACKED_APP names no packed app');
  test.setTimeout(300_000);
  const port = Number(new URL(process.env.HOWDUNNIT_SERVER_URL ?? 'http://127.0.0.1').port);
  expect(port, 'HOWDUNNIT_SERVER_URL must name the port the app was packed with').toBeGreaterThan(0);

  // The fake records paths only; the sign-in page's challenge and state are read off the request as it reaches the server.
  let signInPage: URL | null = null;
  const onRequest = (message: unknown): void => {
    const url = new URL((message as { request: IncomingMessage }).request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/app/sign-in') signInPage = url;
  };
  subscribe('http.server.request.start', onRequest);
  const server = await startFakeAccountServer('person@example.test', 'active', port);
  const userData = tempDir('howdunnit-mac-link-');
  let app: ElectronApplication | undefined;
  try {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
    }
    app = await electron.launch({
      executablePath: join(packed!, 'Contents', 'MacOS', 'Howdunnit'),
      args: [`--user-data-dir=${userData}`],
      env,
    });
    const running = app;
    const main = await mainPage(running);
    const waiting = main.getByText('Finish signing in in your browser.');
    await main.getByRole('button', { name: 'Sign in' }).click();
    await expect(waiting).toBeVisible();
    await expect.poll(() => signInPage, { timeout: 120_000 }).not.toBeNull();
    const challenge = signInPage!.searchParams.get('challenge')!;
    const state = signInPage!.searchParams.get('state')!;
    const code = server.mintCode(challenge);

    const window = (run: 'hide' | 'isVisible'): Promise<boolean> =>
      running.evaluate(({ BrowserWindow }, what) => {
        const [win] = BrowserWindow.getAllWindows();
        if (what === 'hide') win!.hide();
        return win!.isVisible();
      }, run);
    /** Hides the window and has macOS open the link: the window coming back shows that the app was given it. */
    const open = async (withState: string): Promise<void> => {
      await window('hide');
      await expect.poll(() => window('isVisible')).toBe(false);
      execFileSync('/usr/bin/open', [`howdunnit://signed-in?code=${code}&state=${withState}`]);
      await expect.poll(() => window('isVisible'), { timeout: 30_000 }).toBe(true);
    };

    await test.step('a link with a wrong state redeems nothing', async () => {
      await open('z'.repeat(22));
      await main.waitForTimeout(2_000);
      expect(server.to('/app/token')).toHaveLength(0);
      await expect(waiting).toBeVisible();
    });

    await test.step('the link of this sign-in signs in', async () => {
      await open(state);
      await expect(main.getByTestId('home-empty')).toBeVisible({ timeout: 30_000 });
      await main.getByTestId('open-settings').click();
      await expect(main.getByText(server.email)).toBeVisible();
      expect(server.to('/app/token')).toHaveLength(1);
    });

    await test.step('the same link again redeems nothing', async () => {
      await open(state);
      await main.waitForTimeout(2_000);
      expect(server.to('/app/token')).toHaveLength(1);
    });
  } finally {
    unsubscribe('http.server.request.start', onRequest);
    await Promise.allSettled([server.close(), app?.close()]);
    removeTempDir(userData);
  }
});
