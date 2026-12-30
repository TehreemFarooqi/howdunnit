import { tempDir } from '../helpers/temp';
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import type { BrowserWindow } from 'electron';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { createFixtureProject } from '../helpers/fixture-project';
import type { FakeAccountServer } from './app/fake-account-server';

export const appRoot = process.cwd();
export const DUMMY_KEY = ['sk', 'ant', 'e2e', 'DUMMY', '0123456789abcdef'].join('-'); // pieces: no key-shaped literal in source
export const REQUIRE_KEYSTORE = process.env.HOWDUNNIT_REQUIRE_KEYSTORE === '1';
export const built = existsSync(join(appRoot, 'out', 'main', 'index.js'));
/** The main bundle of the Store flavour build that tests/e2e/global-setup.ts makes, in a folder of its own: `out/` is the GitHub flavour and is what the installer packs. */
export const STORE_BUILD_DIR = 'out-store';
export const storeMain = join(appRoot, STORE_BUILD_DIR, 'main', 'index.js');

/**
 * Deletes a test's temporary folder. On Windows the delete sometimes fails with EBUSY right after the app has closed: something still
 * holds a file in the folder. The cause is not yet known, so the first failure is recorded in the test output (the processes holding
 * the folder's files, the files that are busy, and the Electron processes still alive, from `lock-holders.ps1`). Then it retries, and a
 * folder still held after that is left for the system's temp clean-up: the deletion is not what any test checks.
 */
export function removeTempDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
    return;
  } catch (e) {
    console.log(`[temp folder held] ${(e as Error).message}\n${lockHolders(dir)}`);
  }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch {
    // left for the system's temp clean-up
  }
}

function lockHolders(dir: string): string {
  try {
    const script = join(appRoot, 'tests', 'e2e', 'lock-holders.ps1');
    return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, dir], {
      encoding: 'utf8',
      timeout: 20_000,
    });
  } catch (e) {
    return `(could not list the holders: ${(e as Error).message})`;
  }
}

/**
 * Starts the built app with a throwaway userData folder, no provider keys from the environment, and the extra variables. `entry` is the
 * main bundle to run: by default the repository (its package.json names out/, the GitHub flavour); the Store flavour passes `storeMain`.
 */
export function launchApp(
  userData: string,
  extraEnv: Record<string, string> = {},
  entry: string = appRoot,
  extraArgs: string[] = [],
): Promise<ElectronApplication> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (k === 'ELECTRON_RUN_AS_NODE' || k === 'ELECTRON_RENDERER_URL') continue;
    if (/^(ANTHROPIC|OPENAI|GEMINI|DEEPGRAM)_/.test(k) || k === 'OPENAI_COMPATIBLE_API_KEY') continue;
    env[k] = v;
  }
  // In the test gate the fake provider needs no key, but the notes service only counts a provider as usable when it can build a notes model for it, and
  // for the fake one only the scripted stand-in can. Without it every card says "Needs an API key." and greys out Start meeting, Ask and Prepare, so the
  // gate turns it on unless the test chose otherwise. A test that needs "no usable answers provider" must therefore choose a real provider with no key (or run without the gate); the fake provider is usable only through this setting.
  const gate: Record<string, string> =
    extraEnv.HOWDUNNIT_E2E === '1' && extraEnv.HOWDUNNIT_E2E_NOTES === undefined
      ? { HOWDUNNIT_E2E_NOTES: 'scripted' }
      : {};
  // Each launch gets its own empty Cursor folder inside that launch's user-data directory, so the spec's
  // removeTempDir cleans it up. A spec that passes HOWDUNNIT_E2E_CURSOR_DIR still overrides this.
  const cursorHome = join(userData, 'e2e-cursor-default');
  mkdirSync(cursorHome, { recursive: true });
  return electron.launch({
    args: [entry, `--user-data-dir=${userData}`, ...extraArgs],
    cwd: userData,
    env: { ...env, ...gate, HOWDUNNIT_E2E_CURSOR_DIR: cursorHome, ...extraEnv },
  });
}

export interface MacOnScreenWindow {
  pid: number;
  layer: number;
  width: number;
  height: number;
}

