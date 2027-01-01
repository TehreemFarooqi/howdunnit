import './platform/no-cwd-programs';
import { spawn } from 'node:child_process';
import { app, dialog, nativeTheme, session, shell } from 'electron';
import { isE2eRun } from './test-loader';
import { enforceSandbox } from './sandbox-guard';
import { enforceSwitches } from './switch-guard';
import { TEST_COPY } from '../shared/test-copy';
import { linuxPasswordStore } from './linux-launch';
import { runX11Relaunch, x11RelaunchPlan } from './x11-relaunch';
import { registerIpc, meetingActive } from './ipc';
import { notifyUpdateChanged } from './ipc/updates';
import { applicationsCopy, MacUpdates, updateBlock } from './services/updates/mac-updates';
import { BUILT_UPDATES_URL } from '../shared/updates-url';
import { notifyAccountChanged } from './ipc/account';
import { defaultSenderPolicy } from './ipc/handle';
import {
  barWatch,
  configureServices,
  getMeeting,
  getNotes,
  overlayGone,
  provideAccount,
  serviceOverrides,
} from './services/registry';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { registerLlmProvider } from './services/llm/registry';
import { registerSttProvider } from './services/stt/registry';
import { loadTestBuild, type TestBuild } from './test-loader';
import {
  registerCollapseShortcut,
  registerShortcuts,
  unregisterCollapseShortcut,
  unregisterShortcuts,
} from './shortcuts';
import { installDisplayMediaHandler, electronDisplayMedia } from './windows/display-media';
import { configureWindows } from './windows/open-overlay';
import { audioTest, captureGate } from './windows/audio-test';
import { installPermissionPolicy } from './windows/permissions';
import { refuseNameLookups, sealPageSession } from './windows/page-network';
import {
  getMainWindow,
  isQuitting,
  mainWindowId,
  markQuitting,
  onQuitting,
  onSessionEndAsked,
  openMainWindow,
  showMainWindow,
  syncMainWindowTheme,
} from './windows/main-window';
import { getOverlay, setBarQuitting, setDarwinHideApp } from './windows/overlay';
import { claimSingleInstance } from './windows/single-instance';
import { wireAccount } from './services/account/wire';
import { listenForOpenUrl } from './services/account/protocol';
import type { AccountService } from './services/account/account-service';
import { accountAvailable } from '../shared/flavour';
import { applyAppIdentity } from './windows/app-identity';
import { initSecrets, loadDevEnvFile } from './services/config/secrets';
import { onStartupFailure } from './startup-failure';
import { isIndexing, terminateAllIndexing } from './services/project/indexer';
import { settings } from './services/config/settings';
import { warmSemantic } from './services/notes/semantic';
import { lookups } from './services/lookup/lookups';
import { indexPathFor } from './services/project/projects';
import { preloadPreparation } from './services/notes/preparation-preload';

// Before anything here starts work: a packaged app started with a debugger or a wrapper program on its command line stops.
const switchRefused = enforceSwitches({
  packaged: app.isPackaged,
  testCopy: TEST_COPY,
  hasSwitch: (name) => app.commandLine.hasSwitch(name),
  log: (line) => process.stderr.write(`${line}\n`),
  exit: (code) => app.exit(code),
});

// A packaged Linux app outside KDE uses the gnome keyring. An unpackaged launch does so only when
// HOWDUNNIT_PASSWORD_STORE names it, which is how the end-to-end job overrides Playwright's basic store.
const passwordStore = linuxPasswordStore({
  platform: process.platform,
  packaged: app.isPackaged,
  env: process.env,
});
if (passwordStore) app.commandLine.appendSwitch('password-store', passwordStore);

// The microphone list comes from enumerateDevices(), and Chromium looks at the cameras for it too, whatever the permission policy says.
// In a Store package that makes Windows ask the person for camera access. With this switch Chromium lists no cameras.
app.commandLine.appendSwitch('video-capture-use-virtual-devices-only');

