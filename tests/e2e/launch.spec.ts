// Launch smoke test. It runs the UNPACKAGED build (`electron <repo>` on out/), so code paths that
// only exist in a packaged app (asar, resources path, installer) are checked by the release workflow's package check and the manual release checks, not here.
//
// The app is started with its cwd set to a throwaway userData folder and the repo as the app path,
// so a developer .env in the repo root is never read, and provider key variables are stripped.
//
// Key checks need an OS key store (DPAPI on Windows). Where it is unavailable they are reported as
// SKIPPED, never as a silent pass; HOWDUNNIT_REQUIRE_KEYSTORE=1 turns that case into a failure.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROD_CSP } from '../../src/shared/csp';
import { screenShareHiding } from '../../src/shared/platform';
import { createFixtureProject } from '../helpers/fixture-project';
import {
  DUMMY_KEY,
  appRoot,
  barPages,
  bootMeetingApp,
  built,
  indexFixture,
  launchApp,
  mainPage,
  reopenHome,
  startMeeting,
  storeDummyKey,
  removeTempDir,
} from './helpers';
import { tempDir } from '../helpers/temp';

/** Every window is sandboxed, isolated and node-free. */
async function checkWindows(app: ElectronApplication, count: number): Promise<void> {
  const prefs = await app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().map((wc) => {
      // Present at runtime (Electron 45) but missing from the published typings.
      const p = (
        wc as unknown as {
          getLastWebPreferences():
            | {
                sandbox?: boolean;
                contextIsolation?: boolean;
                nodeIntegration?: boolean;
                webSecurity?: boolean;
                webviewTag?: boolean;
                nodeIntegrationInSubFrames?: boolean;
                nodeIntegrationInWorker?: boolean;
              }
            | undefined;
        }
      ).getLastWebPreferences();
      return {
        url: wc.getURL(),
        sandbox: p?.sandbox,
        isolation: p?.contextIsolation,
        node: p?.nodeIntegration,
        webSecurity: p?.webSecurity,
        webviewTag: p?.webviewTag,
        nodeSubFrames: p?.nodeIntegrationInSubFrames,
        nodeWorker: p?.nodeIntegrationInWorker,
      };
    }),
  );
  expect(prefs).toHaveLength(count);
  for (const p of prefs) {
    expect(p.url.startsWith('file://'), p.url).toBe(true);
    expect(p.sandbox, p.url).toBe(true);
    expect(p.isolation, p.url).toBe(true);
    expect(p.node, p.url).toBe(false);
    expect(p.webSecurity, p.url).toBe(true);
    expect(p.webviewTag, p.url).toBe(false);
    expect(p.nodeSubFrames, p.url).toBe(false);
    expect(p.nodeWorker, p.url).toBe(false);
  }
}

