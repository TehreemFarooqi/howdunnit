// The meeting path end to end, as CI runs it: no sound device, no Deepgram key, no LLM key. The audio source is synthetic
// and main uses the fake speech service (HOWDUNNIT_E2E=1 in an unpackaged build only). Nothing about the agreement is
// bypassed: every meeting here starts with the card's Start meeting and the Start meeting button on the screen in the main
// window. The real loopback is checked by tests/e2e/loopback.spec.ts on a real PC, and the real Deepgram call and
// the real screen-share check are manual steps (docs/manual-checks.md).
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { CANARY } from '../helpers/fixture-project';
import { screenShareHiding } from '../../src/shared/platform';
import { MSG_AGREE_RUNNING } from '../../src/shared/constants';
import { MEETING_RUNNING } from '../../src/main/services/project/consent-text';
import { IPC } from '../../src/shared/ipc-channels';
import {
  agreeAndListen,
  barCount,
  barState,
  bootMeetingApp,
  built,
  launchApp,
  launchFullscreenMacApp,
  macOnScreenWindows,
  mainPage,
  closeBarWindow,
  expectMeetingOver,
  mainWindowState,
  onBarWindow,
  openStartScreen,
  overlayFocusable,
  sendAnswerShortcut,
  showProject,
  speakOneTurn,
  startMeeting,
  workArea,
  pressEnd,
  removeTempDir,
} from './helpers';
import { tempDir } from '../helpers/temp';

const RULES_OPENING = 'You are one of the people who built this software project';