const MAC_WINDOW_LIST_SWIFT = [
  'import CoreGraphics',
  'import Foundation',
  'let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []',
  'var rows: [[String: Any]] = []',
  'for w in info {',
  '  let pid = (w[kCGWindowOwnerPID as String] as? NSNumber)?.intValue ?? 0',
  '  let layer = (w[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0',
  '  let bounds = w[kCGWindowBounds as String] as? [String: Any] ?? [:]',
  '  let width = (bounds["Width"] as? NSNumber)?.doubleValue ?? 0',
  '  let height = (bounds["Height"] as? NSNumber)?.doubleValue ?? 0',
  '  rows.append(["pid": pid, "layer": layer, "width": width, "height": height])',
  '}',
  'let data = try JSONSerialization.data(withJSONObject: rows)',
  'try FileHandle.standardOutput.write(contentsOf: data)',
].join('\n');

/** On macOS, queries CGWindowListCopyWindowInfo for the windows currently on screen. */
export function macOnScreenWindows(workDir: string): MacOnScreenWindow[] {
  const bin = join(workDir, 'window-list');
  if (!existsSync(bin)) {
    const script = join(workDir, 'window-list.swift');
    writeFileSync(script, MAC_WINDOW_LIST_SWIFT);
    execFileSync('swiftc', [script, '-o', bin], { encoding: 'utf8', timeout: 60_000 });
  }
  const out = execFileSync(bin, [], { encoding: 'utf8', timeout: 15_000 });
  return JSON.parse(out) as MacOnScreenWindow[];
}

/** Launches a separate Electron app with one regular window that can enter native macOS full screen. */
export function launchFullscreenMacApp(workDir: string): Promise<ElectronApplication> {
  const hostDir = join(workDir, 'host');
  const userData = join(workDir, 'userData');
  mkdirSync(hostDir, { recursive: true });
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(hostDir, 'package.json'), JSON.stringify({ name: 'fullscreen-host', main: 'index.js' }));
  writeFileSync(
    join(hostDir, 'index.js'),
    [
      "const { app, BrowserWindow } = require('electron');",
      'app.whenReady().then(() => {',
      '  const win = new BrowserWindow({ width: 800, height: 600, show: true, fullscreenable: true });',
      "  win.loadURL('data:text/html,<h1>Fullscreen host</h1>');",
      '});',
    ].join('\n'),
  );
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && k !== 'ELECTRON_RENDERER_URL') env[k] = v;
  }
  return electron.launch({
    args: [hostDir, `--user-data-dir=${userData}`],
    cwd: workDir,
    env,
  });
}

/** Store the dummy key. Returns false (and the caller skips) when the OS key store is unavailable. */
export async function storeDummyKey(page: Page): Promise<boolean> {
  try {
    await page.evaluate((k) => window.howdunnit.secretsSet('anthropic', k), DUMMY_KEY);
    return true;
  } catch (err) {
    if (!String(err).includes('Secure key storage is unavailable') || REQUIRE_KEYSTORE) throw err;
    return false;
  }
}

/**
 * Adds the fixture project and shows its card, with first-run setup done. `provider` is the answers provider the run uses: the fake one
 * (the default, for a GitHub-build run) or none, which leaves the build's own default alone (the Store build answers through the account).
 */
export async function connectFixture(main: Page, provider: 'fake' | 'build-default' = 'fake'): Promise<void> {
  await main.evaluate(
    (p) =>
      window.howdunnit.settingsSet(
        p === 'fake' ? { setupDone: true, llm: { provider: 'fake', model: 'fake-model' } } : { setupDone: true },
      ),
    provider,
  );
  await showProject(main);
  // The e2e folder override answers the picker. A project exists as soon as its folder is picked.
  const id = await main.evaluate(async () => (await window.howdunnit.projectPick())?.id ?? null);
  expect(id).not.toBeNull();
  await expect(main.getByTestId('project-card')).toContainText('howdunnit billing sample');
}

/** Prepares the fixture project in full and waits until it is ready, then opens its coverage. */
export async function prepareFixture(main: Page): Promise<void> {
  // The card leads to the prepare sheet; a project is always prepared in full, with the scripted notes the e2e launch enables.
  await main.getByTestId('read-project').click();
  await main.getByTestId('prepare-project').click();
  await expect(main.getByTestId('card-status')).toHaveText('Ready', { timeout: 90_000 });
  await expect(main.getByTestId('stop-build')).toHaveCount(0, { timeout: 90_000 }); // the background stages are done: a meeting is not blocked by the build
  await expect(main.getByTestId('project-facts')).toContainText('features from');
  await main.getByTestId('card-menu').click();
  await main.getByTestId('menu-coverage').click();
  await expect(main.getByTestId('coverage')).toBeVisible();
}

