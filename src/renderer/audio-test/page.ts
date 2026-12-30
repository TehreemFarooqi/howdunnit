import type { AudioLevel, AudioTestReport } from '../../shared/types';
import {
  openLoopback,
  openMicrophone,
  toAudioOnly,
  type AudioOnlyStream,
  type CaptureMedia,
} from '../common/audio-capture';
import { nextLevel, peakOf } from '../common/level';
import { startPcmCapture } from '../common/pcm-capture';
import { CHIME_END_S, playChime } from '../common/chime';

// What runs in the audio test's hidden window. It opens the PC's audio and, when asked, the microphone, reads the loudness of each as
// three steps, and reports the steps to main about ten times a second. Samples never leave this function: the report holds levels,
// two error flags and whether the microphone fell back to the default. It also plays one short chime once the PC's audio is open. While that chime sounds the
// microphone's level is not read: an echo canceller that has not adapted yet lets some of it through. The window shows nothing and is destroyed by main when the test ends, which stops every track.

export interface PageOptions {
  microphone: boolean;
  micDeviceId: string | null;
}

/** The options main put in the page address. Treated as untrusted text: anything unexpected means the plain default (PC audio only). */
export function parseOptions(hash: string): PageOptions {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const microphone = params.get('mic') === '1';
  const dev = params.get('dev');
  return {
    microphone,
    micDeviceId: microphone && dev && dev.length <= 256 ? dev : null,
  };
}

export interface PageDeps {
  media: CaptureMedia;
  startMeter(stream: AudioOnlyStream, onPeak: (peak: number) => void): Promise<{ stop(): void }>;
  report(report: AudioTestReport): void;
  now(): number;
  /** Plays the short chime on this PC's default output, so the capture of PC audio has something to hear. `done` once it is over. */
  playChime(done: () => void): void;
}

/** The longest the chime is waited for. A context can stay silent for ever: its resume or its last note's end may never come. */
export const CHIME_WAIT_MS = CHIME_END_S * 1000 + 2000;

export function realDeps(): PageDeps {
  return {
    media: navigator.mediaDevices,
    startMeter: (stream, onPeak) => startPcmCapture({ kind: 'stream', stream }, (frame) => onPeak(peakOf(frame))),
    report: (r) => void window.howdunnit.audioTestReport(r).catch(() => undefined),
    now: () => Date.now(),
    playChime: (done) => {
      const ctx = new AudioContext();
      let over = false;
      const end = (): void => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        void ctx.close(); // a chime given up on must not sound later
        done();
      };
      const timer = setTimeout(end, CHIME_WAIT_MS);
      void ctx
        .resume()
        .then(() => {
          if (!over) playChime(ctx as never, end);
        })
        .catch(end);
    },
  };
}

/** The shortest time between two reports of a changed level. Main drops anything faster. */
export const REPORT_GAP_MS = 100;

export async function runAudioTestPage(options: PageOptions, deps: PageDeps): Promise<{ stop(): void }> {
  let mic: AudioLevel = options.microphone ? 0 : null;
  let pc: AudioLevel = 0;
  let micError = false;
  let pcError = false;
  let micFellBack = false;
  let stopped = false;
  /** While the page's own chime sounds, the microphone may hear it: what it reads then says nothing about the person. */
  let chiming = false;
  let lastSent: {
    mic: AudioLevel;
    pc: AudioLevel;
    micError: boolean;
    pcError: boolean;
    micFellBack: boolean;
  } | null = null;
  let lastAt = -Infinity;
  const streams: MediaStream[] = [];
  const meters: { stop(): void }[] = [];

  const send = (): void => {
    if (stopped) return;
    lastSent = { mic, pc, micError, pcError, micFellBack };
    lastAt = deps.now();
    deps.report({
      mic,
      pc,
      micError,
      pcError,
      ...(micFellBack ? { micFellBack } : {}),
    });
  };
  const changed = (): boolean =>
    !lastSent ||
    lastSent.mic !== mic ||
    lastSent.pc !== pc ||
    lastSent.micError !== micError ||
    lastSent.pcError !== pcError ||
    lastSent.micFellBack !== micFellBack;
  const maybeSend = (): void => {
    if (changed() && deps.now() - lastAt >= REPORT_GAP_MS) send();
  };

  /** Holds a stream for the test, or stops it at once if the test was stopped while it was opening. */
  const keep = (stream: MediaStream): boolean => {
    if (stopped) {
      for (const t of stream.getTracks()) t.stop();
      return false;
    }
    streams.push(stream);
    return true;
  };

  const openPc = async (): Promise<void> => {
    try {
      const stream = await openLoopback(deps.media);
      if (!keep(stream)) return;
      meters.push(
        await deps.startMeter(stream, (peak) => {
          pc = nextLevel(pc ?? 0, peak) as AudioLevel;
          maybeSend();
        }),
      );
      // The meter is listening: now the app makes its own sound, so the person does not have to find something to play.
      if (!stopped) {
        try {
          chiming = true;
          deps.playChime(() => (chiming = false));
        } catch {
          chiming = false;
          // no sound could be made: the check then asks the person to play something, and PC audio is still listened to
        }
      }
    } catch {
      pc = null;
      pcError = true;
    }
  };
  const openMic = async (): Promise<void> => {
    let raw: MediaStream | null = null;
    try {
      if (options.micDeviceId) {
        try {
          raw = await openMicrophone(deps.media, options.micDeviceId);
        } catch {
          micFellBack = true; // the saved one is not there: the default is used, and the report says so
        }
      }
      raw ??= await openMicrophone(deps.media);
      const stream = toAudioOnly(raw);
      if (!keep(stream)) return;
      meters.push(
        await deps.startMeter(stream, (peak) => {
          if (chiming) return;
          mic = nextLevel(mic ?? 0, peak) as AudioLevel;
          maybeSend();
        }),
      );
    } catch {
      if (raw) for (const t of raw.getTracks()) t.stop();
      mic = null;
      micError = true;
      micFellBack = false;
    }
  };

  await Promise.all([openPc(), options.microphone ? openMic() : Promise.resolve()]);
  if (stopped) return { stop: () => undefined };
  send();
  return {
    stop(): void {
      stopped = true;
      for (const m of meters.splice(0)) {
        try {
          m.stop();
        } catch {
          // keep stopping the rest
        }
      }
      for (const s of streams.splice(0)) for (const t of s.getTracks()) t.stop();
    },
  };
}