// A packaged Linux app that was started with the sandbox off stops here, before any window.
// The dialog waits until the app is ready: showErrorBox before that does not appear on Linux.
const sandboxOff = enforceSandbox({
  platform: process.platform,
  packaged: app.isPackaged,
  noSandboxSwitch: app.commandLine.hasSwitch('no-sandbox'),
  env: process.env,
  whenReady: () => app.whenReady(),
  log: (line) => process.stderr.write(`${line}\n`),
  showError: (title, message) => dialog.showErrorBox(title, message),
  exit: (code) => app.exit(code),
});
// Wayland does not keep the meeting bar above other windows. A packaged launch with a DISPLAY starts again under XWayland.
const x11 = x11RelaunchPlan({
  platform: process.platform,
  packaged: app.isPackaged,
  e2e: isE2eRun(process.env, app.isPackaged),
  argv: process.argv,
  env: process.env,
  execPath: process.execPath,
  realpath: realpathSync,
});
if (!switchRefused && !sandboxOff && x11.relaunch) {
  runX11Relaunch(x11, {
    env: process.env,
    spawn,
    relaunch: (options) => app.relaunch(options),
    exit: (code) => app.exit(code),
  });
}

// One copy only (the lock is per user-data folder). A second launch quits at once and starts nothing; the first comes forward.
// A link found on a second launch's arguments goes to the account service once it exists (Store build only; otherwise there is none).
setBarQuitting(isQuitting);
// A preparation a meeting paused does not go on when the app, or the Windows session, is ending. While Windows only asks,
// it waits: a meeting can end before the answer is known.
onQuitting(() => getNotes().quitting());
onSessionEndAsked(
  () => getNotes().sessionEndAsked(),
  () => getNotes().sessionStays(),
);
setDarwinHideApp({
  on: (_event, listener) => {
    // Electron 45's App types omit the macOS `hide` event. `app.hide()` still emits it.
    (app as unknown as { on: (event: 'hide', listener: () => void) => void }).on('hide', listener);
  },
});
let account: AccountService | null = null;
const primary =
  !switchRefused &&
  !sandboxOff &&
  !x11.relaunch &&
  claimSingleInstance(app, { showMain: () => showMainWindow(), overlay: getOverlay }, (link) => {
    void account?.acceptLink(link);
  });

// macOS delivers a link as an event, possibly before the app is ready: listen from here, and give it a receiver once the window is up.
const onOpenUrl = primary ? listenForOpenUrl(app, { flavourOn: accountAvailable(), platform: process.platform }) : null;

// The one place the account state reaches a page: the main window is told it changed and asks for the state again.
const onAccountChange = (): void => notifyAccountChanged();

/** What ends the meeting and the indexing and lets the main window close. It may run twice. */
const prepareToQuit = (): void => {
  markQuitting();
  getMeeting().stop();
  terminateAllIndexing();
};

// The paid Mac app updates itself (T40); in every other build this does nothing.
const updates = new MacUpdates({
  packaged: app.isPackaged,
  paid: accountAvailable(),
  platform: process.platform,
  url: BUILT_UPDATES_URL,
  inApplications: () => app.isInApplicationsFolder(),
  busy: () =>
    updateBlock({
      meetingActive,
      projectIds: () =>
        settings()
          .get()
          .projects.map((p) => p.id),
      indexing: isIndexing,
      building: (id) => getNotes().status(id).running,
    }),
  now: Date.now,
  timers: { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as NodeJS.Timeout) },
  quitForUpdate: prepareToQuit,
  changed: notifyUpdateChanged,
  log: (line) => console.log(line),
});

// The taskbar groups the windows under the product's icon only when the app has its own id; set it before any window is made.
if (primary) applyAppIdentity();

const pageNetwork = {
  pagesDir: join(__dirname, '../renderer'),
  development: !app.isPackaged,
  devUrl: app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL,
};
// Chromium's switches only count before the app is ready.
if (primary) refuseNameLookups(app.commandLine, pageNetwork);

// The end-to-end test build (never packaged) registers its fakes and adds Chromium's fake-audio switches, which only count before the app
// is ready, and hands back what the services use in place of the real thing; a normal run loads nothing and configures nothing.
if (primary) {
  const overrides = loadTestBuild({
    env: process.env,
    isPackaged: app.isPackaged,
    dir: __dirname,
    require: (p) => createRequire(__filename)(p) as TestBuild,
    exists: existsSync,
    registerLlmProvider,
    registerSttProvider,
    appendSwitch: (name) => app.commandLine.appendSwitch(name),
  });
  if (overrides) configureServices(overrides);
}