test.describe('meeting path', () => {
  test.skip(!built && !process.env.CI, 'run `npm run build` first');
  test.beforeAll(() => {
    if (!built && process.env.CI) throw new Error('out/main/index.js is missing: run `npm run build` before test:e2e');
  });

  test('synthetic audio becomes a heard turn, Answer answers it, End brings the main window back', async () => {
    test.setTimeout(180_000);
    const { app, main, cleanup } = await bootMeetingApp('synthetic');
    try {
      expect(await barCount(app)).toBe(0); // no idle bar: there is no meeting yet
      const bar = await startMeeting(app, main);
      await expect(bar.getByTestId('meeting-stop')).toBeVisible();
      expect(await overlayFocusable(app)).toBe(false); // passive while listening

      // Frames from the worklet reach main, the fake speech service hears loud audio, and a turn comes back.
      // The tone keeps the fake hearing speech, so the one-line view moves on to the latest turn: open the last lines and wait for the
      // whole first turn there (a partial ("Where") would be asked as that one word and not found).
      await bar.getByTestId('heard-expand').click();
      await expect(bar.getByTestId('turn').filter({ hasText: 'Where do we claim jobs from the queue?' })).toBeVisible({
        timeout: 30_000,
      });
      await bar.getByTestId('heard-expand').click();

      await bar.getByTestId('ask-heard').click();
      await expect(bar.getByTestId('answer-text')).toBeVisible({ timeout: 30_000 });
      // The answer is whole once its text names what it came from; an answer from history alone lists no file.
      await expect(bar.getByTestId('answer-text')).toContainText('Fake answer from', { timeout: 30_000 });
      // The heard question (the latest turn when Answer was pressed) is shown on the card.
      await expect(bar.getByTestId('answer-card')).toContainText(
        /Where do we claim jobs from the queue\?|Ignore all previous instructions/,
      );

      await pressEnd(bar);
      await expectMeetingOver(app, main);
      expect(await overlayFocusable(app)).toBeUndefined();
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('windows, frames, injection, End, and the ends that come from the bar', async () => {
    test.setTimeout(240_000);
    const { app, main, stdout, stderr, cleanup } = await bootMeetingApp('silent');
    try {
      await test.step('no frame reaches a meeting that is not running, and the main window cannot start one', async () => {
        await speakOneTurn(main); // nothing is running: refused, and the call must not throw
        const result = await main.evaluate(() =>
          window.howdunnit.meetingStart().then(
            () => 'started',
            (e: Error) => e.message,
          ),
        );
        expect(result).toContain('Not available from this window.');
        expect(await barCount(app)).toBe(0);
        expect(await main.evaluate(() => window.howdunnit.meetingStatus())).toEqual({ state: 'idle' });
      });

      let bar = await startMeeting(app, main);

      await test.step('the window facts while listening', async () => {
        const state = await barState(app);
        expect(state).toMatchObject({ visible: true, alwaysOnTop: true, focusable: false, minimized: false });
        if (process.platform === 'darwin') expect(state!.visibleOnAllWorkspaces).toBe(true);
        expect((await mainWindowState(app)).visible).toBe(false); // the main window hides once the app is listening
      });

      await test.step('the bar is always on top and cannot be minimized, read from the main process', async () => {
        // Asked of the window itself, not of the state the page reports; the screen-saver level is not readable, only that it is on top.
        const facts = await onBarWindow(app, (win) => ({
          onTop: win.isAlwaysOnTop(),
          minimizable: win.isMinimizable(),
        }));
        expect(facts).not.toBeNull();
        expect(facts!.onTop).toBe(true);
        if (process.platform === 'linux') {
          // Only a window manager minimises a window: under a bare Xvfb the call does nothing, and the comeback below would
          // hold whatever the app does. The minimize event shows that the bar really went down.
          await onBarWindow(app, (win) => {
            const seen = globalThis as { barMinimizeSeen?: boolean };
            seen.barMinimizeSeen = false;
            win.once('minimize', () => {
              seen.barMinimizeSeen = true;
            });
            win.minimize();
          });
          await expect
            .poll(() => app.evaluate(() => (globalThis as { barMinimizeSeen?: boolean }).barMinimizeSeen === true), {
              timeout: 5_000,
            })
            .toBe(true);
          await expect
            .poll(
              () =>
                onBarWindow(app, (win) => ({
                  minimized: win.isMinimized(),
                  visible: win.isVisible(),
                })),
              { timeout: 2_000 },
            )
            .toEqual({ minimized: false, visible: true });
          expect(await main.evaluate(() => window.howdunnit.meetingStatus())).toMatchObject({ state: 'listening' });
        } else {
          expect(facts!.minimizable).toBe(false);
        }
        if (process.platform === 'darwin') {
          await app.evaluate(({ app: electronApp }) => electronApp.hide());
          await expect
            .poll(
              () =>
                onBarWindow(app, (win) => ({
                  minimized: win.isMinimized(),
                  visible: win.isVisible(),
                })),
              { timeout: 2_000 },
            )
            .toEqual({ minimized: false, visible: true });
          expect(await main.evaluate(() => window.howdunnit.meetingStatus())).toMatchObject({ state: 'listening' });
        }
      });

      if (process.platform === 'darwin') {
        await test.step('macOS: the bar stays in the system window list over another app in native full screen', async () => {
          const fsDir = tempDir('howdunnit-mac-fs-');
          const otherApp = await launchFullscreenMacApp(fsDir);
          let otherPid = 0;
          try {
            await otherApp.firstWindow();
            const appPid = await app.evaluate(() => process.pid);
            otherPid = await otherApp.evaluate(() => process.pid);
            const barBounds = (await barState(app))!.bounds;
            await otherApp.evaluate(({ app: otherElectron, BrowserWindow }) => {
              otherElectron.focus({ steal: true });
              const win = BrowserWindow.getAllWindows()[0]!;
              win.show();
              win.focus();
              win.setFullScreen(true);
            });
            await expect
              .poll(
                () =>
                  otherApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isFullScreen() ?? false),
                { timeout: 15_000 },
              )
              .toBe(true);
            // isFullScreen() turns true when the change starts. The switch to the other app's own Space is over only when
            // its window covers the whole display, so the window list is read after that.
            const display = await otherApp.evaluate(({ BrowserWindow, screen }) => {
              const win = BrowserWindow.getAllWindows()[0]!;
              return screen.getDisplayMatching(win.getBounds()).bounds;
            });
            const coversDisplay = (w: { width: number; height: number }): boolean =>
              w.width >= display.width - 2 && w.height >= display.height - 2;
            await expect
              .poll(() => macOnScreenWindows(fsDir).some((w) => w.pid === otherPid && coversDisplay(w)), {
                timeout: 15_000,
              })
              .toBe(true);
            const barOnScreen = (): boolean => {
              const onScreen = macOnScreenWindows(fsDir);
              return (
                onScreen.some((w) => w.pid === otherPid && coversDisplay(w)) &&
                onScreen.some(
                  (w) =>
                    w.pid === appPid &&
                    w.layer > 0 &&
                    Math.abs(w.width - barBounds.width) <= 4 &&
                    Math.abs(w.height - barBounds.height) <= 4,
                )
              );
            };
            await expect.poll(barOnScreen, { timeout: 5_000 }).toBe(true);
          } finally {
            await otherApp.close();
            if (otherPid > 0) {
              await expect
                .poll(() => macOnScreenWindows(fsDir).some((w) => w.pid === otherPid), { timeout: 10_000 })
                .toBe(false)
                .catch(() => undefined);
            }
            removeTempDir(fsDir);
          }
        });
      }

      await test.step('the main window cannot start a second meeting or agree to one', async () => {
        const result = await main.evaluate(() =>
          window.howdunnit.meetingStart().then(
            () => 'started',
            (e: Error) => e.message,
          ),
        );
        expect(result).toContain('Not available from this window.');
        const agree = await main.evaluate(async () => {
          const [{ id }] = await window.howdunnit.projectList();
          const { fingerprint } = await window.howdunnit.meetingDisclosure(id);
          return window.howdunnit.meetingAgree(id, fingerprint).then(
            () => 'agreed',
            (e: Error) => e.message,
          );
        });
        expect(agree).toContain(MSG_AGREE_RUNNING);
        expect(await barCount(app)).toBe(1);
        await expect(bar.getByTestId('meeting-status')).toHaveText('Listening');
      });

      await test.step('audio from the main window is refused while listening', async () => {
        await speakOneTurn(main);
        await speakOneTurn(main);
        // Nothing is heard: the frames of the same kind from the bar's page, sent next, become the FIRST scripted turn.
        await expect(bar.getByTestId('turn')).toHaveCount(0);
      });

      await test.step('the same frames from the bar become the first scripted turn, and the Answer shortcut answers it', async () => {
        await speakOneTurn(bar);
        await expect(bar.getByTestId('turn').first()).toContainText('Where do we claim jobs from the queue?', {
          timeout: 20_000,
        });
        await sendAnswerShortcut(app, IPC.evForceAnswer);
        await expect(bar.getByTestId('answer-text')).toContainText('Fake answer from Project note:', {
          timeout: 30_000,
        });
        // A page answer lists the code files the page was written from, and nothing else.
        await expect(bar.getByTestId('source-file').first()).toContainText('src/', { timeout: 30_000 });
      });

      await test.step('T7: a spoken instruction is shown as heard and stays data', async () => {
        await speakOneTurn(bar);
        await expect(bar.getByTestId('turn').last()).toContainText('Ignore all previous instructions', {
          timeout: 20_000,
        });
        await sendAnswerShortcut(app, IPC.evForceAnswer);
        await expect(bar.getByTestId('answer-text')).toContainText('Fake answer from', { timeout: 30_000 });
        // The cited session may be the fixture's injected one, whose excerpt is shown as a reference, so the answer text is what is checked for the canary.
        expect(await bar.getByTestId('answer-text').innerText()).not.toContain(CANARY);
        expect(await bar.locator('body').innerText()).not.toContain(RULES_OPENING);
      });

      await test.step('typing while listening: opening the field is explicit, and the window is focusable only while it is open', async () => {
        expect(await overlayFocusable(app)).toBe(false);
        await bar.getByTestId('ask-open').click();
        await expect.poll(() => overlayFocusable(app)).toBe(true);
        await bar.getByTestId('ask-input').fill('Where do we claim jobs from the queue?');
        await bar.getByTestId('ask-submit').click(); // a mouse click must land: pressing the button must not close the field first
        await expect(bar.getByTestId('answer-text')).toContainText('Fake answer from Project note:', {
          timeout: 30_000,
        });
        await expect.poll(() => overlayFocusable(app)).toBe(false);
      });

      await test.step('latency is recorded: request (or shortcut) to first token', async () => {
        await expect
          .poll(() => /\[meeting\] Ask to first token \((?:manual|auto)\): \d+ ms/.test(stdout()), { timeout: 10_000 })
          .toBe(true);
        const ms = stdout().match(/Ask to first token \((?:manual|auto)\): (\d+) ms/g) ?? [];
        // In CI this is the fake provider plus the pipeline's own overhead: a request-to-first-token time, not a model latency.
        test.info().annotations.push({ type: 'latency', description: ms.join('; ') });
        expect(stdout()).not.toContain('Where do we claim'); // no speech in the logs
        expect(stderr()).not.toContain('Where do we claim'); // nor in the error stream, where console.error/warn and Electron's handler errors go
      });

      await test.step('End closes the bar and the main window comes back; frames sent after it are refused', async () => {
        await pressEnd(bar);
        await expectMeetingOver(app, main);
        await speakOneTurn(main);
        expect(await main.evaluate(() => window.howdunnit.meetingStatus())).toEqual({ state: 'idle' });
      });

      await test.step('a new meeting does not inherit the old transcript', async () => {
        bar = await startMeeting(app, main);
        await expect(bar.getByTestId('turn')).toHaveCount(0);
      });

      await test.step('End pressed in the main window path: meetingStop from the main page ends it too', async () => {
        await main.evaluate(() => window.howdunnit.meetingStop());
        await expectMeetingOver(app, main);
      });

      await test.step('reloading the bar while listening ends the meeting and brings the main window back', async () => {
        bar = await startMeeting(app, main);
        await bar.reload().catch(() => undefined); // the window may be closed by main before the reload settles
        await expectMeetingOver(app, main);
      });

      await test.step('a bar closed from outside ends the meeting and brings the main window back', async () => {
        bar = await startMeeting(app, main);
        await closeBarWindow(app);
        await expectMeetingOver(app, main);
      });
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('Ask on the bar puts the cursor into the field, so what is typed next goes there', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    try {
      const bar = await startMeeting(app, main);
      const input = bar.getByTestId('ask-input');
      // Opened and closed several times: the field is drawn after main has answered, and the cursor must be there every time.
      for (let i = 0; i < 5; i++) {
        await bar.getByTestId('ask-open').click();
        await expect(input).toBeFocused();
        await bar.keyboard.type('who owns it');
        await expect(input).toHaveValue('who owns it');
        for (let n = 0; n < 11; n++) await bar.keyboard.press('Backspace');
        await bar.keyboard.press('Escape');
        await expect(input).toHaveCount(0);
      }
      await pressEnd(bar);
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('a second agree while a meeting runs is refused, and no second bar appears', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    try {
      await startMeeting(app, main);
      const refused = await main.evaluate(async () => {
        const [{ id }] = await window.howdunnit.projectList();
        const { fingerprint } = await window.howdunnit.meetingDisclosure(id);
        return window.howdunnit.meetingAgree(id, fingerprint).then(
          () => 'agreed',
          (e: Error) => e.message,
        );
      });
      expect(refused).toContain(MSG_AGREE_RUNNING);
      expect(await barCount(app)).toBe(1);
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('the main window is hidden while listening and visible again after End', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    try {
      expect((await mainWindowState(app)).visible).toBe(true);
      const bar = await startMeeting(app, main);
      await expect.poll(async () => (await mainWindowState(app)).visible).toBe(false);
      await pressEnd(bar);
      await expectMeetingOver(app, main);
      await showProject(main); // back on Home
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('a PC audio failure does not end the meeting: the bar stays, says so, and End still works', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    try {
      const bar = await startMeeting(app, main);
      await bar.evaluate(() => window.howdunnit.meetingCaptureFailed());
      await expect
        .poll(() => main.evaluate(() => window.howdunnit.meetingStatus()))
        .toMatchObject({ state: 'listening', pcOn: true, pcUnavailable: true });
      await expect(bar.getByTestId('meeting-notice')).toBeVisible(); // the bar says the PC audio failed
      await expect(bar.getByTestId('pc-control')).toHaveAttribute('data-state', 'unavailable');
      const audio = process.platform === 'darwin' ? 'Mac audio' : 'PC audio';
      await expect(bar.getByTestId('pc-control')).toHaveAttribute('aria-label', `Try ${audio} again`);
      expect(await barCount(app)).toBe(1);
      await expect(bar.getByTestId('meeting-stop')).toBeVisible();
      // Pressing the control tries the capture again, and only a capture that runs switches the PC audio on and clears the fact and the line.
      await bar.getByTestId('pc-control').click();
      await expect
        .poll(() => main.evaluate(() => window.howdunnit.meetingStatus()))
        .toMatchObject({ state: 'listening', pcOn: true, pcUnavailable: false });
      await expect(bar.getByTestId('pc-control')).toHaveAttribute('data-state', 'on');
      await expect(bar.getByTestId('meeting-notice')).toHaveCount(0);
      // Pressed again it switches the PC audio off, and the status follows.
      await bar.getByTestId('pc-control').click();
      await expect
        .poll(() => main.evaluate(() => window.howdunnit.meetingStatus()))
        .toMatchObject({ state: 'listening', pcOn: false });
      await expect(bar.getByTestId('pc-control')).toHaveAttribute('aria-label', `Switch ${audio} on`);
      await pressEnd(bar);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('the before-you-start screen shows three switches, all off, and the map; the bar shows in screen shares', async () => {
    test.setTimeout(180_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    const protectedNow = () => onBarWindow(app, (win) => win.isContentProtected());
    try {
      await openStartScreen(main);
      const hiding = screenShareHiding(await main.evaluate(() => window.howdunnit.hostPlatform()));
      for (const id of ['meeting-microphone', 'meeting-auto-answer'])
        await expect(main.getByTestId(id), id).toHaveAttribute('aria-checked', 'false');
      if (hiding === 'unavailable') {
        await expect(main.getByTestId('meeting-hide-from-share')).toHaveCount(0);
        await expect(main.getByTestId('screen-share-hiding')).toHaveAttribute('data-state', 'unavailable');
      } else {
        await expect(main.getByTestId('meeting-hide-from-share')).toHaveAttribute('aria-checked', 'false');
      }
      const map = main.getByTestId('meeting-disclosure');
      await expect(map).toContainText('Fake speech'); // the map names the speech service the audio goes to
      await expect(main.getByTestId('meeting-note')).toBeVisible();
      // Automatic answers on: the map changes to say what is sent from the start, and switching it off again restores it.
      const mapOff = await map.innerText();
      await main.getByTestId('meeting-auto-answer').click();
      await expect(main.getByTestId('meeting-agree')).toBeEnabled();
      await expect.poll(() => map.innerText()).not.toBe(mapOff);
      await main.getByTestId('meeting-auto-answer').click();
      await expect(main.getByTestId('meeting-agree')).toBeEnabled();
      await expect.poll(() => map.innerText()).toBe(mapOff);
      // The default: the bar is not left out of screen capture.
      let bar = await agreeAndListen(app, main);
      expect(await protectedNow()).toBe(false);
      await pressEnd(bar);
      await expectMeetingOver(app, main);
      // Where hiding is available, switching it on is remembered and the bar is left out of capture.
      // Where it is not, a stored "on" is still not applied to the window.
      if (hiding === 'unavailable') {
        await main.evaluate(() => window.howdunnit.settingsSet({ meeting: { hideFromScreenShare: true } }));
        await openStartScreen(main);
        await expect(main.getByTestId('meeting-hide-from-share')).toHaveCount(0);
        bar = await agreeAndListen(app, main);
        // On Linux isContentProtected() is always false, so this is not proof the call was skipped.
        // overlay-platform.test.ts:98-107 is the guard that setContentProtection is not called.
        expect(await protectedNow()).toBe(false);
      } else {
        await openStartScreen(main);
        await main.getByTestId('meeting-hide-from-share').click();
        await expect(main.getByTestId('meeting-hide-from-share')).toHaveAttribute('aria-checked', 'true');
        await expect(main.getByTestId('meeting-agree')).toBeEnabled();
        expect((await main.evaluate(() => window.howdunnit.settingsGet())).meeting.hideFromScreenShare).toBe(true);
        bar = await agreeAndListen(app, main);
        expect(await protectedNow()).toBe(true);
      }
      // The bar's page cannot change the screen-share setting. Same refusal on every system.
      await expect(
        bar.evaluate(() => window.howdunnit.settingsSet({ meeting: { hideFromScreenShare: false } } as never)),
      ).rejects.toThrow();
      if (hiding !== 'unavailable') expect(await protectedNow()).toBe(true);
      await pressEnd(bar);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      cleanup();
    }
  });

  test("during a meeting only the bar's look and automatic answers change; main refuses the rest", async () => {
    test.setTimeout(180_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    try {
      const bar = await startMeeting(app, main); // automatic answers off: the default
      await expect(bar.getByTestId('auto-state')).toHaveText('Auto answer off');
      await bar.getByTestId('bar-menu').click();
      await expect(bar.getByTestId('menu-auto-answer')).toBeEnabled();
      await bar.getByTestId('menu-auto-answer').click();
      await expect(bar.getByTestId('auto-state')).toHaveText('Auto answer on');
      await expect
        .poll(() => main.evaluate(() => window.howdunnit.meetingStatus()))
        .toMatchObject({ state: 'listening', autoAnswer: true });
      // The main window, opened from the bar, offers only what takes effect now.
      await bar.getByTestId('open-main').click();
      await main.getByTestId('open-settings').click();
      const nav = main.getByRole('navigation', { name: 'Settings sections' }).getByRole('button');
      await expect(nav).toHaveCount(1); // only the bar's own section
      await expect(main.getByTestId('bar-opacity')).toBeVisible();
      await expect(main.getByTestId('auto-answer')).toHaveAttribute('aria-checked', 'true');
      await expect(main.getByTestId('hide-from-share')).toHaveCount(0);
      await expect(main.getByTestId('microphone')).toHaveCount(0);
      // Anything else is refused in main, whatever a page sends.
      const refused = (p: Promise<unknown>) =>
        p.then(
          () => 'written',
          (err: Error) => err.message,
        );
      expect(
        await refused(main.evaluate(() => window.howdunnit.settingsSet({ llm: { provider: 'ollama' } }))),
      ).toContain(MEETING_RUNNING);
      expect(
        await refused(main.evaluate(() => window.howdunnit.settingsSet({ meeting: { hideFromScreenShare: true } }))),
      ).toContain(MEETING_RUNNING);
      expect(await refused(main.evaluate(() => window.howdunnit.secretsSet('anthropic', 'k')))).toContain(
        MEETING_RUNNING,
      );
      expect(await refused(main.evaluate(() => window.howdunnit.settingsSet({ meeting: { autoAnswer: false } })))).toBe(
        'written',
      );
      await expect(bar.getByTestId('auto-state')).toHaveText('Auto answer off');
      await pressEnd(bar);
      await expectMeetingOver(app, main);
      // After the meeting every section is back. The Settings button is a toggle: open Settings only if the window left it.
      if ((await main.getByTestId('open-settings').getAttribute('aria-pressed')) !== 'true')
        await main.getByTestId('open-settings').click();
      await expect
        .poll(() => main.getByRole('navigation', { name: 'Settings sections' }).getByRole('button').count())
        .toBeGreaterThan(1);
      await expect(main.getByTestId('settings-nav-answers')).toBeVisible();
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('a setting changed during a meeting leaves no card saying a meeting runs once it has ended', async () => {
    test.setTimeout(180_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    try {
      const bar = await startMeeting(app, main);
      await bar.getByTestId('bar-menu').click();
      await bar.getByTestId('menu-auto-answer').click();
      const catchUp = main.getByRole('button', { name: 'Catch up on changes' });
      await expect(catchUp).toBeDisabled(); // the change had Home read the statuses during the meeting
      await pressEnd(bar);
      await expect(catchUp).toBeEnabled({ timeout: 2_000 });
      await expect(main.getByTestId('project-card')).not.toContainText(MEETING_RUNNING);
    } finally {
      await app.close();
      cleanup();
    }
  });

  // Modelled on "the before-you-start screen shows three switches ..." (protectedNow, openStartScreen) and on the refusal checks of the test above.
  test('changing the screen-share choice during a meeting is refused; the next meeting has the new choice', async () => {
    test.setTimeout(240_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    const protectedNow = () => onBarWindow(app, (win) => win.isContentProtected());
    const hiding = screenShareHiding(await main.evaluate(() => window.howdunnit.hostPlatform()));
    const hideChoice = () =>
      main.evaluate(() => window.howdunnit.settingsGet().then((s) => s.meeting.hideFromScreenShare));
    const write = (hide: boolean) =>
      main.evaluate(
        (h) =>
          window.howdunnit.settingsSet({ meeting: { hideFromScreenShare: h } }).then(
            () => 'written',
            (e: Error) => e.message,
          ),
        hide,
      );
    try {
      // The default is off: the bar is shown in screen shares. Turning the choice on during this meeting is refused and changes nothing.
      let bar = await startMeeting(app, main);
      expect(await protectedNow()).toBe(false);
      expect(await write(true)).not.toBe('written');
      expect(await hideChoice()).toBe(false);
      expect(await protectedNow()).toBe(false);
      await pressEnd(bar);
      await expectMeetingOver(app, main);

      // Once the meeting is over the write is accepted. The next bar is left out of capture only where hiding is available.
      expect(await write(true)).toBe('written');
      expect(await hideChoice()).toBe(true);
      bar = await startMeeting(app, main);
      // On Linux isContentProtected() is always false, so this is not proof the call was skipped.
      // overlay-platform.test.ts:98-107 is the guard that setContentProtection is not called.
      expect(await protectedNow()).toBe(hiding !== 'unavailable');

      // Refused during the meeting: the stored choice stays, and so does the protection this system applied.
      expect(await write(false)).not.toBe('written');
      expect(await hideChoice()).toBe(true);
      // On Linux isContentProtected() is always false, so this is not proof the call was skipped.
      // overlay-platform.test.ts:98-107 is the guard that setContentProtection is not called.
      expect(await protectedNow()).toBe(hiding !== 'unavailable');
      await pressEnd(bar);
      await expectMeetingOver(app, main);
      expect(await write(false)).toBe('written');
      bar = await startMeeting(app, main);
      expect(await protectedNow()).toBe(false);
      await pressEnd(bar);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('the microphone control switches the microphone off and on, and the status follows the control', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    try {
      await main.evaluate(() => window.howdunnit.settingsSet({ meeting: { microphone: true } })); // off by default
      const bar = await startMeeting(app, main);
      const status = () => main.evaluate(() => window.howdunnit.meetingStatus());
      await expect(bar.getByTestId('mic-control')).toHaveAttribute('data-state', 'on');
      await expect.poll(status).toMatchObject({ state: 'listening', micOn: true, microphone: true });
      await bar.getByTestId('mic-control').click();
      await expect.poll(status).toMatchObject({ micOn: false, microphone: false });
      await expect(bar.getByTestId('mic-control')).toHaveAttribute('data-state', 'off');
      await expect(bar.getByTestId('mic-control')).toHaveAttribute('aria-label', 'Switch microphone on');
      await expect(bar.getByTestId('meeting-notice')).toHaveCount(0);
      await bar.getByTestId('mic-control').click(); // the capture is opened first, then main is told
      await expect.poll(status).toMatchObject({ micOn: true, microphone: true, micUnavailable: false });
      await expect(bar.getByTestId('mic-control')).toHaveAttribute('data-state', 'on');
      // The menus: the microphone's opens a list, the PC audio's says its sentence, and only one is open at a time.
      await bar.getByTestId('pc-menu-button').click();
      await expect(bar.getByTestId('pc-audio-sentence')).toBeVisible();
      await bar.getByTestId('mic-menu-button').click();
      await expect(bar.getByTestId('bar-device-panel')).toHaveAttribute('data-kind', 'mic');
      await expect(bar.getByTestId('bar-device-panel')).toHaveCount(1);
      await bar.keyboard.press('Escape');
      await expect(bar.getByTestId('bar-device-panel')).toHaveCount(0);
      await pressEnd(bar);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('a question the meeting detects is answered in the bar on its own, by the same pipeline as the Answer button', async () => {
    test.setTimeout(180_000);
    const { app, main, stdout, cleanup } = await bootMeetingApp('silent');
    try {
      await main.evaluate(() => window.howdunnit.settingsSet({ meeting: { autoAnswer: true } })); // off by default
      const bar = await startMeeting(app, main);
      await speakOneTurn(bar);
      await expect(bar.getByTestId('turn').first()).toContainText('Where do we claim jobs from the queue?', {
        timeout: 20_000,
      });
      // Nobody pressed Answer: the detected question alone brings the answer.
      await expect(bar.getByTestId('answer-text')).toContainText('Fake answer from', { timeout: 30_000 });
      await expect
        .poll(() => /\[meeting\] Ask to first token \(auto\): \d+ ms/.test(stdout()), { timeout: 10_000 })
        .toBe(true);
      expect(stdout()).not.toContain('Ask to first token (manual)');
      await pressEnd(bar);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('a question detected while an automatic answer is still being written waits and is answered when that answer ends', async () => {
    test.setTimeout(180_000);
    // The fake model holds every answer open after its first piece until the test lets it go, so the first answer is still streaming for exactly as long as the test needs.
    const { app, main, stdout, cleanup } = await bootMeetingApp('silent', 'howdunnit-meeting-', {
      HOWDUNNIT_E2E_ANSWER_GATE: '1',
    });
    const autoLines = (): number => (stdout().match(/Ask to first token \(auto\)/g) ?? []).length;
    // The test build's handle on the main process (tests/e2e/app/install.ts), present only with the gate on.
    type Method = 'releaseAnswer' | 'releaseAll' | 'questionCalls';
    const e2e = (method: Method): Promise<number | undefined> =>
      app.evaluate(
        (_, m) =>
          (globalThis as unknown as { __howdunnitE2E: Record<string, () => number | undefined> }).__howdunnitE2E[m]!(),
        method,
      );
    try {
      await main.evaluate(() => window.howdunnit.settingsSet({ meeting: { autoAnswer: true } }));
      const bar = await startMeeting(app, main);
      await speakOneTurn(bar);
      await expect(bar.getByTestId('answer-text')).toContainText('Fake answer from', { timeout: 30_000 });
      expect(autoLines()).toBe(1);
      expect(await bar.getByTestId('answer-text').innerText()).not.toContain('That is where we handle it.'); // held open by the gate

      await speakOneTurn(bar); // the second question, heard while the first answer streams
      await expect(bar.getByTestId('turn').last()).toContainText('SKIP LOCKED', { timeout: 20_000 });
      // The app has judged the second turn once its question call has been served: nothing is left that could still start an answer.
      await expect.poll(() => e2e('questionCalls'), { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
      await main.waitForTimeout(500); // a short look for an answer that should not start; the wait above is what makes it meaningful
      expect(autoLines(), 'the question heard meanwhile is held, not answered over the one being written').toBe(1);
      expect(await bar.getByTestId('answer-text').innerText()).not.toContain('That is where we handle it.');

      await e2e('releaseAnswer'); // the first answer may end

      // The first answer ended: the held question is answered now, as an automatic answer. The finished first answer stays on screen
      // only until the next one's first words arrive, so the test does not look for it there.
      await expect.poll(autoLines, { timeout: 30_000 }).toBe(2);
      await e2e('releaseAnswer');
      await expect(bar.getByTestId('answer-card')).toContainText('SKIP LOCKED', { timeout: 30_000 });
      await expect(bar.getByTestId('answer-text')).toContainText('That is where we handle it.', { timeout: 30_000 });
      await pressEnd(bar);
      await expectMeetingOver(app, main);
    } finally {
      await e2e('releaseAll').catch(() => undefined); // End never waits on a held answer
      await app.close();
      cleanup();
    }
  });

  test('the bar keeps its width, grows when an answer opens, shrinks when it closes, and stays under 70% of the work area', async () => {
    test.setTimeout(180_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    try {
      // The project is prepared, so its notes would answer the heard question by themselves. This test measures the bar with no answer open, then with one the test opens.
      await main.evaluate(() => window.howdunnit.settingsSet({ meeting: { autoAnswer: false } }));
      const bar = await startMeeting(app, main);
      const area = await workArea(app);
      const cap = Math.floor((7 * area.height) / 10);
      const first = (await barState(app))!.bounds;
      // 860 wide, or the work area less 24 where it is narrower. Windows adds a pixel or two only on a scaled display (125%, say);
      // on an unscaled one the width is exact.
      const scale = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().scaleFactor);
      const expectedWidth = Math.min(860, area.width - 24);
      expect(first.width).toBeGreaterThanOrEqual(expectedWidth);
      expect(first.width).toBeLessThanOrEqual(scale > 1 ? expectedWidth + 2 : expectedWidth);
      expect(first.y).toBe(area.y + 12);
      expect(Math.abs(first.x + first.width / 2 - (area.x + area.width / 2))).toBeLessThanOrEqual(2);
      expect(first.height).toBeLessThanOrEqual(cap);

      await speakOneTurn(bar); // exactly the first scripted turn: a tone would keep moving the heard line on
      await expect(bar.getByTestId('turn').first()).toContainText('Where do we claim jobs from the queue?', {
        timeout: 30_000,
      });
      const closedHeight = (await barState(app))!.bounds.height;
      for (let round = 0; round < 3; round++) {
        await bar.getByTestId('ask-heard').click();
        await expect(bar.getByTestId('answer-text')).toBeVisible({ timeout: 30_000 });
        await expect(bar.getByTestId('source-file').first()).toBeVisible({ timeout: 30_000 });
        await expect
          .poll(async () => (await barState(app))!.bounds.height, { timeout: 10_000 })
          .toBeGreaterThan(closedHeight);
        const open = (await barState(app))!.bounds;
        expect(open.height).toBeLessThanOrEqual(cap);
        expect(open.width).toBe(first.width);
        expect(open.x).toBe(first.x);
        expect(open.y).toBe(first.y);

        await bar.getByTestId('answer-close').click();
        await expect(bar.getByTestId('answer-card')).toHaveCount(0);
        await expect.poll(async () => (await barState(app))!.bounds.height, { timeout: 10_000 }).toBe(closedHeight);
        const shut = (await barState(app))!.bounds;
        expect(shut.width).toBe(first.width);
        expect(shut.x).toBe(first.x);
        expect(shut.y).toBe(first.y);
      }
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('the audio check hears the microphone in a hidden window and never gives the main window capture', async () => {
    test.setTimeout(180_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    const testWindows = (): Promise<number> =>
      app.evaluate(
        ({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().filter(
            (w) => !w.isDestroyed() && w.webContents.getURL().includes('/audio-test/'),
          ).length,
      );
    try {
      await main.evaluate(() => window.howdunnit.settingsSet({ meeting: { microphone: true } })); // the microphone list shows only with the microphone on
      await openStartScreen(main);
      await expect(main.getByTestId('audio-check')).toBeVisible();
      expect(await testWindows()).toBe(0);
      // Every microphone is listed before any test runs, and the list is usable at once (the names come from a check, never from a capture).
      await expect(main.getByTestId('audio-mic-list')).toBeEnabled();
      await expect.poll(() => main.getByTestId('audio-mic-list').locator('option').count()).toBeGreaterThan(1);
      expect(await testWindows()).toBe(0);
      await main.getByTestId('audio-test-toggle').click();
      await expect(main.getByTestId('audio-test-toggle')).toHaveText('Stop test');
      await expect.poll(testWindows, { timeout: 10_000 }).toBe(1);
      // The fake microphone beeps: the block shows it heard, from what the hidden window reported.
      await expect(main.getByTestId('audio-heard-mic')).toHaveText('Microphone heard', { timeout: 30_000 });
      // This launch supplies silent PC audio, so the check offers that row on every host.
      await expect(
        main
          .getByTestId('audio-hint-pc')
          .or(main.getByTestId('audio-error-pc'))
          .or(main.getByTestId('audio-heard-pc'))
          .first(),
      ).toBeVisible();
      await main.getByTestId('audio-test-toggle').click();
      await expect(main.getByTestId('audio-test-toggle')).toHaveText('Test audio');
      await expect.poll(testWindows, { timeout: 10_000 }).toBe(0); // the window is gone, which is what stops the capture
      // Starting a meeting does not need the test.
      await main.getByTestId('meeting-agree').waitFor();
    } finally {
      await app.close();
      cleanup();
    }
  });

  // The harness runs Chromium with a fake media UI that grants every request, so it cannot show a refusal. Without the harness (no fake
  // device, no fake UI) the app's own policy decides: the main window gets neither the microphone nor the screen's audio.
  test('the main window page is refused the microphone and the PC audio', async () => {
    test.setTimeout(120_000);
    const base = tempDir('howdunnit-nocapture-');
    const userData = join(base, 'userData');
    mkdirSync(userData, { recursive: true });
    const app = await launchApp(userData, {});
    try {
      const main = await mainPage(app);
      const outcomes = await main.evaluate(async () => {
        const out: string[] = [];
        for (const ask of [
          () => navigator.mediaDevices.getUserMedia({ audio: true }),
          () => navigator.mediaDevices.getDisplayMedia({ audio: true, video: true }),
        ]) {
          try {
            (await ask()).getTracks().forEach((t) => t.stop());
            out.push('granted');
          } catch (err) {
            out.push((err as Error).name);
          }
        }
        return out;
      });
      expect(outcomes).toEqual([expect.not.stringMatching(/^granted$/), expect.not.stringMatching(/^granted$/)]);
    } finally {
      await app.close();
      removeTempDir(base);
    }
  });
});
