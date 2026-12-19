// The real loopback path: system audio played on this PC -> display-capture grant in the sandboxed overlay -> video track
// removed -> worklet -> audio channel -> main -> answer in the overlay. The speech service is the fake (it hears "loud audio"
// and returns scripted turns), so this costs nothing. On Linux CI it runs against a real PipeWire null sink with a tone played
// through `paplay` (and verifies silence produces no turn); on Windows it needs speakers and runs only when HOWDUNNIT_LOOPBACK=1.
import { expect, test, type ElectronApplication } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_STT_SCRIPT } from './app/fake-stt';
import { createFixtureProject } from '../helpers/fixture-project';
import {
  appRoot,
  built,
  expectMeetingOver,
  indexFixture,
  launchApp,
  mainPage,
  openStartScreen,
  overlayFocusable,
  startMeeting,
  pressEnd,
  removeTempDir,
} from './helpers';
import { tempDir } from '../helpers/temp';

/** Writes a 16-bit mono PCM WAV file containing a sine tone, for playing into PipeWire via `paplay`. */
function writeToneWav(filePath: string, seconds = 4, freqHz = 440, sampleRate = 48_000): void {
  const numSamples = Math.floor(sampleRate * seconds);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(16_000 * Math.sin((2 * Math.PI * freqHz * i) / sampleRate));
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  writeFileSync(filePath, buf);
}

/** The built app with the real loopback grant. On Linux under Xvfb or XWayland it runs on X11 even when WAYLAND_DISPLAY is set, as a packaged Wayland launch does after its relaunch. */
async function launchLoopbackApp(base: string): Promise<ElectronApplication> {
  const fx = createFixtureProject(join(base, 'fixture'));
  const userData = join(base, 'userData');
  mkdirSync(userData, { recursive: true });
  const extraArgs = process.platform === 'linux' && process.env.DISPLAY ? ['--ozone-platform=x11'] : [];
  return launchApp(
    userData,
    {
      HOWDUNNIT_E2E: '1',
      HOWDUNNIT_E2E_AUDIO: 'loopback',
      HOWDUNNIT_E2E_PICK_FOLDER: fx.project,
      CLAUDE_CONFIG_DIR: fx.claudeDir,
    },
    appRoot,
    extraArgs,
  );
}

test.describe('real loopback (needs a sound device)', () => {
  test.skip(process.env.HOWDUNNIT_LOOPBACK !== '1', 'set HOWDUNNIT_LOOPBACK=1 on a PC with a sound device');
  test.skip(!built, 'run `npm run build` first');

  test('a sound played on this PC reaches main through the sandboxed bar, and Answer answers', async () => {
    test.setTimeout(180_000);
    const base = tempDir('howdunnit-loopback-');
    const app = await launchLoopbackApp(base);
    try {
      const main = await mainPage(app);
      await indexFixture(main);
      const overlay = await startMeeting(app, main); // the card, the screen's Start meeting, and the bar reading Listening
      expect(await overlayFocusable(app)).toBe(false);
      await expect(overlay.getByTestId('pc-control')).toHaveAttribute('data-state', 'on');
      await expect(overlay.getByTestId('meeting-notice')).toHaveCount(0);

      const scripted = new RegExp(FAKE_STT_SCRIPT.map((line) => line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'));

      if (process.platform === 'linux') {
        // With nothing playing on the PipeWire null sink, no turn may appear.
        await overlay.waitForTimeout(5_000);
        await expect(overlay.getByTestId('turn')).toHaveCount(0);
        await expect(overlay.getByTestId('meeting-status')).toHaveText('Listening');
        await expect(overlay.getByTestId('pc-control')).toHaveAttribute('data-state', 'on');

        const wavPath = join(base, 'tone.wav');
        writeToneWav(wavPath);
        const play = spawn('paplay', [wavPath], { stdio: 'ignore' });
        try {
          // Wait for the final scripted turn so no partial turn can replace it before Ask is pressed.
          await expect(overlay.locator('[data-testid="turn"][data-speaker="others"]').first()).toContainText(
            FAKE_STT_SCRIPT[FAKE_STT_SCRIPT.length - 1]!,
            { timeout: 30_000 },
          );
        } finally {
          play.kill();
        }

        await overlay.getByTestId('ask-heard').click();
        // The final scripted turn asks "Why ...", which fake-llm answers from history alone (no source-file).
        await expect(overlay.getByTestId('answer-text')).toContainText('Fake answer from', { timeout: 30_000 });
        await expect(overlay.getByTestId('answer-card')).toContainText(scripted);
      } else {
        // A stock Windows alarm sound, played three times. Its loud samples are the "speech" the fake hears.
        const play = spawn('powershell', [
          '-NoProfile',
          '-Command',
          '1..3 | ForEach-Object { (New-Object Media.SoundPlayer "C:/Windows/Media/Alarm01.wav").PlaySync() }',
        ]);
        // The fake turns the played sound into both scripted turns, and the collapsed bar shows only the latest one, so the first
        // row is either sentence: wait for a row that holds any of them.
        try {
          await expect(overlay.getByTestId('turn').first()).toContainText(scripted, { timeout: 60_000 });
        } finally {
          play.kill();
        }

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
      }

      expect(await overlayFocusable(app)).toBe(false); // answering did not make the overlay take focus
      await pressEnd(overlay);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      removeTempDir(base);
    }
  });

  test('the audio check hears a sound played on this PC through its hidden window', async () => {
    test.skip(
      process.platform !== 'linux',
      'plays its sound into a PipeWire sink; elsewhere a person checks it with speakers',
    );
    test.setTimeout(120_000);
    const base = tempDir('howdunnit-loopback-check-');
    const app = await launchLoopbackApp(base);
    let play: ReturnType<typeof spawn> | null = null;
    try {
      const main = await mainPage(app);
      await indexFixture(main);
      await openStartScreen(main);
      await main.getByTestId('audio-test-toggle').click();
      // Silence on the sink is not reported as heard.
      await main.waitForTimeout(3_000);
      await expect(main.getByTestId('audio-heard-pc')).toHaveCount(0);

      const wavPath = join(base, 'tone.wav');
      writeToneWav(wavPath, 10);
      play = spawn('paplay', [wavPath], { stdio: 'ignore' });
      await expect(main.getByTestId('audio-heard-pc')).toBeVisible({ timeout: 30_000 });
      await main.getByTestId('audio-test-toggle').click();
    } finally {
      play?.kill();
      await app.close();
      removeTempDir(base);
    }
  });
});
