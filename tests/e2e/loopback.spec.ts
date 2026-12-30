// The real loopback path: system audio played on this computer -> display-capture grant in the sandboxed overlay -> video track
// removed -> worklet -> audio channel -> main -> answer in the overlay. The speech service is the fake (it hears "loud audio"
// and returns scripted turns), so this costs nothing. On Linux CI it runs against a real PipeWire null sink, and on macOS CI
// against the BlackHole virtual device, with a tone played into the default output (and checks that silence produces no
// turn). On Windows it needs speakers and runs only when HOWDUNNIT_LOOPBACK=1. The Answer shortcut is pressed through the
// operating system on every platform, so the real global shortcut is what asks.
import { expect, test, type ElectronApplication } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_STT_MIC_SCRIPT, FAKE_STT_SCRIPT } from './app/fake-stt';
import { createFixtureProject } from '../helpers/fixture-project';
import {
  agreeAndListen,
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

const linux = process.platform === 'linux';
const mac = process.platform === 'darwin';
/** Where CI sends sound to a virtual sink rather than speakers: silence can be checked there, and the chime comes back. */
const virtualSink = linux || mac;
/**
 * The virtual microphone a sound can be played into: a PipeWire sink whose monitor is the default source on Linux, the
 * BlackHole device set as the default input on macOS. Unset on a PC with a real microphone, where the test is skipped.
 */
const micDevice = process.env.HOWDUNNIT_LOOPBACK_MIC ?? '';

/** Writes a 16-bit mono PCM WAV file containing a sine tone, for playing into the default output. */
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

/** Plays a sound file into the default output: `paplay` on Linux, `afplay` on macOS. */
function playOut(file: string): ChildProcess {
  return spawn(mac ? 'afplay' : 'paplay', [file], { stdio: 'ignore' });
}

/**
 * Spoken words, made on this computer (`say` on macOS, `espeak-ng` on Linux). The microphone runs with noise suppression,
 * which removes a steady tone, so the microphone is checked with speech.
 */
function writeSpeech(base: string): string {
  const file = join(base, mac ? 'speech.aiff' : 'speech.wav');
  const text = 'I would check the lease timeout first, and then the backoff before we ship it.';
  // Stereo on macOS: the player puts a mono file on the centre channel (3) of the 16-channel virtual microphone, and the
  // microphone is read from channels 1 and 2. A stereo file lands on those two.
  execFileSync(mac ? 'say' : 'espeak-ng', mac ? ['--channels=2', '-o', file, text] : ['-w', file, text], {
    stdio: 'ignore',
  });
  return file;
}

/**
 * Apple's own player, run by `osascript`: plays a file into the one output device whose Core Audio UID it is given, and fails
 * rather than play anywhere else. Not `sox`: its Core Audio output (14.4.2, and sox_ng) starts the device while holding the
 * lock its playback callback takes, so now and then the two wait on each other for good and nothing plays.
 */
const PLAY_INTO_DEVICE = `ObjC.import('AVFoundation');
function run(argv) {
  const player = $.AVAudioPlayer.alloc.initWithContentsOfURLError($.NSURL.fileURLWithPath(argv[0]), null);
  if (player.isNil()) throw new Error('cannot open ' + argv[0]);
  player.setCurrentDevice(argv[1]);
  if (ObjC.unwrap(player.currentDevice) !== argv[1]) throw new Error('cannot play into ' + argv[1]);
  if (!player.play) throw new Error('playback did not start');
  delay(player.duration + 0.3);
}`;

/** The Core Audio UID of the macOS output device with this name, as SwitchAudioSource (installed by CI) lists it. */
function macOutputUid(name: string): string {
  const listed = execFileSync('SwitchAudioSource', ['-a', '-t', 'output', '-f', 'json'], { encoding: 'utf8' });
  const devices = listed
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as { name?: string; uid?: string });
  const uid = devices.find((d) => d.name === name)?.uid;
  if (!uid) throw new Error(`no output device named ${name}`);
  return uid;
}

/** Plays the speech three times into the virtual microphone only, not into the output the PC audio capture hears. */
function speakIntoMic(base: string, file: string): ChildProcess {
  let once = `paplay --device="${micDevice}" "${file}"`;
  if (mac) {
    const player = join(base, 'play-into-device.js');
    writeFileSync(player, PLAY_INTO_DEVICE);
    once = `osascript -l JavaScript "${player}" "${file}" "${macOutputUid(micDevice)}"`;
  }
  return spawn('sh', ['-c', `${once} && ${once} && ${once}`], { stdio: 'ignore' });
}