app
  .whenReady()
  .then(async () => {
    if (!primary) return;
    loadDevEnvFile(app.isPackaged);
    // Before any window: a page has no network.
    await sealPageSession(session.defaultSession, pageNetwork);
    await initSecrets();
    account = wireAccount({
      flavourOn: accountAvailable(),
      app,
      rt: { isPackaged: app.isPackaged, execPath: process.execPath, argv: process.argv },
      openExternal: (url) => {
        const stand = serviceOverrides().openExternal; // the end-to-end build's, never set in a real run
        return stand ? stand(url) : shell.openExternal(url);
      },
      fetch,
      now: Date.now,
      meetingActive,
      onChange: onAccountChange,
    });
    provideAccount(account);

    // Capture (display capture for loopback audio, and the microphone) is granted to two windows only: the bar, while a meeting listens, and the
    // hidden audio test window, while it exists (a check never runs during a meeting). The main window is never granted capture; its check for audio media answers yes (names of microphones only, T30). Nothing else is ever granted.
    const gate = captureGate(
      { allowed: (id) => getMeeting().isCaptureAllowed(id) },
      { allowed: (id) => audioTest().allowed(id) },
    );
    // Both also require one of our own pages: without the policy nothing is granted, so pass it explicitly.
    const pages = defaultSenderPolicy();
    installPermissionPolicy(session.defaultSession, gate, pages, {
      allowed: (id) => id !== null && id === mainWindowId(),
    });
    installDisplayMediaHandler(session.defaultSession, electronDisplayMedia(gate.allowed, pages));

    registerIpc(account, updates);
    // Before the window: its first question about updates must find the answer.
    updates.start();
    // A meeting ends whenever the overlay goes away or reloads: closed, crashed, or navigated. The overlay is created on demand.
    configureWindows({
      onOverlayGone: overlayGone,
      barWatch,
      collapseKey: { register: registerCollapseShortcut, unregister: unregisterCollapseShortcut },
    });
    // The app opens on the main window; the page itself decides between first-run setup and the home screen.
    // Preparation's libraries (the AI SDK, which is ESM-only, and the secret scan) load once the window's page has loaded, in the background, so the first
    // Prepare press does not wait for them. One line says whether they loaded in this build, packaged or not. No project data.
    openMainWindow(() => {
      void preloadPreparation().then((ok) =>
        console.log(`[startup] preparation libraries ${ok ? 'loaded' : 'not loaded'}`),
      );
      // A first start outside the Applications folder offers the move, as a sheet on the window.
      void updates
        .offerMove({
          show: (options) => {
            const parent = getMainWindow();
            return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
          },
          copyThere: () => existsSync(applicationsCopy(app.getPath('exe'))),
          move: (conflictHandler) => app.moveToApplicationsFolder({ conflictHandler }),
        })
        .catch(() => console.log('[updates] the offer to move did not work'));
    });
    registerShortcuts();
    // Handed on as a second launch with the link in its arguments, so it gets the same checks and brings the windows forward alike.
    onOpenUrl?.((link) => void app.emit('second-instance', {}, [link]));

    // Matching by meaning is an extra: warm the local model and the vectors of the active project's notes shortly after start (so start-up is not
    // slowed) and whenever the active project changes.
    let warmedFor = settings().get().activeProjectId;
    if (warmedFor !== null) setTimeout(() => warmSemantic(warmedFor), 2_000);
    if (warmedFor !== null) setTimeout(() => void lookups.warm(indexPathFor(warmedFor!), 'active'), 2_000);
    settings().subscribe((s) => {
      syncMainWindowTheme(s.appearance.theme);
      if (s.activeProjectId === warmedFor) return;
      warmedFor = s.activeProjectId;
      if (warmedFor !== null) warmSemantic(warmedFor);
      if (warmedFor !== null) void lookups.warm(indexPathFor(warmedFor), 'active');
    });
    // The theme "system" follows Windows.
    nativeTheme.on('updated', () => syncMainWindowTheme(settings().get().appearance.theme));
  })
  .catch((err: unknown) => onStartupFailure(err, () => app.quit()));

app.on('before-quit', prepareToQuit);

app.on('will-quit', () => {
  getMeeting().stop();
  terminateAllIndexing();
  unregisterShortcuts();
});

app.on('window-all-closed', () => {
  app.quit();
});
