// The pause after silence on the built app: the fake speech service hears the generated tone for two turns and then nothing, and the
// test build names a pause of seconds instead of the app's 15 minutes (HOWDUNNIT_E2E=1, an unpackaged build only).
import { expect, test, type Page } from '@playwright/test';
import { MSG_PAUSED_TOO_LONG } from '../../src/main/services/meeting/meeting-silence';
import { pausedLine } from '../../src/renderer/overlay/status';
import { bootMeetingApp, built, expectMeetingOver, pressEnd, startMeeting } from './helpers';

/** Keeps every track the bar's page opens, so the test can see that the capture really stopped. */
const watchTracks = (bar: Page): Promise<void> =>
  bar.evaluate(() => {
    const opened: MediaStreamTrack[] = [];
    (window as unknown as { tracks: MediaStreamTrack[] }).tracks = opened;
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await real(constraints);
      opened.push(...stream.getTracks());
      return stream;
    };
  });
const trackStates = (bar: Page): Promise<string[]> =>
  bar.evaluate(() => (window as unknown as { tracks: MediaStreamTrack[] }).tracks.map((t) => t.readyState));

test.describe('a meeting nobody speaks in', () => {
  test.skip(!built && !process.env.CI, 'run `npm run build` first');
  test.beforeAll(() => {
    if (!built && process.env.CI) throw new Error('out/main/index.js is missing: run `npm run build` before test:e2e');
  });

  test('stops capturing, says so, still answers what is typed, and goes on at a press', async () => {
    test.setTimeout(180_000);
    const { app, main, cleanup } = await bootMeetingApp('synthetic', 'howdunnit-pause-', {
      HOWDUNNIT_E2E_PAUSE_MS: '8000',
      HOWDUNNIT_E2E_PAUSE_NO_MIC_MS: '60000',
      HOWDUNNIT_E2E_PAUSE_END_MS: '600000',
    });
    try {
      const bar = await startMeeting(app, main);
      const status = (): Promise<unknown> => main.evaluate(() => window.howdunnit.meetingStatus());
      const announced = bar.getByRole('status').filter({ hasText: pausedLine(15) });
      const goOn = bar.getByRole('button', { name: 'Go on listening' });
      await watchTracks(bar);
      await bar.getByTestId('mic-control').click();
      await expect.poll(() => trackStates(bar)).toEqual(['live']);
      await expect(goOn).toHaveCount(0);
      await expect(announced).toHaveCount(0);
      await bar.getByTestId('bar-collapse').click();
      await expect(bar.getByTestId('bar-tile')).toBeVisible();

      await test.step('at the limit the bar comes back, says why once, and the microphone is let go', async () => {
        await expect(goOn).toBeVisible({ timeout: 30_000 });
        await expect(announced).toHaveCount(1);
        await expect(bar.getByTestId('meeting-status')).toHaveText('Paused');
        await expect.poll(() => trackStates(bar)).toEqual(['ended']);
        await expect(bar.getByTestId('mic-control')).toHaveAttribute('data-state', 'off');
        await expect(bar.getByTestId('pc-control')).toHaveAttribute('data-state', 'off');
        expect(await status()).toMatchObject({ state: 'listening', paused: { sources: ['pc', 'mic'], minutes: 15 } });
      });

      await test.step('the tile says that nothing is listened to', async () => {
        await bar.getByTestId('bar-collapse').click();
        const tile = bar.getByTestId('bar-tile');
        await expect(tile).toHaveAccessibleName('Show the meeting bar. Not listening.');
        await expect(tile.getByTestId('bar-live')).toHaveCount(0);
        await expect(announced).toHaveCount(1); // the same status, still there
        await tile.click();
        await expect(goOn).toBeVisible();
      });

      await test.step('a typed question is answered during the pause', async () => {
        await bar.getByTestId('ask-open').click();
        await bar.getByTestId('ask-input').fill('Where do we claim jobs from the queue?');
        await bar.getByTestId('ask-submit').click();
        await expect(bar.getByTestId('answer-text')).not.toBeEmpty({ timeout: 30_000 });
        expect(await status()).toMatchObject({ paused: { sources: ['pc', 'mic'] } });
      });

      await test.step('the button, reached by keyboard, switches the same sources on', async () => {
        await goOn.press('Enter');
        await expect(bar.getByTestId('meeting-status')).toHaveText('Listening');
        await expect(goOn).toHaveCount(0);
        await expect(bar.getByTestId('ask-open')).toBeFocused();
        await expect(announced).toHaveCount(0);
        await expect(bar.getByTestId('mic-control')).toHaveAttribute('data-state', 'on');
        await expect.poll(() => trackStates(bar)).toEqual(['ended', 'live']);
        expect(await status()).toMatchObject({ pcOn: true, micOn: true });
        expect(await status()).not.toHaveProperty('paused');
      });

      await test.step('it pauses again, and a press by mouse leaves the focus where it was', async () => {
        await expect(goOn).toBeVisible({ timeout: 30_000 });
        await expect.poll(() => trackStates(bar)).toEqual(['ended', 'ended']);
        await bar.getByTestId('ask-open').focus();
        await goOn.click();
        await expect(goOn).toHaveCount(0);
        await expect(bar.getByTestId('ask-open')).toBeFocused();
      });

      await test.step('it pauses again, and End during the pause ends the meeting', async () => {
        await expect(goOn).toBeVisible({ timeout: 30_000 });
        await expect.poll(() => trackStates(bar)).toEqual(['ended', 'ended', 'ended']);
        await pressEnd(bar);
        await expectMeetingOver(app, main);
      });
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('ends by itself when the pause has lasted its time, and the main window says why', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent', 'howdunnit-pause-end-', {
      HOWDUNNIT_E2E_PAUSE_MS: '3000',
      HOWDUNNIT_E2E_PAUSE_NO_MIC_MS: '3000',
      HOWDUNNIT_E2E_PAUSE_END_MS: '3000',
    });
    try {
      await startMeeting(app, main);
      await expectMeetingOver(app, main, { withReason: true });
      await expect(main.getByText(MSG_PAUSED_TOO_LONG).first()).toBeVisible();
    } finally {
      await app.close();
      cleanup();
    }
  });
});
