// The real loopback path: system audio played on this PC -> display-capture grant in the sandboxed overlay -> video track
// removed -> worklet -> audio channel -> main, then the real global Ask hotkey (Ctrl+Shift+Space, sent as a key press) ->
// answer in the overlay. The speech service is the fake (it hears "loud audio" and returns scripted turns), so this costs
// nothing. It needs a sound device and speakers, so it runs only where a person sets
// HOWDUNNIT_LOOPBACK=1 (see docs/manual-checks.md); CI skips it.
import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_STT_SCRIPT } from './app/fake-stt';
import { createFixtureProject } from '../helpers/fixture-project';
import {
  built,
  expectMeetingOver,
  indexFixture,
  launchApp,
  mainPage,
  overlayFocusable,
  startMeeting,
  pressEnd,
  removeTempDir,
} from './helpers';
import { tempDir } from '../helpers/temp';

test.describe('real loopback (needs a sound device)', () => {
  test.skip(process.env.HOWDUNNIT_LOOPBACK !== '1', 'set HOWDUNNIT_LOOPBACK=1 on a PC with a sound device');
  test.skip(!built, 'run `npm run build` first');

  test('a sound played on this PC reaches main through the sandboxed bar, and Answer answers', async () => {
    test.setTimeout(180_000);
    const base = tempDir('howdunnit-loopback-');
    const fx = createFixtureProject(join(base, 'fixture'));
    const userData = join(base, 'userData');
    mkdirSync(userData, { recursive: true });
    const app = await launchApp(userData, {
      HOWDUNNIT_E2E: '1',
      HOWDUNNIT_E2E_AUDIO: 'loopback',
      HOWDUNNIT_E2E_PICK_FOLDER: fx.project,
      CLAUDE_CONFIG_DIR: fx.claudeDir,
    });
    try {
      const main = await mainPage(app);
      await indexFixture(main);
      const overlay = await startMeeting(app, main); // the card, the screen's Start meeting, and the bar reading Listening
      expect(await overlayFocusable(app)).toBe(false);

      // A stock Windows alarm sound, played three times. Its loud samples are the "speech" the fake hears.
      const play = spawn('powershell', [
        '-NoProfile',
        '-Command',
        '1..3 | ForEach-Object { (New-Object Media.SoundPlayer "C:/Windows/Media/Alarm01.wav").PlaySync() }',
      ]);
      // The fake turns the played sound into both scripted turns, and the collapsed bar shows only the latest one, so the first
      // row is either sentence: wait for a row that holds any of them.
      const scripted = new RegExp(FAKE_STT_SCRIPT.map((line) => line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'));
      await expect(overlay.getByTestId('turn').first()).toContainText(scripted, { timeout: 60_000 });
      play.kill();

      // The real global hotkey: the OS delivers Ctrl+Shift+Space to the registered shortcut, main tells the overlay, the overlay asks.
      // The fake emits both scripted turns from the first loud frames, so which turn is latest when the key lands is not fixed;
      // the check is that a streamed answer with a reference appears, not what it says.
      await new Promise<void>((resolve, reject) => {
        const keys = spawn('powershell', [
          '-NoProfile',
          '-Command',
          "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^+ ')",
        ]);
        keys.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('could not send the hotkey'))));
      });
      await expect(overlay.getByTestId('answer-text')).toBeVisible({ timeout: 30_000 });
      await expect(overlay.getByTestId('source-file').first()).toBeVisible({ timeout: 30_000 });
      expect(await overlayFocusable(app)).toBe(false); // the hotkey did not make the overlay take focus
      await pressEnd(overlay);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      removeTempDir(base);
    }
  });
});