/** The CSP and the render under it, the bridge, denied devices, and blocked navigation, for one page. */
async function checkPage(
  app: ElectronApplication,
  page: Page,
  o: { microphoneDenied: boolean; navigateByAddress: boolean },
): Promise<void> {
  await page.waitForLoadState('domcontentloaded');
  // 2. The strict CSP is present AND the React app rendered under it from file://.
  const csp = await page.evaluate(
    () => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '',
  );
  expect(csp).toBe(PROD_CSP);
  await page.waitForFunction(() => (document.getElementById('root')?.childElementCount ?? 0) > 0, undefined, {
    timeout: 20_000,
  });

  // 3. The bridge exists, Node does not.
  const globals = await page.evaluate(() => ({
    bridge: typeof window.howdunnit,
    require: typeof (window as unknown as { require?: unknown }).require,
    process: typeof (window as unknown as { process?: unknown }).process,
  }));
  expect(globals).toEqual({ bridge: 'object', require: 'undefined', process: 'undefined' });

  // 4. Devices are denied by default. The permission states prove the policy on any machine;
  // the getUserMedia error depends on hardware: with an audio input present the policy must
  // refuse it (NotAllowedError); on a runner with no device Chromium stops earlier (NotFoundError).
  const media = await page.evaluate(async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const hasAudioInput = devices.some((d) => d.kind === 'audioinput');
    const cameras = devices.filter((d) => d.kind === 'videoinput').length;
    const result = await navigator.mediaDevices.getUserMedia({ audio: true }).then(
      () => 'granted',
      (e: Error) => e.name,
    );
    const state = (name: string): Promise<string> =>
      navigator.permissions.query({ name: name as PermissionName }).then(
        (p) => p.state,
        (e: Error) => `query failed: ${e.name}`,
      );
    return {
      hasAudioInput,
      cameras,
      result,
      microphone: await state('microphone'),
      camera: await state('camera'),
    };
  });
  if (o.microphoneDenied) {
    // Opening the microphone is refused. The permission STATE reads granted on purpose: it is the check that makes Chromium
    // give the page the microphones' names for the list (T30); the request that opens a device is still refused, as asserted here.
    expect(media.result).toBe(media.hasAudioInput ? 'NotAllowedError' : 'NotFoundError');
    expect(media.microphone).toBe('granted');
  }
  expect(media.camera).toBe('denied');
  // Listing the devices must not reach the cameras: in a Store package Windows asks the person for camera access when it does. The
  // test build gives Chromium a made-up camera, so this fails on any machine where the app lets Chromium look for cameras.
  expect(media.cameras).toBe(0);

  // 5. Navigation and window.open are blocked.
  const before = page.url();
  const opened = await page.evaluate(() => window.open('https://example.com') === null);
  expect(opened).toBe(true);
  if (o.navigateByAddress) {
    await page.evaluate(() => {
      window.location.href = 'https://example.com/';
    });
    // A blocked navigation leaves this page's JS context alive: the round trip below
    // fails or sees another page if the navigation had started.
    expect(await page.evaluate(() => window.location.href)).toBe(before);
    expect(page.url()).toBe(before);
  }

  // The guard itself, called directly (synchronous, so nothing to wait for): a sibling
  // file:// page and an outside URL are both refused; the page's own URL is not.
  const siblingPage = before.replace(/[^/]+\/index\.html(\?.*)?$/, 'elsewhere/index.html');
  const refused = await app.evaluate(
    ({ webContents }, args) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL() === args.current)!;
      const tryUrl = (url: string): boolean => {
        let prevented = false;
        wc.emit('will-navigate', { preventDefault: () => (prevented = true) }, url);
        return prevented;
      };
      return { sibling: tryUrl(args.sibling), outside: tryUrl('https://example.com/'), same: tryUrl(args.current) };
    },
    { current: before, sibling: siblingPage },
  );
  expect(refused).toEqual({ sibling: true, outside: true, same: false });
}