/** Presses the Answer shortcut through the operating system, so the registered global shortcut is what fires. */
function pressAnswerShortcut(): Promise<void> {
  const [cmd, args]: [string, string[]] = mac
    ? ['osascript', ['-e', 'tell application "System Events" to keystroke " " using {command down, shift down}']]
    : linux
      ? ['xdotool', ['key', 'ctrl+shift+space']]
      : [
          'powershell',
          [
            '-NoProfile',
            '-Command',
            "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^+ ')",
          ],
        ];
  return new Promise<void>((resolve, reject) => {
    const keys = spawn(cmd, args);
    keys.on('error', reject);
    keys.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('could not send the Answer shortcut'))));
  });
}

/** The built app with the real loopback grant. On Linux under Xvfb or XWayland it runs on X11 even when WAYLAND_DISPLAY is set, as a packaged Wayland launch does after its relaunch. */
async function launchLoopbackApp(base: string): Promise<ElectronApplication> {
  const fx = createFixtureProject(join(base, 'fixture'));
  const userData = join(base, 'userData');
  mkdirSync(userData, { recursive: true });
  const extraArgs = linux && process.env.DISPLAY ? ['--ozone-platform=x11'] : [];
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
  test.skip(process.env.HOWDUNNIT_LOOPBACK !== '1', 'set HOWDUNNIT_LOOPBACK=1 on a computer with a sound device');
  test.skip(!built, 'run `npm run build` first');

  test('a sound played on this computer reaches main through the sandboxed bar, and the Answer shortcut answers', async () => {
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

      if (virtualSink) {
        // With nothing playing on the virtual sink, no turn may appear.
        await overlay.waitForTimeout(5_000);
        await expect(overlay.getByTestId('turn')).toHaveCount(0);
        await expect(overlay.getByTestId('meeting-status')).toHaveText('Listening');
        await expect(overlay.getByTestId('pc-control')).toHaveAttribute('data-state', 'on');

        const wavPath = join(base, 'tone.wav');
        writeToneWav(wavPath);
        const play = playOut(wavPath);
        try {
          // Wait for the final scripted turn so no partial turn can replace it before the shortcut is pressed.
          await expect(overlay.locator('[data-testid="turn"][data-speaker="others"]').first()).toContainText(
            FAKE_STT_SCRIPT[FAKE_STT_SCRIPT.length - 1]!,
            { timeout: 30_000 },
          );
        } finally {
          play.kill();
        }

        // The real global shortcut: the OS delivers it to the registered shortcut, main tells the overlay, the overlay asks.
        await pressAnswerShortcut();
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

        // The fake emits both scripted turns from the first loud frames, so which turn is latest when the key lands is not fixed;
        // the check is that a streamed answer with a reference appears, not what it says.
        await pressAnswerShortcut();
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

  test('the audio check hears its own chime through the hidden window on this computer', async () => {
    test.skip(
      !virtualSink,
      'needs the chime to come back through a virtual sink; elsewhere a person checks it with speakers',
    );
    test.setTimeout(120_000);
    const base = tempDir('howdunnit-loopback-check-');
    const app = await launchLoopbackApp(base);
    try {
      const main = await mainPage(app);
      await indexFixture(main);
      await openStartScreen(main);
      // The check plays a chime as soon as PC audio is open. Hearing it means the chime went out through the default
      // output (the virtual sink here) and came back in through the hidden window's capture; nothing else plays.
      await main.getByTestId('audio-test-toggle').click();
      await expect(main.getByTestId('audio-heard-pc')).toBeVisible({ timeout: 30_000 });
      await main.getByTestId('audio-test-toggle').click();
    } finally {
      await app.close();
      removeTempDir(base);
    }
  });

  test('speech into the microphone becomes the person’s own turn on the bar', async () => {
    test.skip(micDevice === '', 'set HOWDUNNIT_LOOPBACK_MIC to a virtual microphone that sound can be played into');
    test.setTimeout(180_000);
    const base = tempDir('howdunnit-loopback-mic-');
    const app = await launchLoopbackApp(base);
    try {
      const main = await mainPage(app);
      await indexFixture(main);
      await openStartScreen(main);
      await main.getByTestId('meeting-microphone').click();
      await expect(main.getByTestId('meeting-microphone')).toHaveAttribute('aria-checked', 'true');
      const overlay = await agreeAndListen(app, main);
      await expect(overlay.getByTestId('mic-control')).toHaveAttribute('data-state', 'on');
      // Every recent turn, not only the latest: macOS 27 also counts sound played into the virtual microphone as the computer's,
      // so a turn of the others' can follow at once and take the bar's one line.
      await overlay.getByTestId('heard-expand').click();

      const play = speakIntoMic(base, writeSpeech(base));
      try {
        await expect(overlay.locator('[data-testid="turn"][data-speaker="you"]').first()).toContainText(
          FAKE_STT_MIC_SCRIPT[0]!,
          { timeout: 60_000 },
        );
      } finally {
        play.kill();
      }

      await pressEnd(overlay);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      removeTempDir(base);
    }
  });
});
