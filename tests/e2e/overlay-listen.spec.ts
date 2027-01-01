// The meeting bar's speech sessions on the built app with the fake speech service and a generated tone (HOWDUNNIT_E2E=1).
// The microphone switch is on the before-you-start screen now; it is fixed when the meeting starts.
import { expect, test } from '@playwright/test';
import {
  agreeAndListen,
  bootMeetingApp,
  built,
  expectMeetingOver,
  openStartScreen,
  speakOneTurn,
  pressEnd,
} from './helpers';

function heardWithMicrophone(): string {
  const audio = process.platform === 'darwin' ? 'Mac audio' : 'PC audio';
  return `Your ${audio} and your microphone, to turn speech into text.`;
}

function heardWithoutMicrophone(): string {
  const audio = process.platform === 'darwin' ? 'Mac audio' : 'PC audio';
  return `Your ${audio}, to turn speech into text. Your microphone too, if you turn it on.`;
}

test.describe('meeting bar listening', () => {
  test.skip(!built && !process.env.CI, 'run `npm run build` first');
  test.beforeAll(() => {
    if (!built && process.env.CI) throw new Error('out/main/index.js is missing: run `npm run build` before test:e2e');
  });

  test('with the microphone on, two speech sessions open and turns are labelled You and Others', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('synthetic', 'howdunnit-mic-');
    try {
      await openStartScreen(main);
      await expect(main.getByTestId('meeting-microphone')).toHaveAttribute('aria-checked', 'false'); // the default
      await main.getByTestId('meeting-microphone').click();
      await expect(main.getByTestId('meeting-microphone')).toHaveAttribute('aria-checked', 'true');
      await expect(main.getByTestId('meeting-agree')).toBeEnabled(); // the words were read again for the new setting
      await expect(main.getByTestId('meeting-disclosure')).toContainText(heardWithMicrophone());
      expect((await main.evaluate(() => window.howdunnit.settingsGet())).meeting.microphone).toBe(true); // remembered
      const bar = await agreeAndListen(app, main);
      await expect(bar.getByTestId('mic-control')).toHaveAttribute('aria-label', 'Switch microphone off');
      // The fake device and the fake permission prompt (e2e mode only) let the bar open an audio-only microphone during a meeting.
      const live = await bar.evaluate(async () => {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        const state = s.getAudioTracks().map((t) => t.readyState);
        for (const t of s.getTracks()) t.stop();
        return state;
      });
      expect(live).toEqual(['live']);
      // The tone is the PC audio (first session); the microphone frames reach the second session.
      await speakOneTurn(bar, 'you');
      await bar.getByTestId('heard-expand').click(); // the one-line view shows only the latest turn
      const others = bar.locator('[data-testid="turn"][data-speaker="others"]');
      const you = bar.locator('[data-testid="turn"][data-speaker="you"]');
      await expect(others.first()).toContainText('Others:', { timeout: 30_000 });
      await expect(you.first()).toContainText('You:', { timeout: 30_000 });
      await expect(you.first()).toContainText('lease timeout');
      await pressEnd(bar);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('with the microphone off by default, one session carries PC audio until the bar switches it on', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('synthetic', 'howdunnit-nomic-');
    try {
      await openStartScreen(main);
      await expect(main.getByTestId('meeting-microphone')).toHaveAttribute('aria-checked', 'false');
      await expect(main.getByTestId('meeting-disclosure')).toContainText(heardWithoutMicrophone());
      expect((await main.evaluate(() => window.howdunnit.settingsGet())).meeting.microphone).toBe(false);
      const bar = await agreeAndListen(app, main);
      // The microphone is off, and its control is a live switch that can turn it on.
      await expect(bar.getByTestId('mic-control')).toBeEnabled();
      await expect(bar.getByTestId('mic-control')).toHaveAttribute('data-state', 'off');
      await expect(bar.getByTestId('mic-control')).toHaveAttribute('aria-label', 'Switch microphone on');
      await expect(bar.getByTestId('bar-menu')).toBeEnabled();
      await speakOneTurn(bar, 'you'); // no second session: these frames are dropped
      await expect(bar.locator('[data-testid="turn"][data-speaker="others"]').first()).toBeVisible({ timeout: 30_000 });
      await bar.getByTestId('heard-expand').click();
      // The tone's turn is the only kind of turn: a turn that never comes cannot be waited for, so this is checked once the others' turn is there.
      await expect(bar.locator('[data-testid="turn"][data-speaker="you"]')).toHaveCount(0);
      // Switched on from the bar in the middle of the meeting: a second session opens and the microphone is heard as You.
      await bar.getByTestId('mic-control').click();
      await expect(bar.getByTestId('mic-control')).toHaveAttribute('data-state', 'on');
      await expect
        .poll(() => main.evaluate(() => window.howdunnit.meetingStatus()))
        .toMatchObject({ micOn: true, microphone: true });
      await speakOneTurn(bar, 'you');
      await expect(bar.locator('[data-testid="turn"][data-speaker="you"]').first()).toContainText('You:', {
        timeout: 30_000,
      });
      // The setting is not changed by the bar's switch: the next meeting starts as the screen says.
      expect((await main.evaluate(() => window.howdunnit.settingsGet())).meeting.microphone).toBe(false);
      await pressEnd(bar);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('the typed Ask field is closed when a meeting starts and opens only on Ask', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent', 'howdunnit-ask-');
    try {
      await openStartScreen(main);
      const bar = await agreeAndListen(app, main);
      await expect(bar.getByTestId('ask-input')).toHaveCount(0); // closed when a meeting starts
      await expect(bar.getByTestId('ask-open')).toBeEnabled();
      await bar.getByTestId('ask-open').click();
      await expect(bar.getByTestId('ask-input')).toBeVisible();
      await pressEnd(bar);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      cleanup();
    }
  });
});
