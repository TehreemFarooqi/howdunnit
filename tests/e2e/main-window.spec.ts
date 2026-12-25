// The main window's own behaviour on the built app: size, what closing it does while a meeting's bar exists and when none does, and
// how it comes back. The bar exists only while a meeting does, and the main window hides itself while the app listens.
// Where an earlier spec already checks a point, it is named here and not repeated:
// - the main window is hidden while listening and visible again after End; a bar closed from outside brings it back: meeting-flow.spec.ts
// - the hide-from-screen-sharing switch is stored and read back through settingsGet: launch.spec.ts, "settings sections ..."
// Content protection has no getter in Electron; its calls are covered by the unit tests of the window code.
import { expect, test } from '@playwright/test';
import { tempDir } from '../helpers/temp';

import {
  barCount,
  built,
  expectMeetingOver,
  launchApp,
  mainPage,
  mainWindowState,
  startMeeting,
  bootMeetingApp,
  showAsk,
  showProject,
  pressEnd,
  removeTempDir,
} from './helpers';

test.describe('main window', () => {
  test.skip(!built && !process.env.CI, 'run `npm run build` first');
  test.beforeAll(() => {
    if (!built && process.env.CI) throw new Error('out/main/index.js is missing: run `npm run build` before test:e2e');
  });

  test('opens visible at a usable size, no smaller than its own minimum, and the minimum fits a small screen', async () => {
    const userData = tempDir('howdunnit-e2e-size-');
    const app = await launchApp(userData, { HOWDUNNIT_E2E: '1' });
    try {
      await mainPage(app);
      await expect.poll(async () => (await mainWindowState(app)).visible).toBe(true);
      const state = await mainWindowState(app);
      // The exact design size is not the contract: the window must hold its own minimum, and that minimum must be usable (not tiny)
      // and still fit a 1024 by 768 screen.
      const [minWidth, minHeight] = state.min as [number, number];
      expect(state.bounds.width).toBeGreaterThanOrEqual(minWidth);
      expect(state.bounds.height).toBeGreaterThanOrEqual(minHeight);
      expect(minWidth).toBeGreaterThanOrEqual(600);
      expect(minHeight).toBeGreaterThanOrEqual(400);
      expect(minWidth).toBeLessThanOrEqual(1024);
      expect(minHeight).toBeLessThanOrEqual(768);
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });

  test('setup can be worked through at the default size and at the smallest one, scrolling where it must', async () => {
    const userData = tempDir('howdunnit-e2e-setup-size-');
    const app = await launchApp(userData, { HOWDUNNIT_E2E: '1' });
    try {
      const main = await mainPage(app);
      await expect.poll(async () => (await mainWindowState(app)).visible).toBe(true);
      const heading = main.getByRole('heading', { level: 1 });
      // The wheel, as a person scrolls: a box that only cuts its content off does not move under it.
      const wheelDown = async (): Promise<void> => {
        await main.mouse.move(200, 300);
        await main.mouse.wheel(0, 4000);
      };
      const resize = (to: 'min' | 'default'): Promise<void> =>
        app.evaluate(({ BrowserWindow }, which) => {
          const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/app/'))!;
          const [width, height] = which === 'min' ? w.getMinimumSize() : [980, 700];
          w.setSize(width!, height!);
        }, to);

      await expect(heading).toBeInViewport({ ratio: 1 });
      await expect(main.getByTestId('setup-next')).toBeInViewport({ ratio: 1 });

      await main.getByTestId('llm-provider').selectOption('fake');
      await main.getByTestId('llm-model').fill('fake-model');
      await main.getByTestId('llm-model').press('Enter');
      await main.getByTestId('llm-test').click();
      await expect(main.getByTestId('verify-result')).toHaveAttribute('data-ok', 'true');

      await resize('min');
      // The page starts at its top, so nothing is out of reach above it.
      await main.evaluate(() => document.querySelector('[data-testid="setup"]')!.scrollTo(0, 0));
      await expect(heading).toBeInViewport({ ratio: 1 });
      await wheelDown();
      await expect(main.getByTestId('setup-next')).toBeInViewport({ ratio: 1 });
      await main.getByTestId('setup-next').click();
      await expect(main.getByTestId('stt-provider')).toBeVisible();
      await wheelDown();
      await expect(main.getByTestId('setup-skip')).toBeInViewport({ ratio: 1 });
      await expect(main.getByTestId('setup-finish')).toBeInViewport({ ratio: 1 });

      await resize('default');
      await wheelDown();
      await expect(main.getByTestId('setup-skip')).toBeInViewport({ ratio: 1 });
      await expect(main.getByTestId('setup-finish')).toBeInViewport({ ratio: 1 });
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });

  test('while a meeting runs, Open Howdunnit shows the main window, closing hides it, End brings it back', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent', 'howdunnit-e2e-close-');
    try {
      const bar = await startMeeting(app, main);
      await expect.poll(async () => (await mainWindowState(app)).visible).toBe(false);

      // The bar's menu brings the main window back on Home while the meeting goes on.
      await bar.getByTestId('bar-menu').click();
      await bar.getByTestId('open-main').click();
      await expect.poll(async () => (await mainWindowState(app)).visible).toBe(true);
      await expect(main.getByTestId('project-card')).toBeVisible();
      expect(await barCount(app)).toBe(1);

      // Closing it while the bar is on screen hides it: the meeting is still running there.
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL().includes('/app/'))!
          .close();
      });
      await expect.poll(async () => (await mainWindowState(app)).visible).toBe(false);
      expect(bar.isClosed()).toBe(false);
      expect(await bar.evaluate(() => typeof window.howdunnit)).toBe('object');
      expect(await barCount(app)).toBe(1);
      await expect(bar.getByTestId('meeting-status')).toHaveText('Listening');

      await pressEnd(bar);
      await expectMeetingOver(app, main);
      await showProject(main);
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('one change of settings makes the main window read the project list once, even with the Ask view mounted behind Home', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent', 'howdunnit-e2e-reads-');
    try {
      // The Ask view stays mounted once shown, so it is open behind Home from here on.
      await showAsk(main);
      await expect(main.getByTestId('ask-input')).toBeVisible();
      await showProject(main);

      // Count the reads of the project list as main serves them: the handler the app registered is wrapped, nothing in the app changes.
      await app.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })
          ._invokeHandlers;
        const original = handlers.get('project:list');
        if (!original) throw new Error('no handler for project:list');
        const seen = { reads: 0 };
        (globalThis as unknown as { __projectListReads: typeof seen }).__projectListReads = seen;
        handlers.set('project:list', (...a) => {
          seen.reads++;
          return original(...a);
        });
      });
      const reads = (): Promise<number> =>
        app.evaluate(
          () => (globalThis as unknown as { __projectListReads: { reads: number } }).__projectListReads.reads,
        );
      // Settle: the screens just changed, and any read they caused has to land before the count is taken.
      await main.waitForTimeout(1500);

      for (let round = 0; round < 2; round++) {
        const before = await reads();
        await main.evaluate(
          (opacity) => window.howdunnit.settingsSet({ overlay: { opacity } }),
          round === 0 ? 0.8 : 0.9,
        ); // a change that leaves the projects and the active one alone
        await expect.poll(reads, { timeout: 10_000 }).toBeGreaterThan(before);
        await main.waitForTimeout(700); // a second reader would have read by now too
        expect(await reads(), 'one reader of the project list: one read for one change').toBe(before + 1);
      }
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('with no meeting bar, closing the main window ends the app', async () => {
    const userData = tempDir('howdunnit-e2e-quit-');
    const app = await launchApp(userData, { HOWDUNNIT_E2E: '1' });
    try {
      await mainPage(app);
      const closed = app.waitForEvent('close', { timeout: 30_000 });
      // The process may go before the call returns.
      await app
        .evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()
            .find((w) => w.webContents.getURL().includes('/app/'))!
            .close();
        })
        .catch(() => undefined);
      await closed;
    } finally {
      await app.close().catch(() => undefined);
      // The process has only just exited and Windows may still hold the folder; a leftover temp folder is not a failure.
      try {
        removeTempDir(userData);
      } catch {
        // left for the system's temp clean-up
      }
    }
  });

  test('after a meeting has ended, closing the main window ends the app', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent', 'howdunnit-e2e-afterquit-');
    try {
      const bar = await startMeeting(app, main);
      await pressEnd(bar);
      await expectMeetingOver(app, main);
      // The bar is gone, so nothing is left to reach: closing the main window closes the app.
      const closed = app.waitForEvent('close', { timeout: 30_000 });
      await app
        .evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()
            .find((w) => w.webContents.getURL().includes('/app/'))!
            .close();
        })
        .catch(() => undefined);
      await closed;
    } finally {
      await app.close().catch(() => undefined);
      cleanup();
    }
  });
});
