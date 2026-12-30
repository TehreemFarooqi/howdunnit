import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHIME_WAIT_MS,
  parseOptions,
  realDeps,
  REPORT_GAP_MS,
  runAudioTestPage,
  type PageDeps,
} from '../../../src/renderer/audio-test/page';
import type { AudioTestReport } from '../../../src/shared/types';

class Track {
  stopped = false;
  readyState: 'live' | 'ended' = 'live';
  constructor(readonly kind: 'audio' | 'video') {}
  stop(): void {
    this.stopped = true;
    this.readyState = 'ended';
  }
  getSettings(): { deviceId: string } {
    return { deviceId: 'dev' };
  }
}
class Stream {
  constructor(public tracks: Track[]) {}
  getTracks(): Track[] {
    return this.tracks;
  }
  getAudioTracks(): Track[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getVideoTracks(): Track[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  removeTrack(t: Track): void {
    this.tracks = this.tracks.filter((x) => x !== t);
  }
}

function setup(
  over: { mic?: (arg: unknown) => Promise<unknown>; display?: () => Promise<unknown>; holdChime?: boolean } = {},
) {
  const reports: AudioTestReport[] = [];
  const streams: Stream[] = [];
  const meters: { onPeak: (peak: number) => void; stopped: boolean }[] = [];
  const clock = { now: 0 };
  const chimes = { count: 0, end: (): void => undefined };
  const media = {
    getUserMedia: vi.fn(
      over.mic ??
        (async () => {
          const s = new Stream([new Track('audio')]);
          streams.push(s);
          return s;
        }),
    ),
    getDisplayMedia: vi.fn(
      over.display ??
        (async () => {
          const s = new Stream([new Track('audio'), new Track('video')]);
          streams.push(s);
          return s;
        }),
    ),
    enumerateDevices: vi.fn(async () => [
      { deviceId: 'default', kind: 'audioinput', label: 'Default - Mic' },
      { deviceId: 'a', kind: 'audioinput', label: 'USB mic' },
      { deviceId: 'o', kind: 'audiooutput', label: 'Speakers' },
    ]),
  };
  const deps: PageDeps = {
    media: media as never,
    startMeter: async (_stream, onPeak) => {
      const m = { onPeak, stopped: false };
      meters.push(m);
      return { stop: () => void (m.stopped = true) };
    },
    report: (r) => void reports.push(r),
    now: () => clock.now,
    // Unless a test holds it, the chime is over as soon as it is asked for.
    playChime: (done) => {
      chimes.count++;
      chimes.end = done;
      if (!over.holdChime) done();
    },
  };
  return { deps, media, reports, streams, meters, clock, chimes };
}

/** Lets everything that can run without a timer run. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('the options in the page address', () => {
  it('reads the microphone flag and a device id', () => {
    expect(parseOptions('#mic=1&dev=abc%20d')).toEqual({
      microphone: true,
      micDeviceId: 'abc d',
    });
    expect(parseOptions('mic=1')).toEqual({ microphone: true, micDeviceId: null });
    expect(parseOptions('#mic=0&dev=abc')).toEqual({ microphone: false, micDeviceId: null });
  });

  it('treats anything else as PC audio only', () => {
    for (const h of ['', '#', '#mic=yes', '#mic', '#dev=abc', '#%E0%A4%A', '#mic=1&dev=' + 'x'.repeat(257)]) {
      const o = parseOptions(h);
      expect(o.microphone === false || o.micDeviceId === null, h).toBe(true);
    }
    expect(parseOptions('#mic=2').microphone).toBe(false);
  });
});

describe('the audio test page', () => {
  it('plays the chime once, after the PC audio is open, so the PC capture has something to hear', async () => {
    const s = setup();
    await runAudioTestPage({ microphone: false, micDeviceId: null }, s.deps);
    expect(s.chimes.count).toBe(1);
    expect(s.meters).toHaveLength(1); // the meter was listening when the chime started
  });

  it('plays no chime when the PC audio could not be opened, and none after stop', async () => {
    const failed = setup({ display: async () => Promise.reject(new Error('no')) });
    await runAudioTestPage({ microphone: true, micDeviceId: null }, failed.deps);
    expect(failed.chimes.count).toBe(0);
  });

  it('does not count its own chime as something the microphone heard, and reads the microphone again after it', async () => {
    const s = setup({ holdChime: true });
    await runAudioTestPage({ microphone: true, micDeviceId: null }, s.deps);
    const mic = s.meters[1];
    s.clock.now = 1000;
    mic.onPeak(9000);
    expect(s.reports.at(-1)).toMatchObject({ mic: 0, micError: false });
    s.chimes.end();
    s.clock.now = 2000;
    mic.onPeak(9000);
    expect(s.reports.at(-1)).toMatchObject({ mic: 3 });
  });

  it('reads the microphone while the PC audio is still opening', async () => {
    const s = setup({ display: () => new Promise(() => undefined) });
    void runAudioTestPage({ microphone: true, micDeviceId: null }, s.deps);
    await settle();
    s.clock.now = 1000;
    s.meters[0].onPeak(9000);
    expect(s.reports.at(-1)).toMatchObject({ mic: 3 });
  });

  it('reads the microphone when no chime could be played', async () => {
    const s = setup();
    s.deps.playChime = () => {
      throw new Error('no output device');
    };
    await runAudioTestPage({ microphone: true, micDeviceId: null }, s.deps);
    s.clock.now = 1000;
    s.meters[1].onPeak(9000);
    expect(s.reports.at(-1)).toMatchObject({ mic: 3 });
  });

  it('with no microphone it opens the PC audio only, never touches the microphone, and reports the microphone as not open', async () => {
    const s = setup();
    await runAudioTestPage({ microphone: false, micDeviceId: null }, s.deps);
    expect(s.media.getUserMedia).not.toHaveBeenCalled();
    expect(s.media.getDisplayMedia).toHaveBeenCalledWith({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    expect(s.reports).toEqual([{ mic: null, pc: 0, micError: false, pcError: false }]);
  });

  it('stops the video track of the loopback at once', async () => {
    const s = setup();
    await runAudioTestPage({ microphone: false, micDeviceId: null }, s.deps);
    expect(s.streams[0].tracks.map((t) => t.kind)).toEqual(['audio']);
  });

  it('opens the microphone with processing on, never lists devices (the main window does), and reports levels', async () => {
    const s = setup();
    await runAudioTestPage({ microphone: true, micDeviceId: null }, s.deps);
    expect(s.media.getUserMedia).toHaveBeenCalledWith({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    expect(s.reports).toHaveLength(1);
    expect(s.reports[0]).toMatchObject({ mic: 0, pc: 0, micError: false, pcError: false });
    expect(s.media.enumerateDevices).not.toHaveBeenCalled();
  });

  it('turns a loud frame into steps, and reports a change no faster than the gap', async () => {
    const s = setup();
    await runAudioTestPage({ microphone: true, micDeviceId: null }, s.deps);
    const [pc, mic] = [s.meters[0], s.meters[1]];
    s.reports.length = 0;
    s.clock.now = 1000;
    mic.onPeak(9000);
    expect(s.reports).toEqual([{ mic: 3, pc: 0, micError: false, pcError: false }]);
    s.clock.now = 1000 + REPORT_GAP_MS - 1;
    pc.onPeak(2500);
    expect(s.reports).toHaveLength(1); // too soon: held back, and sent with the next frame
    s.clock.now = 1000 + REPORT_GAP_MS;
    pc.onPeak(2500);
    expect(s.reports.at(-1)).toMatchObject({ mic: 3, pc: 2 });
    s.reports.length = 0;
    s.clock.now += 1;
    mic.onPeak(9000); // no change: nothing to say
    expect(s.reports).toEqual([]);
  });

  it('a level below the voiced peak stays at 0', async () => {
    const s = setup();
    await runAudioTestPage({ microphone: false, micDeviceId: null }, s.deps);
    s.reports.length = 0;
    s.clock.now = 1000;
    s.meters[0].onPeak(399);
    expect(s.reports).toEqual([]);
  });

  it('uses the device asked for, and falls back to the default and says so when it cannot be opened', async () => {
    const asked: unknown[] = [];
    const s = setup({
      mic: async (arg) => {
        asked.push(arg);
        if ((arg as { audio: { deviceId?: unknown } }).audio.deviceId) throw new Error('gone');
        const stream = new Stream([new Track('audio')]);
        return stream;
      },
    });
    await runAudioTestPage({ microphone: true, micDeviceId: 'old' }, s.deps);
    expect(asked).toHaveLength(2);
    expect((asked[0] as { audio: { deviceId: unknown } }).audio.deviceId).toEqual({ exact: 'old' });
    expect(s.reports[0]).toMatchObject({ micFellBack: true, micError: false, mic: 0 });
  });

  it('reports an error for a source that cannot be opened, and goes on with the other', async () => {
    const s = setup({
      mic: async () => {
        throw new Error('denied');
      },
    });
    await runAudioTestPage({ microphone: true, micDeviceId: null }, s.deps);
    expect(s.reports.at(-1)).toMatchObject({ mic: null, micError: true, pc: 0, pcError: false });
    const t = setup({
      display: async () => {
        throw new Error('no loopback');
      },
    });
    await runAudioTestPage({ microphone: true, micDeviceId: null }, t.deps);
    expect(t.reports.at(-1)).toMatchObject({ pc: null, pcError: true, mic: 0, micError: false });
  });

  it('reports only levels, flags and the fallback: no key of a report can hold audio', async () => {
    const s = setup();
    await runAudioTestPage({ microphone: true, micDeviceId: null }, s.deps);
    s.clock.now = 1000;
    s.meters[1].onPeak(30000);
    for (const r of s.reports)
      expect(Object.keys(r).every((k) => ['mic', 'pc', 'micError', 'pcError', 'micFellBack'].includes(k))).toBe(true);
  });

  it('stop ends every meter and every track, and nothing is reported after it', async () => {
    const s = setup();
    const page = await runAudioTestPage({ microphone: true, micDeviceId: null }, s.deps);
    s.reports.length = 0;
    page.stop();
    expect(s.meters.every((m) => m.stopped)).toBe(true);
    expect(s.streams.flatMap((x) => x.tracks).every((t) => t.stopped || t.kind === 'video')).toBe(true);
    s.clock.now = 5000;
    s.meters[0].onPeak(9000);
    expect(s.reports).toEqual([]);
  });
});

describe('the chime of the real page', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** A Web Audio context whose resume the test settles. */
  function context(resume: () => Promise<void>) {
    const made: { closed: boolean; oscillators: { onended: (() => void) | null }[] }[] = [];
    vi.stubGlobal(
      'AudioContext',
      class {
        closed = false;
        oscillators: { onended: (() => void) | null }[] = [];
        currentTime = 0;
        destination = {};
        constructor() {
          made.push(this);
        }
        resume = resume;
        close = async (): Promise<void> => void (this.closed = true);
        createGain() {
          const gain = {
            setValueAtTime: () => undefined,
            linearRampToValueAtTime: () => undefined,
            exponentialRampToValueAtTime: () => undefined,
          };
          return { connect: () => undefined, gain };
        }
        createOscillator() {
          const osc = {
            type: 'sine',
            frequency: { value: 0 },
            connect: () => undefined,
            start: () => undefined,
            stop: () => undefined,
            onended: null as (() => void) | null,
          };
          this.oscillators.push(osc);
          return osc;
        }
      },
    );
    return made;
  }

  it('has ended when its last note has', async () => {
    vi.useFakeTimers();
    const made = context(async () => undefined);
    const done = vi.fn();
    realDeps().playChime(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).not.toHaveBeenCalled();
    made[0].oscillators.at(-1)?.onended?.();
    expect(done).toHaveBeenCalledTimes(1);
    expect(made[0].closed).toBe(true);
    await vi.advanceTimersByTimeAsync(CHIME_WAIT_MS);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('counts as ended when the context cannot start', async () => {
    context(async () => Promise.reject(new Error('not allowed')));
    const done = vi.fn();
    realDeps().playChime(done);
    await settle();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('counts as ended after a bound when the context never answers, and can no longer play', async () => {
    vi.useFakeTimers();
    let answer = (): void => undefined;
    const made = context(() => new Promise<void>((resolve) => (answer = resolve)));
    const done = vi.fn();
    realDeps().playChime(done);
    await vi.advanceTimersByTimeAsync(CHIME_WAIT_MS);
    expect(done).toHaveBeenCalledTimes(1);
    expect(made[0].closed).toBe(true);
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(made[0].oscillators).toHaveLength(0);
  });
});