/** First-run setup for a meeting test: the fake provider, then add and index the fixture project. The card shows what was read. */
export async function indexFixture(main: Page): Promise<void> {
  await connectFixture(main);
  await prepareFixture(main);
}

/** The meeting bar as the main process sees it, or null when there is none. */
export interface BarState {
  visible: boolean;
  alwaysOnTop: boolean;
  focusable: boolean | undefined;
  minimized: boolean;
  minimizable: boolean;
  visibleOnAllWorkspaces: boolean;
  bounds: { x: number; y: number; width: number; height: number };
}

/**
 * Runs `fn` in the main process on every window that is the meeting bar (found by its address), skipping a window or page that is
 * already destroyed: a window that is closing can still be listed with its page gone, and reading its address throws. This is the one
 * place that finds the bar window; `fn` is sent as source text, so it may use only its two arguments.
 */
export function onBarWindows<A, R>(
  app: ElectronApplication,
  fn: (wins: BrowserWindow[], arg: A) => R,
  arg?: A,
): Promise<R> {
  return runOnBars<R>(app, fn.toString(), arg);
}

/** `fn` on the bar window, or null when there is none. */
export function onBarWindow<A, R>(
  app: ElectronApplication,
  fn: (win: BrowserWindow, arg: A) => R,
  arg?: A,
): Promise<R | null> {
  return runOnBars<R | null>(app, `(wins, a) => (wins[0] ? (${fn.toString()})(wins[0], a) : null)`, arg);
}

function runOnBars<R>(app: ElectronApplication, source: string, arg: unknown): Promise<R> {
  return app.evaluate(
    ({ BrowserWindow }, { source: src, arg: a }) => {
      const wins = BrowserWindow.getAllWindows().filter(
        (w) => !w.isDestroyed() && !w.webContents.isDestroyed() && w.webContents.getURL().includes('/overlay/'),
      );
      return (new Function(`return (${src})`)() as (w: unknown[], x: unknown) => R)(wins, a);
    },
    { source, arg },
  );
}

/** The bar's pages as Playwright lists them, without a page that is already closed. */
export function barPages(app: ElectronApplication): Page[] {
  return app.windows().filter((p) => !p.isClosed() && p.url().includes('/overlay/'));
}

export function barState(app: ElectronApplication): Promise<BarState | null> {
  return onBarWindow(app, (win) => ({
    visible: win.isVisible(),
    alwaysOnTop: win.isAlwaysOnTop(),
    focusable: (win as unknown as { isFocusable?: () => boolean }).isFocusable?.(),
    minimized: win.isMinimized(),
    minimizable: win.isMinimizable(),
    visibleOnAllWorkspaces: win.isVisibleOnAllWorkspaces(),
    bounds: win.getBounds(),
  }));
}

/** Whether the bar can take focus, read from the main process (undefined when there is no bar). */
export async function overlayFocusable(app: ElectronApplication): Promise<boolean | undefined> {
  return (await barState(app))?.focusable;
}

/** How many meeting bars exist. A window that is closing can still be listed with its page already destroyed; reading its address throws, so it is not counted (a poll for "the bar is gone" must not fail on the moment it goes). */
export function barCount(app: ElectronApplication): Promise<number> {
  return onBarWindows(app, (wins) => wins.length);
}

/** The main window as the main process sees it. */
export function mainWindowState(
  app: ElectronApplication,
): Promise<{ bounds: { width: number; height: number }; min: number[]; visible: boolean }> {
  return app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/app/'))!;
    const { width, height } = win.getBounds();
    return { bounds: { width, height }, min: win.getMinimumSize(), visible: win.isVisible() };
  });
}

/** The primary display's work area, which the bar is placed and limited by. */
export function workArea(app: ElectronApplication): Promise<{ x: number; y: number; width: number; height: number }> {
  return app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
}

/** Closes the bar the way the system would: the window itself, from the main process. */
export async function closeBarWindow(app: ElectronApplication): Promise<void> {
  await onBarWindow(app, (win) => win.close());
}

/** Sends the Answer shortcut's event to the bar, as main does when the hotkey is pressed. */
export async function sendAnswerShortcut(app: ElectronApplication, channel: string): Promise<void> {
  await onBarWindow(app, (win, ch: string) => win.webContents.send(ch), channel);
}