test.describe('built app', () => {
  // On CI a missing build is a broken pipeline, not something to skip.
  test.skip(!built && !process.env.CI, 'run `npm run build` first');
  test.beforeAll(() => {
    if (!built && process.env.CI) throw new Error('out/main/index.js is missing: run `npm run build` before test:e2e');
  });

  test('launches sandboxed, renders under its CSP, denies devices and navigation', async () => {
    // The preload must be a single file that only requires electron (sandbox rule).
    const preload = readFileSync(join(appRoot, 'out', 'preload', 'index.js'), 'utf8');
    const required = [...preload.matchAll(/require\(["']([^"']+)["']\)/g)].map((m) => m[1]);
    expect(required.length).toBeGreaterThan(0);
    expect(
      required.every((name) => name === 'electron'),
      `preload requires ${required.join(', ')}`,
    ).toBe(true);
    expect(preload, 'the preload must not bundle zod').not.toMatch(/zod/i);

    const userData = tempDir('howdunnit-e2e-');
    const app = await launchApp(userData);
    try {
      // The app starts with the main window only; the meeting bar exists only while a meeting does.
      const main = await mainPage(app);
      await main.waitForLoadState('domcontentloaded');
      await main.waitForFunction(() => (document.getElementById('root')?.childElementCount ?? 0) > 0, undefined, {
        timeout: 20_000,
      }); // the app has started and drawn its screen
      const urls = await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((w) => w.webContents.getURL()),
      );
      expect(urls).toHaveLength(1);
      // Nothing a page can call opens Bluetooth, which macOS would stop the app for.
      expect(await main.evaluate(() => 'bluetooth' in navigator)).toBe(false);
      expect(urls.some((u) => u.includes('/overlay/'))).toBe(false);
      expect(app.windows()).toHaveLength(1);
      await checkWindows(app, 1);
      await checkPage(app, main, { microphoneDenied: true, navigateByAddress: true });
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });

  test('the meeting bar is sandboxed too, renders under its CSP, and its page blocks navigation', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent', 'howdunnit-e2e-barbox-');
    try {
      const bar = await startMeeting(app, main);
      expect(app.windows()).toHaveLength(2);
      await checkWindows(app, 2);
      // The bar is granted the microphone during a meeting (the fake device in this gate), so only the camera is checked there.
      // Setting its address would end the meeting (a navigation attempt does, even a blocked one: AGENTS.md, Known traps),
      // so the bar's navigation guard is checked by calling it, and window.open is checked on the page.
      await checkPage(app, bar, { microphoneDenied: false, navigateByAddress: false });
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('the header opens settings and returns home', async () => {
    const userData = tempDir('howdunnit-e2e-header-');
    const app = await launchApp(userData);
    try {
      const main = await mainPage(app);
      await main.evaluate(() => window.howdunnit.settingsSet({ setupDone: true }));
      // Onboarded with no project: the empty home, never setup.
      await expect(main.getByTestId('connect-project')).toBeVisible();
      await expect(main.getByTestId('setup')).toHaveCount(0);
      await expect(main.getByTestId('open-settings')).toBeVisible();
      await main.getByTestId('open-settings').click();
      await expect(main.getByTestId('settings-view')).toBeVisible();
      await main.getByTestId('go-home').click();
      await expect(main.getByTestId('connect-project')).toBeVisible();
      await expect(main.getByTestId('settings-view')).toHaveCount(0);
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });

  test('settings sections: transcription, meeting bar and theme', async () => {
    const userData = tempDir('howdunnit-e2e-sections-');
    const app = await launchApp(userData);
    try {
      const main = await mainPage(app);
      await main.evaluate(() => window.howdunnit.settingsSet({ setupDone: true }));
      await main.getByTestId('open-settings').click();
      await expect(main.getByTestId('settings-answers')).toBeVisible();
      await main.getByTestId('settings-nav-transcription').click();
      await expect(main.getByTestId('stt-test')).toBeVisible();
      await main.getByTestId('settings-nav-meeting-bar').click();
      await expect(main.getByTestId('settings-meeting-bar')).toBeVisible();
      await main.getByTestId('settings-nav-appearance').click();
      await main.getByTestId('theme-light').click();
      await expect(main.locator('html')).toHaveAttribute('data-theme', 'light');
      expect((await main.evaluate(() => window.howdunnit.settingsGet())).appearance.theme).toBe('light');
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });

  test("Settings, Answers shows a notice when a replaced key or a new provider will receive the prepared projects' data", async () => {
    const userData = tempDir('howdunnit-e2e-provider-notice-');
    const app = await launchApp(userData);
    try {
      const main = await mainPage(app);
      await main.evaluate(() => window.howdunnit.settingsSet({ setupDone: true, llm: { provider: 'anthropic' } }));
      test.skip(!(await storeDummyKey(main)), 'the OS key store is unavailable');
      await main.getByTestId('open-settings').click();
      await main.getByTestId('settings-nav-answers').click();
      const notice = main.getByTestId('provider-change-notice');
      await expect(main.getByTestId('key-input-anthropic')).toBeVisible();
      await expect(notice).toHaveCount(0);
      // Typing over the stored key: the line shows; clearing the box takes it away.
      await main.getByTestId('key-input-anthropic').fill('a-replacement');
      await expect(notice).toBeVisible();
      await main.getByTestId('key-input-anthropic').fill('');
      await expect(notice).toHaveCount(0);
      // Choosing another provider: the line shows and stays for this visit.
      await main.getByTestId('llm-provider').selectOption('gemini');
      await expect(notice).toBeVisible();
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });

  test('an address typed wrong stays in the field with a sentence, and nothing is saved', async () => {
    const userData = tempDir('howdunnit-e2e-address-');
    const app = await launchApp(userData);
    try {
      const main = await mainPage(app);
      await main.evaluate(() =>
        window.howdunnit.settingsSet({ setupDone: true, llm: { provider: 'openai-compatible' } }),
      );
      await main.getByTestId('open-settings').click();
      const address = main.getByRole('textbox', { name: 'Base URL' });
      await address.fill('localhost:1234/v1');
      await address.press('Enter');
      await expect(main.getByRole('alert')).toContainText('http://');
      await expect(address).toHaveValue('localhost:1234/v1');
      await expect(address).toHaveAttribute('aria-invalid', 'true');
      const stored = () => main.evaluate(async () => (await window.howdunnit.settingsGet()).llm.endpoints);
      expect((await stored()).openaiCompatible.baseURL).toBe('');
      // Corrected: the sentence goes and the address is saved.
      await address.fill('http://localhost:1234/v1');
      await address.press('Enter');
      await expect(main.getByRole('alert')).toHaveCount(0);
      await expect.poll(async () => (await stored()).openaiCompatible.baseURL).toBe('http://localhost:1234/v1');
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });

  test('a key typed for one provider is not carried to another, and not back again', async () => {
    const userData = tempDir('howdunnit-e2e-keyswitch-');
    const app = await launchApp(userData);
    try {
      const main = await mainPage(app);
      await main.evaluate(() => window.howdunnit.settingsSet({ setupDone: true, llm: { provider: 'anthropic' } }));
      await main.getByTestId('open-settings').click();
      await main.getByTestId('settings-nav-answers').click();
      await main.getByTestId('key-input-anthropic').fill('typed-but-not-saved');
      await expect(main.getByTestId('key-input-anthropic')).toHaveValue('typed-but-not-saved');
      await main.getByTestId('llm-provider').selectOption('gemini');
      await expect(main.getByTestId('key-input-gemini')).toBeVisible();
      await expect(main.getByTestId('key-input-gemini')).toHaveValue('');
      await expect(main.getByTestId('key-input-anthropic')).toHaveCount(0);
      await main.getByTestId('llm-provider').selectOption('anthropic');
      await expect(main.getByTestId('key-input-anthropic')).toBeVisible();
      await expect(main.getByTestId('key-input-anthropic')).toHaveValue('');
      // Nothing was saved along the way.
      expect((await main.evaluate(() => window.howdunnit.secretsStatus())).anthropic).toBe(false);
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });

  test('a pasted key is saved with Enter, and testing before that says to save it first', async () => {
    const userData = tempDir('howdunnit-e2e-pastedkey-');
    const app = await launchApp(userData);
    try {
      const main = await mainPage(app);
      await main.evaluate(() => window.howdunnit.settingsSet({ setupDone: true, llm: { provider: 'anthropic' } }));
      test.skip(!(await storeDummyKey(main)), 'OS key storage unavailable');
      // What the page hands over to be stored is kept here, to see it as main gets it.
      await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('secrets:set');
        ipcMain.handle('secrets:set', (_e, _id, value: string) => {
          (globalThis as { __stored?: string }).__stored = value;
          return { anthropic: true };
        });
      });
      await main.getByTestId('open-settings').click();
      await main.getByTestId('settings-nav-answers').click();
      // Spaces are not a key.
      await main.getByTestId('key-input-anthropic').fill('   ');
      await expect(main.getByTestId('key-save-anthropic')).toBeDisabled();
      await main.getByTestId('key-input-anthropic').fill('  pasted-and-not-saved ');
      await main.getByTestId('llm-test').click();
      // The stored key is not what was pasted, so it is not tested in its place.
      await expect(main.getByTestId('verify-result')).toContainText('save the key');
      await main.getByTestId('key-input-anthropic').press('Enter');
      await expect(main.getByTestId('key-saved')).toBeVisible();
      await expect(main.getByTestId('key-input-anthropic')).toHaveValue('');
      expect(await app.evaluate(() => (globalThis as { __stored?: string }).__stored)).toBe('pasted-and-not-saved');
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });

  test('a refused address is not tested in the name of the old one, and the first press on Test counts', async () => {
    const userData = tempDir('howdunnit-e2e-oldaddress-');
    // The stored address works: any test of it would say Connected.
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'stand-in', object: 'model' }] }));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    const app = await launchApp(userData);
    try {
      const main = await mainPage(app);
      await main.evaluate(
        (baseURL) =>
          window.howdunnit.settingsSet({
            llm: { provider: 'openai-compatible', model: 'stand-in', endpoints: { openaiCompatible: { baseURL } } },
          }),
        `http://127.0.0.1:${port}/v1`,
      );
      await main.reload();
      await main.getByTestId('llm-test').click();
      await expect(main.getByTestId('setup-next')).toBeEnabled();
      // The cursor stays in the field, and Test is pressed once.
      await main.getByLabel('Base URL').fill(`127.0.0.1:${port}/v1`);
      await main.getByTestId('llm-test').click();
      await expect(main.getByTestId('verify-result')).toContainText('Correct the address first');
      await expect(main.getByTestId('setup-next')).toBeDisabled();
      // Corrected, it is saved and tested by the same one press.
      await main.getByLabel('Base URL').fill(`http://127.0.0.1:${port}/other/v1`);
      await main.getByTestId('llm-test').click();
      await expect(main.getByTestId('setup-next')).toBeEnabled();
    } finally {
      await app.close();
      server.close();
      removeTempDir(userData);
    }
  });

  test('the meetings switches flip and store their settings', async () => {
    const userData = tempDir('howdunnit-e2e-meetings-');
    const app = await launchApp(userData);
    try {
      const main = await mainPage(app);
      await main.evaluate(() => window.howdunnit.settingsSet({ setupDone: true }));
      await main.getByTestId('open-settings').click();
      await main.getByTestId('settings-nav-meetings').click();
      const hiding = screenShareHiding(await main.evaluate(() => window.howdunnit.hostPlatform()));
      const get = () => main.evaluate(() => window.howdunnit.settingsGet().then((s) => s.meeting));
      const before = await get();
      const rows: [
        'microphone' | 'auto-answer' | 'hide-from-share',
        'microphone' | 'autoAnswer' | 'hideFromScreenShare',
      ][] = [
        ['microphone', 'microphone'],
        ['auto-answer', 'autoAnswer'],
      ];
      if (hiding !== 'unavailable') rows.push(['hide-from-share', 'hideFromScreenShare']);
      else await expect(main.getByTestId('screen-share-hiding')).toHaveAttribute('data-state', 'unavailable');
      for (const [testId, key] of rows) {
        const sw = main.getByTestId(testId);
        expect(before[key], key).toBe(false); // every meeting choice starts off
        await expect(sw).toHaveAttribute('aria-checked', String(before[key]));
        await sw.click();
        await expect(sw).toHaveAttribute('aria-checked', String(!before[key]));
        await expect.poll(async () => (await get())[key]).toBe(!before[key]);
      }
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });

  test('the meeting bar ranges store what the keyboard chose, and show the same value', async () => {
    const userData = tempDir('howdunnit-e2e-bar-');
    const app = await launchApp(userData);
    try {
      const main = await mainPage(app);
      await main.evaluate(() => window.howdunnit.settingsSet({ setupDone: true }));
      await main.getByTestId('open-settings').click();
      await main.getByTestId('settings-nav-meeting-bar').click();
      const before = await main.evaluate(() => window.howdunnit.settingsGet().then((s) => s.overlay));
      const opacity = main.getByTestId('bar-opacity');
      await opacity.focus();
      for (let i = 0; i < 4; i++) await opacity.press('ArrowLeft');
      await main.keyboard.press('Tab');
      await expect
        .poll(async () => (await main.evaluate(() => window.howdunnit.settingsGet())).overlay.opacity)
        .toBeLessThan(before.opacity);
      const stored = (await main.evaluate(() => window.howdunnit.settingsGet())).overlay.opacity;
      await expect(main.getByTestId('settings-meeting-bar').locator('.app-range__value').first()).toHaveText(
        `${Math.round(stored * 100)}%`,
      );
      const size = main.getByTestId('bar-font-size');
      await size.focus();
      for (let i = 0; i < 3; i++) await size.press('ArrowLeft');
      await main.keyboard.press('Tab');
      await expect
        .poll(async () => (await main.evaluate(() => window.howdunnit.settingsGet())).overlay.fontSize)
        .toBe(before.fontSize - 3);
      await expect(main.getByTestId('settings-meeting-bar').locator('.app-range__value').nth(1)).toHaveText(
        `${before.fontSize - 3} px`,
      );
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });

  test('Start meeting without a transcription key opens Settings, Transcription, and starts nothing', async () => {
    test.setTimeout(120_000);
    const base = tempDir('howdunnit-e2e-nokey-');
    const fx = createFixtureProject(join(base, 'fixture'));
    const userData = join(base, 'userData');
    mkdirSync(userData, { recursive: true });
    // The folder dialog can only be answered in the test gate, so the project is read there, and the app is started again on the same folder
    // without the gate: the real Deepgram provider, and no key is stored.
    const first = await launchApp(userData, {
      HOWDUNNIT_E2E: '1',
      HOWDUNNIT_E2E_PICK_FOLDER: fx.project,
      CLAUDE_CONFIG_DIR: fx.claudeDir,
    });
    try {
      await indexFixture(await mainPage(first));
    } finally {
      await first.close();
    }
    const app = await launchApp(userData, { CLAUDE_CONFIG_DIR: fx.claudeDir });
    try {
      const main = await mainPage(app);
      // The answers key is there (a dummy one), so only the Deepgram key is missing: Start meeting is enabled, and pressing it opens Settings.
      await main.evaluate(() => window.howdunnit.settingsSet({ llm: { provider: 'anthropic' } }));
      test.skip(!(await storeDummyKey(main)), 'OS key storage unavailable');
      expect((await main.evaluate(() => window.howdunnit.secretsStatus())).deepgram).toBe(false);
      // Home reads the key's state when it opens, as it does after a person stores a key in Settings: leave it and come back.
      await reopenHome(main);
      await expect(main.getByTestId('key-missing')).toHaveCount(0);
      await expect(main.getByTestId('start-meeting')).toBeEnabled();
      await main.getByTestId('start-meeting').click();
      await expect(main.getByTestId('settings-transcription')).toBeVisible({ timeout: 30_000 });
      await expect(main.getByTestId('key-banner')).toBeVisible();
      await expect(main.getByTestId('key-banner-project')).toContainText('howdunnit billing sample'); // the banner names the project the meeting was for
      await expect(main.getByTestId('key-input-deepgram')).toBeVisible();
      await expect(main.getByTestId('meeting-start')).toHaveCount(0);
      await expect(main.getByTestId('meeting-agree')).toHaveCount(0);
      // Main refuses it as well, whatever the page shows.
      const refused = await main.evaluate(async () => {
        const [{ id }] = await window.howdunnit.projectList();
        const { fingerprint } = await window.howdunnit.meetingDisclosure(id);
        return window.howdunnit.meetingAgree(id, fingerprint).then(
          () => 'agreed',
          (e: Error) => e.message,
        );
      });
      expect(refused).toContain('Add a Deepgram key first.');
      await expect.poll(() => barPages(app).length).toBe(0);
      // "Deepgram key added." and Back to the meeting after a good test are covered by tests/renderer/app/app-view-state.test.ts: this launch has no test
      // gate (the real provider is what makes the key missing), so it has no fake provider whose test could pass without a real key.
    } finally {
      await app.close();
      try {
        removeTempDir(base);
      } catch {
        // left for the system's temp clean-up
      }
    }
  });

  test('a stored key is a boolean to the renderer and is not on disk in plaintext', async () => {
    const userData = tempDir('howdunnit-e2e-key-');
    const app = await launchApp(userData);
    try {
      const page = await mainPage(app);
      const stored = await storeDummyKey(page);
      test.skip(!stored, 'OS key storage unavailable');

      const visible = await page.evaluate(async () => {
        const api = window.howdunnit;
        return JSON.stringify({
          names: Object.keys(api),
          settings: await api.settingsGet(),
          status: await api.secretsStatus(),
          providers: await api.providersList(),
          info: await api.appInfo(),
          html: document.documentElement.outerHTML,
        });
      });
      expect(visible).not.toContain(DUMMY_KEY);
      const status = await page.evaluate(() => window.howdunnit.secretsStatus());
      expect(status.anthropic).toBe(true);
      expect(readFileSync(join(userData, 'secrets.json'), 'utf8')).not.toContain(DUMMY_KEY);
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });

  test('a key stored through the real safeStorage path survives a restart', async () => {
    const userData = tempDir('howdunnit-e2e-restart-');
    let app = await launchApp(userData);
    try {
      const first = await mainPage(app);
      const stored = await storeDummyKey(first);
      test.skip(!stored, 'OS key storage unavailable');
      await app.close();

      app = await launchApp(userData); // same userData: the key must come back from disk through the OS key store
      const page = await mainPage(app);
      const seen = await page.evaluate(async () => {
        const api = window.howdunnit;
        return JSON.stringify({
          status: await api.secretsStatus(),
          settings: await api.settingsGet(),
          providers: await api.providersList(),
          html: document.documentElement.outerHTML,
        });
      });
      expect(JSON.parse(seen).status.anthropic).toBe(true);
      expect(seen).not.toContain(DUMMY_KEY);
      expect(readFileSync(join(userData, 'secrets.json'), 'utf8')).not.toContain(DUMMY_KEY);
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });

  // Modelled on "the meetings switches flip and store their settings" (the switches) and on the restart test above (close, launch again on the same folder).
  test('the three meeting switches, switched on in Settings, are still on after a restart', async () => {
    const userData = tempDir('howdunnit-e2e-meeting-restart-');
    let app = await launchApp(userData);
    try {
      const main = await mainPage(app);
      await main.evaluate(() => window.howdunnit.settingsSet({ setupDone: true }));
      await main.getByTestId('open-settings').click();
      await main.getByTestId('settings-nav-meetings').click();
      const hiding = screenShareHiding(await main.evaluate(() => window.howdunnit.hostPlatform()));
      const ids = ['microphone', 'auto-answer', ...(hiding === 'unavailable' ? [] : ['hide-from-share'])];
      const get = (page: Page) => page.evaluate(() => window.howdunnit.settingsGet().then((s) => s.meeting));
      expect(await get(main)).toMatchObject({ microphone: false, autoAnswer: false, hideFromScreenShare: false }); // all off to begin with
      for (const testId of ids) {
        await main.getByTestId(testId).click();
        await expect(main.getByTestId(testId)).toHaveAttribute('aria-checked', 'true');
      }
      if (hiding === 'unavailable')
        await expect(main.getByTestId('screen-share-hiding')).toHaveAttribute('data-state', 'unavailable');
      await expect
        .poll(() => get(main))
        .toMatchObject({
          microphone: true,
          autoAnswer: true,
          hideFromScreenShare: hiding !== 'unavailable',
        });
      await app.close();

      app = await launchApp(userData); // same userData: the choices must come back from disk
      const again = await mainPage(app);
      expect(await get(again)).toMatchObject({
        microphone: true,
        autoAnswer: true,
        hideFromScreenShare: hiding !== 'unavailable',
      });
      await again.getByTestId('open-settings').click();
      await again.getByTestId('settings-nav-meetings').click();
      for (const testId of ids) await expect(again.getByTestId(testId)).toHaveAttribute('aria-checked', 'true');
      if (hiding === 'unavailable')
        await expect(again.getByTestId('screen-share-hiding')).toHaveAttribute('data-state', 'unavailable');
    } finally {
      await app.close();
      removeTempDir(userData);
    }
  });
});