/** The main window's page: the only window at launch. */
export async function mainPage(app: ElectronApplication): Promise<Page> {
  await expect.poll(() => app.windows().filter((p) => p.url().includes('/app/')).length, { timeout: 30_000 }).toBe(1);
  const page = app.windows().find((p) => p.url().includes('/app/'))!;
  await page.waitForLoadState('domcontentloaded');
  return page;
}

/** Opens the before-you-start screen from the active project's card, as a user does, and waits until Start meeting can be pressed. */
export async function openStartScreen(main: Page): Promise<void> {
  await showProject(main);
  await main.getByTestId('start-meeting').click();
  await expect(main.getByTestId('meeting-agree')).toBeEnabled({ timeout: 30_000 });
}

/** The bar's page, waiting for the window to exist and its page to load. */
export async function barPage(app: ElectronApplication): Promise<Page> {
  await expect.poll(() => barPages(app).length, { timeout: 30_000 }).toBe(1);
  const page = barPages(app)[0]!;
  await page.waitForLoadState('domcontentloaded');
  return page;
}

/** Waits until the bar reads Listening and its window is on screen (a window that was created is not yet visible). */
export async function waitListening(app: ElectronApplication, bar: Page): Promise<void> {
  await expect(bar.getByTestId('meeting-status')).toHaveText('Listening', { timeout: 30_000 });
  await expect.poll(async () => (await barState(app))?.visible, { timeout: 30_000 }).toBe(true);
}

/** Presses Start meeting on the before-you-start screen, which must be showing. Returns the bar's page once it reads Listening. */
export async function agreeAndListen(app: ElectronApplication, main: Page): Promise<Page> {
  await main.getByTestId('meeting-agree').click();
  const bar = await barPage(app);
  await waitListening(app, bar);
  return bar;
}

/** Starts a meeting the way a user does: the card's Start meeting, then Start meeting on the screen. Returns the bar's page, listening. */
export async function startMeeting(app: ElectronApplication, main: Page): Promise<Page> {
  await openStartScreen(main);
  return agreeAndListen(app, main);
}

/** The main window is back after a meeting: visible, with no bar left. */
export async function expectMeetingOver(
  app: ElectronApplication,
  main: Page,
  o: { withReason?: boolean } = {},
): Promise<void> {
  await expect.poll(() => barCount(app), { timeout: 20_000 }).toBe(0);
  await expect.poll(async () => (await mainWindowState(app)).visible, { timeout: 20_000 }).toBe(true);
  await expect
    .poll(() => main.evaluate(() => window.howdunnit.meetingStatus()), { timeout: 20_000 })
    .toMatchObject({ state: o.withReason ? 'error' : 'idle' }); // a meeting that ended with a reason stays in 'error' until the next start
}

/** Shows Home: a project card, or the empty state when there is no project. */
export async function showProject(main: Page): Promise<void> {
  const here = main.getByTestId('project-card').or(main.getByTestId('connect-project')).first();
  if (!(await here.isVisible())) await main.getByTestId('go-home').click();
  await expect(here).toBeVisible();
}

/**
 * Leaves Home for Settings and comes back, so Home reads the keys and the provider again. Home reads them when it opens, which is when a
 * person has just changed them in Settings; a test that changes them through the bridge while Home is showing does the same round trip.
 */
export async function reopenHome(main: Page): Promise<void> {
  await main.getByTestId('open-settings').click();
  await expect(main.getByTestId('settings-view')).toBeVisible();
  await main.getByTestId('go-home').click();
  await showProject(main);
}

/** Shows the Ask screen of the main window, from the card's Ask a question link (the project must be read). */
export async function showAsk(main: Page): Promise<void> {
  await showProject(main);
  await main.getByTestId('ask-project-link').first().click();
}

/** What a meeting test needs: the app with the fake speech service, the read fixture project, and the process output. */
export interface MeetingApp {
  app: ElectronApplication;
  main: Page;
  stdout: () => string;
  stderr: () => string;
  cleanup: () => void;
}

/** Launches the app in the test gate (fake speech service, the given audio) and reads the fixture project. No meeting is started. */
export async function bootMeetingApp(
  audio: 'synthetic' | 'silent',
  prefix = 'howdunnit-meeting-',
  extraEnv: Record<string, string> = {},
): Promise<MeetingApp> {
  const base = tempDir(prefix);
  const fx = createFixtureProject(join(base, 'fixture'));
  const userData = join(base, 'userData');
  mkdirSync(userData, { recursive: true });
  const app = await launchApp(userData, {
    HOWDUNNIT_E2E: '1',
    HOWDUNNIT_E2E_AUDIO: audio,
    HOWDUNNIT_E2E_PICK_FOLDER: fx.project,
    CLAUDE_CONFIG_DIR: fx.claudeDir,
    ...extraEnv,
  });
  let stdout = '';
  let stderr = '';
  app.process().stdout?.on('data', (d: Buffer) => (stdout += d.toString()));
  app.process().stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
  const main = await mainPage(app);
  await indexFixture(main);
  return {
    app,
    main,
    stdout: () => stdout,
    stderr: () => stderr,
    cleanup: () => {
      removeTempDir(base);
    },
  };
}

/**
 * A second synthetic project that can be told apart from the fixture by its answers: the same job-queue code in a file of another
 * name (src/worker.ts, where the fixture has src/queue.ts), so the fake provider's answer, which names the file it cites, names this one.
 */
export function createSecondProject(base: string, name: string): string {
  const project = join(base, name);
  mkdirSync(join(project, 'src'), { recursive: true });
  writeFileSync(join(project, 'README.md'), `# ${name}\n\nA small ledger service.`);
  writeFileSync(
    join(project, 'src', 'worker.ts'),
    [
      '// Job queue for the ledger worker.',
      'import { Pool } from "pg";',
      '',
      'const pool = new Pool();',
      '',
      '/** Claim up to `limit` jobs from the queue. SKIP LOCKED lets several workers pull from one table without blocking each other. */',
      'export async function claimJobs(limit: number) {',
      '  const { rows } = await pool.query(',
      '    "SELECT id, payload FROM jobs WHERE state = $1 ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED",',
      '    ["queued", limit],',
      '  );',
      '  return rows;',
      '}',
    ].join('\n'),
  );
  // The scripted notes run makes one topic per source file and the map needs three topics, so the project has three source files.
  writeFileSync(
    join(project, 'src', 'ledger.ts'),
    [
      '// Ledger entries.',
      'export function post(amount: number): number {',
      '  return Math.round(amount * 100);',
      '}',
    ].join('\n'),
  );
  writeFileSync(
    join(project, 'src', 'audit.ts'),
    [
      '// Audit trail of the ledger.',
      'export function record(entry: string): string {',
      '  return `audit:${entry}`;',
      '}',
    ].join('\n'),
  );
  return project;
}

/** A folder made into a project of its own, with a name that is unique among the fixture folders. */
export function createEmptyishProject(base: string, name: string): string {
  const project = join(base, name);
  mkdirSync(join(project, 'src'), { recursive: true });
  writeFileSync(join(project, 'README.md'), `# ${name}\n\nA synthetic project.`);
  writeFileSync(join(project, 'src', 'index.ts'), `export const NAME = '${name}';\n`);
  return project;
}

export interface ProjectToConnect {
  path: string;
  /** The folder's name, which is the card's title. */
  name: string;
  /** Read the code once connected, so the card has a Start meeting. */
  read: boolean;
}

/**
 * Connects projects to the app in userData, one launch each: the e2e folder override answers the picker with one folder per launch, and
 * there is no other way to add a project without a test-only hook. The first launch also sets the fake provider. Each launch is closed
 * before the next, so the caller starts the app it wants to test afterwards on the same userData.
 */
export async function connectProjects(
  userData: string,
  claudeDir: string,
  projects: ProjectToConnect[],
): Promise<void> {
  for (const [i, p] of projects.entries()) {
    const app = await launchApp(userData, {
      HOWDUNNIT_E2E: '1',
      HOWDUNNIT_E2E_PICK_FOLDER: p.path,
      CLAUDE_CONFIG_DIR: claudeDir,
    });
    try {
      const main = await mainPage(app);
      if (i === 0)
        await main.evaluate(() =>
          window.howdunnit.settingsSet({ setupDone: true, llm: { provider: 'fake', model: 'fake-model' } }),
        );
      await showProject(main);
      const id = await main.evaluate(async () => (await window.howdunnit.projectPick())?.id ?? null);
      expect(id).not.toBeNull();
      const card = main.getByTestId('project-card').filter({ hasText: p.name });
      await expect(card).toHaveCount(1);
      if (p.read) {
        await card.getByTestId('read-project').click();
        await main.getByTestId('prepare-project').click();
        await expect(card.getByTestId('card-status')).toHaveText('Ready', { timeout: 90_000 });
        await expect(card.getByTestId('stop-build')).toHaveCount(0, { timeout: 90_000 });
        await expect(card.getByTestId('project-facts')).toContainText(/\d+ features? from/);
      }
    } finally {
      await app.close();
    }
  }
}

/**
 * The elements of the page that scroll vertically now: those whose computed overflow-y is auto or scroll and whose content is taller than
 * they are, and the document itself when it overflows without hiding it. Each is named by its test id or class, to read a failure by.
 */
export function scrollers(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const name = (el: Element): string =>
      `${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : ''}${typeof el.className === 'string' && el.className ? `.${el.className.split(/\s+/).join('.')}` : ''}`;
    const out: string[] = [];
    for (const el of document.querySelectorAll('*')) {
      const { overflowY } = getComputedStyle(el);
      if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) out.push(name(el));
    }
    const root = document.documentElement;
    if (getComputedStyle(root).overflowY !== 'hidden' && root.scrollHeight > root.clientHeight) out.push('html');
    return out;
  });
}

/** Resizes the main window and waits until the page has the new height (Windows adds an invisible border to a window with a hidden title bar, so a few pixels are allowed). */
export async function resizeMain(app: ElectronApplication, main: Page, width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().includes('/app/'))!
        .setSize(size.width, size.height);
    },
    { width, height },
  );
  await expect.poll(() => main.evaluate(() => window.innerHeight), { timeout: 10_000 }).toBeLessThanOrEqual(height + 8);
}

/** Eight loud frames from a page: exactly one scripted turn for the fake speech service. */
export const speakOneTurn = (page: Page, source: 'others' | 'you' = 'others'): Promise<void> =>
  page.evaluate(async (src) => {
    for (let i = 0; i < 8; i++) {
      window.howdunnit.sendMeetingAudio(new Int16Array(1280).fill(20000).buffer as ArrayBuffer, src);
      await new Promise((r) => setTimeout(r, 15));
    }
  }, source);

/**
 * Presses End on the bar. The click closes the bar's own window, and on a loaded PC Playwright sometimes reports the
 * target as closed although the click did its job. Only that error counts as success; anything else is rethrown.
 * The caller still asserts that the meeting is over.
 */
export async function pressEnd(bar: Page): Promise<void> {
  try {
    await bar.getByTestId('meeting-stop').click();
  } catch (e) {
    if (!(e instanceof Error) || !/Target page, context or browser has been closed/.test(e.message)) throw e;
  }
}

// The packed paid Mac app (mac-link.spec.ts, mac-update.spec.ts). It has no test doubles: it is packed with
// HOWDUNNIT_SERVER_URL naming a port on this machine, where the fake account server listens.

/** The port the app was packed with, which the fake account server has to listen on. */
export function packedServerPort(): number {
  const port = Number(new URL(process.env.HOWDUNNIT_SERVER_URL ?? 'http://127.0.0.1').port);
  expect(port, 'HOWDUNNIT_SERVER_URL must name the port the app was packed with').toBeGreaterThan(0);
  return port;
}

/** Starts the packed app at `packed` with a data folder of its own. */
export function launchPackedMac(packed: string, userData: string): Promise<ElectronApplication> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  }
  return electron.launch({
    executablePath: join(packed, 'Contents', 'MacOS', 'Howdunnit'),
    args: [`--user-data-dir=${userData}`],
    env,
  });
}

/** Presses Sign in, waits for the system browser to ask for the sign-in page, and returns what the link back needs. */
export async function beginSignIn(main: Page, server: FakeAccountServer): Promise<{ code: string; state: string }> {
  // The fake records paths only; the page's challenge and state are read off the request as it reaches the server.
  let signInPage: URL | null = null;
  const onRequest = (message: unknown): void => {
    const url = new URL((message as { request: IncomingMessage }).request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/app/sign-in') signInPage = url;
  };
  subscribe('http.server.request.start', onRequest);
  try {
    await main.getByRole('button', { name: 'Sign in' }).click();
    await expect(main.getByText('Finish signing in in your browser.')).toBeVisible();
    await expect.poll(() => signInPage, { timeout: 120_000 }).not.toBeNull();
  } finally {
    unsubscribe('http.server.request.start', onRequest);
  }
  const code = server.mintCode(signInPage!.searchParams.get('challenge')!);
  return { code, state: signInPage!.searchParams.get('state')! };
}

/** Has macOS open the sign-in link, as the browser does. */
export function openSignInLink(code: string, state: string): void {
  execFileSync('/usr/bin/open', [`howdunnit://signed-in?code=${code}&state=${state}`]);
}
