import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  openLoopback: vi.fn(),
  openMicrophone: vi.fn(),
  startPcmCapture: vi.fn(),
  setMicDeviceId: vi.fn(),
  setLevel: vi.fn(),
  level: { value: 0 },
}));
vi.mock('../../../../src/renderer/common/audio-capture', () => ({
  openLoopback: mocks.openLoopback,
  openMicrophone: mocks.openMicrophone,
  toAudioOnly: (s: unknown) => s,
}));
vi.mock('../../../../src/renderer/overlay/store', () => ({
  useOverlayStore: {
    getState: () => ({ setMicDeviceId: mocks.setMicDeviceId, setLevel: mocks.setLevel, level: mocks.level.value }),
  },
}));
vi.mock('../../../../src/renderer/common/pcm-capture', () => ({ startPcmCapture: mocks.startPcmCapture }));

import {
  beginCapture,
  endCapture,
  startSource,
  stopSource,
} from '../../../../src/renderer/overlay/audio/meeting-capture';

const sendMeetingAudio = vi.fn();
const track = (): { stop: () => void } => ({ stop: vi.fn() as () => void });
const streamOf = (t: { stop: () => void }[]): unknown => ({ getTracks: () => t });
function deferred<T>(): { promise: Promise<T>; resolve(v: T): void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  try {
    endCapture();
  } catch {
    // a previous test left a throwing capture
  }
  vi.resetAllMocks();
  vi.stubGlobal('navigator', { mediaDevices: {} });
  (globalThis as unknown as { window: unknown }).window = { howdunnit: { sendMeetingAudio } };
});

describe('meeting capture', () => {
  it('opens the loopback and sends every frame to main', async () => {
    const stream = streamOf([track()]);
    mocks.openLoopback.mockResolvedValue(stream);
    mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
    await beginCapture('loopback');
    expect(mocks.startPcmCapture).toHaveBeenCalledWith({ kind: 'stream', stream }, expect.any(Function));
    const frame = new ArrayBuffer(2560);
    mocks.startPcmCapture.mock.calls[0][1](frame);
    expect(sendMeetingAudio).toHaveBeenCalledWith(frame, 'others');
  });

  describe('level', () => {
    const loud = (): ArrayBuffer => new Int16Array([0, 9000, -100]).buffer;
    it('reads the peak of the frames sent for the PC audio, hands the frame on unchanged, and sends nothing about the level', async () => {
      mocks.openLoopback.mockResolvedValue(streamOf([track()]));
      mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
      await beginCapture('loopback', { microphone: false });
      const frame = loud();
      mocks.startPcmCapture.mock.calls[0][1](frame);
      expect(mocks.setLevel).toHaveBeenCalledWith(3);
      expect(sendMeetingAudio).toHaveBeenCalledTimes(1);
      expect(sendMeetingAudio).toHaveBeenCalledWith(frame, 'others');
    });
    it('does not move the meter for the microphone frames', async () => {
      mocks.openLoopback.mockResolvedValue(streamOf([track()]));
      mocks.openMicrophone.mockResolvedValue(streamOf([track()]));
      mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
      await beginCapture('loopback');
      mocks.startPcmCapture.mock.calls[1][1](loud());
      expect(mocks.setLevel).not.toHaveBeenCalled();
      expect(sendMeetingAudio).toHaveBeenCalledWith(expect.anything(), 'you');
    });
    it('falls back one step for a quiet frame', async () => {
      mocks.level.value = 2;
      mocks.openLoopback.mockResolvedValue(streamOf([track()]));
      mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
      await beginCapture('loopback', { microphone: false });
      mocks.startPcmCapture.mock.calls[0][1](new Int16Array([1, 2]).buffer);
      expect(mocks.setLevel).toHaveBeenCalledWith(1);
      mocks.level.value = 0;
    });
  });

  describe('microphone', () => {
    const open = async () => {
      const loop = track();
      const mic = track();
      mocks.openLoopback.mockResolvedValue(streamOf([loop]));
      mocks.openMicrophone.mockResolvedValue(streamOf([mic]));
      const stops = [vi.fn(), vi.fn()];
      mocks.startPcmCapture.mockResolvedValueOnce({ stop: stops[0] }).mockResolvedValueOnce({ stop: stops[1] });
      await beginCapture('loopback');
      return { loop, mic, stops };
    };

    it("sends each source's frames with its own tag", async () => {
      await open();
      const [loopArgs, micArgs] = mocks.startPcmCapture.mock.calls;
      const a = new ArrayBuffer(2560);
      const b = new ArrayBuffer(2560);
      loopArgs[1](a);
      micArgs[1](b);
      expect(sendMeetingAudio).toHaveBeenNthCalledWith(1, a, 'others');
      expect(sendMeetingAudio).toHaveBeenNthCalledWith(2, b, 'you');
    });

    it('a microphone switched off while the PC audio is still starting is never opened, and no track is left live', async () => {
      const loop = track();
      const mic = track();
      const pc = deferred<unknown>();
      mocks.openLoopback.mockReturnValue(pc.promise);
      mocks.openMicrophone.mockResolvedValue(streamOf([mic]));
      mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
      const began = beginCapture('loopback');
      stopSource('mic'); // the bar's switch, pressed before the microphone was opened
      pc.resolve(streamOf([loop]));
      await began;
      expect(mocks.openMicrophone).not.toHaveBeenCalled();
      expect(loop.stop as ReturnType<typeof vi.fn>).not.toHaveBeenCalled(); // the PC audio is unaffected
    });

    it('a microphone switched off and on again while the PC audio is starting runs once, the one the switch opened', async () => {
      const first = track();
      const pc = deferred<unknown>();
      mocks.openLoopback.mockReturnValue(pc.promise);
      mocks.openMicrophone.mockResolvedValue(streamOf([first]));
      mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
      const began = beginCapture('loopback');
      stopSource('mic');
      const switchedOn = startSource('mic');
      pc.resolve(streamOf([track()]));
      await Promise.all([began, switchedOn]);
      expect(mocks.openMicrophone).toHaveBeenCalledTimes(1);
    });

    it.each(['NotAllowedError', 'NotFoundError', 'AbortError'])(
      '%s: loopback keeps running and the page is told once',
      async (name) => {
        const onMicFailed = vi.fn();
        const loop = track();
        mocks.openLoopback.mockResolvedValue(streamOf([loop]));
        mocks.openMicrophone.mockRejectedValue(new DOMException('x', name));
        mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
        await expect(beginCapture('loopback', { onMicFailed })).resolves.toBeUndefined();
        expect(mocks.startPcmCapture).toHaveBeenCalledTimes(1);
        expect(loop.stop as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
        expect(onMicFailed).toHaveBeenCalledOnce();
      },
    );

    it('a microphone that opens but cannot start the worklet is stopped and reported, loopback stays', async () => {
      const loop = track();
      const mic = track();
      mocks.openLoopback.mockResolvedValue(streamOf([loop]));
      mocks.openMicrophone.mockResolvedValue(streamOf([mic]));
      mocks.startPcmCapture.mockResolvedValueOnce({ stop: vi.fn() }).mockRejectedValueOnce(new Error('worklet'));
      const onMicFailed = vi.fn();
      await beginCapture('loopback', { onMicFailed });
      expect(mic.stop as ReturnType<typeof vi.fn>).toHaveBeenCalled();
      expect(loop.stop as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
      expect(onMicFailed).toHaveBeenCalledOnce();
    });

    it('endCapture stops every track of both streams', async () => {
      const { loop, mic, stops } = await open();
      endCapture();
      expect(loop.stop as ReturnType<typeof vi.fn>).toHaveBeenCalled();
      expect(mic.stop as ReturnType<typeof vi.fn>).toHaveBeenCalled();
      expect(stops[0]).toHaveBeenCalledTimes(1);
      expect(stops[1]).toHaveBeenCalledTimes(1);
    });

    it('with the microphone off, getUserMedia is never asked for', async () => {
      mocks.openLoopback.mockResolvedValue(streamOf([track()]));
      mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
      await beginCapture('loopback', { microphone: false });
      expect(mocks.openMicrophone).not.toHaveBeenCalled();
      expect(mocks.startPcmCapture).toHaveBeenCalledTimes(1);
    });

    it('the end-to-end sources never open the microphone', async () => {
      mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
      await beginCapture('synthetic');
      expect(mocks.openMicrophone).not.toHaveBeenCalled();
    });

    it('a microphone that opens after Stop is released and nothing more starts', async () => {
      const mic = track();
      const d = deferred<unknown>();
      mocks.openLoopback.mockResolvedValue(streamOf([track()]));
      mocks.openMicrophone.mockReturnValue(d.promise);
      mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
      const p = beginCapture('loopback');
      await vi.waitFor(() => expect(mocks.openMicrophone).toHaveBeenCalled());
      endCapture();
      d.resolve(streamOf([mic]));
      await p;
      expect(mic.stop as ReturnType<typeof vi.fn>).toHaveBeenCalled();
      expect(mocks.startPcmCapture).toHaveBeenCalledTimes(1);
    });
  });

  it('uses a generated tone or silence for the end-to-end sources, never the loopback', async () => {
    mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
    await beginCapture('synthetic');
    await beginCapture('silent');
    expect(mocks.openLoopback).not.toHaveBeenCalled();
    expect(mocks.startPcmCapture.mock.calls.map((c) => c[0])).toEqual([{ kind: 'tone' }, { kind: 'silence' }]);
  });

  it('stops the system-audio tracks itself when the worklet fails to start, and rethrows', async () => {
    const t = track();
    mocks.openLoopback.mockResolvedValue(streamOf([t]));
    mocks.startPcmCapture.mockRejectedValue(new Error('worklet'));
    await expect(beginCapture('loopback')).rejects.toThrow('worklet');
    expect(t.stop as ReturnType<typeof vi.fn>).toHaveBeenCalledTimes(1);
  });

  it('when the PC audio cannot be captured the microphone is still opened and the failure is rethrown', async () => {
    const t = track();
    const mic = streamOf([track()]);
    mocks.openLoopback.mockResolvedValue(streamOf([t]));
    mocks.openMicrophone.mockResolvedValue(mic);
    mocks.startPcmCapture.mockRejectedValueOnce(new Error('worklet')).mockResolvedValue({ stop: vi.fn() });
    await expect(beginCapture('loopback')).rejects.toThrow('worklet');
    expect(t.stop as ReturnType<typeof vi.fn>).toHaveBeenCalledTimes(1);
    expect(mocks.startPcmCapture).toHaveBeenLastCalledWith({ kind: 'stream', stream: mic }, expect.any(Function));
    mocks.startPcmCapture.mock.calls[1][1](new ArrayBuffer(2560));
    expect(sendMeetingAudio).toHaveBeenCalledWith(expect.anything(), 'you');
  });

  it('when the PC audio cannot be captured and the meeting has no microphone, nothing else is opened', async () => {
    mocks.openLoopback.mockRejectedValue(new Error('denied'));
    await expect(beginCapture('loopback', { microphone: false })).rejects.toThrow('denied');
    expect(mocks.openMicrophone).not.toHaveBeenCalled();
  });

  it('endCapture clears the capture before stopping it (a throwing stop cannot leave it set)', async () => {
    const stop = vi.fn(() => {
      throw new Error('boom');
    });
    mocks.startPcmCapture.mockResolvedValue({ stop });
    await beginCapture('synthetic');
    expect(() => endCapture()).toThrow('boom');
    endCapture();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('a capture superseded while the loopback was opening releases its tracks and starts nothing', async () => {
    const t = track();
    const d = deferred<unknown>();
    mocks.openLoopback.mockReturnValue(d.promise);
    const p = beginCapture('loopback');
    endCapture();
    d.resolve(streamOf([t]));
    await p;
    expect(t.stop as ReturnType<typeof vi.fn>).toHaveBeenCalled();
    expect(mocks.startPcmCapture).not.toHaveBeenCalled();
  });

  it('Stop while the loopback worklet is starting never asks for the microphone', async () => {
    mocks.openLoopback.mockResolvedValue(streamOf([track()]));
    const d = deferred<{ stop: () => void }>();
    mocks.startPcmCapture.mockReturnValueOnce(d.promise);
    const p = beginCapture('loopback');
    await Promise.resolve();
    await Promise.resolve();
    endCapture();
    d.resolve({ stop: vi.fn() });
    await p;
    expect(mocks.openMicrophone).not.toHaveBeenCalled();
  });

  it('Stop then Listen before the first capture resolves: the stale capture is stopped, the new one kept', async () => {
    const staleStop = vi.fn();
    const freshStop = vi.fn();
    const d = deferred<{ stop: () => void }>();
    mocks.startPcmCapture.mockReturnValueOnce(d.promise).mockResolvedValueOnce({ stop: freshStop });
    const first = beginCapture('synthetic');
    endCapture();
    await beginCapture('synthetic');
    d.resolve({ stop: staleStop });
    await first;
    expect(staleStop).toHaveBeenCalledTimes(1);
    expect(freshStop).not.toHaveBeenCalled();
    endCapture();
    expect(freshStop).toHaveBeenCalledTimes(1);
  });

  describe('one source at a time', () => {
    const running = async () => {
      const loop = track();
      const mic = track();
      mocks.openLoopback.mockResolvedValue(streamOf([loop]));
      mocks.openMicrophone.mockResolvedValue(streamOf([mic]));
      const stops = [vi.fn(), vi.fn()];
      mocks.startPcmCapture.mockResolvedValueOnce({ stop: stops[0] }).mockResolvedValueOnce({ stop: stops[1] });
      await beginCapture('loopback');
      return { loop, mic, stops };
    };

    it('stopping the microphone stops its worklet and its tracks and nothing of the PC audio', async () => {
      const { loop, mic, stops } = await running();
      stopSource('mic');
      expect(mic.stop as ReturnType<typeof vi.fn>).toHaveBeenCalledOnce();
      expect(stops[1]).toHaveBeenCalledOnce();
      expect(loop.stop as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
      expect(stops[0]).not.toHaveBeenCalled();
      stopSource('mic'); // twice is harmless
      expect(mic.stop as ReturnType<typeof vi.fn>).toHaveBeenCalledOnce();
    });

    it('stopping the PC audio stops its worklet and tracks and nothing of the microphone, and no frame of it is sent any more', async () => {
      const { loop, mic, stops } = await running();
      stopSource('pc');
      expect(loop.stop as ReturnType<typeof vi.fn>).toHaveBeenCalledOnce();
      expect(stops[0]).toHaveBeenCalledOnce();
      expect(mic.stop as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
      endCapture();
      expect(stops[0]).toHaveBeenCalledOnce(); // not stopped again
      expect(stops[1]).toHaveBeenCalledOnce();
    });

    it('starting a source again stops what was running of it first, opens it, and keeps the other source', async () => {
      const { loop, stops } = await running();
      const fresh = track();
      mocks.openLoopback.mockResolvedValue(streamOf([fresh]));
      const freshStop = vi.fn();
      mocks.startPcmCapture.mockResolvedValueOnce({ stop: freshStop });
      await expect(startSource('pc', { source: 'loopback' })).resolves.toBe(true);
      expect(loop.stop as ReturnType<typeof vi.fn>).toHaveBeenCalledOnce();
      expect(stops[0]).toHaveBeenCalledOnce();
      expect(stops[1]).not.toHaveBeenCalled();
      mocks.startPcmCapture.mock.calls[2][1](new ArrayBuffer(2560));
      expect(sendMeetingAudio).toHaveBeenLastCalledWith(expect.anything(), 'others');
      endCapture();
      expect(freshStop).toHaveBeenCalledOnce();
    });

    it('a source that cannot be opened rejects, and leaves nothing of it open', async () => {
      await running();
      mocks.openMicrophone.mockRejectedValue(new DOMException('x', 'NotAllowedError'));
      await expect(startSource('mic')).rejects.toThrow();
      expect(mocks.startPcmCapture).toHaveBeenCalledTimes(2);
    });

    it('the microphone is opened with the device that was chosen, and that device only', async () => {
      const mic = track();
      mocks.openMicrophone.mockResolvedValue({
        getTracks: () => [mic],
        getAudioTracks: () => [{ getSettings: () => ({ deviceId: 'b2' }) }],
      });
      mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
      await expect(startSource('mic', { deviceId: 'b2' })).resolves.toBe(true);
      expect(mocks.openMicrophone).toHaveBeenCalledWith(expect.anything(), 'b2');
      expect(mocks.setMicDeviceId).toHaveBeenCalledWith('b2');
    });

    it('a start that is stopped while it is opening releases its tracks and reports it was replaced', async () => {
      const mic = track();
      const d = deferred<unknown>();
      mocks.openMicrophone.mockReturnValue(d.promise);
      const p = startSource('mic');
      stopSource('mic');
      d.resolve(streamOf([mic]));
      await expect(p).resolves.toBe(false);
      expect(mic.stop as ReturnType<typeof vi.fn>).toHaveBeenCalled();
      expect(mocks.startPcmCapture).not.toHaveBeenCalled();
    });
  });

  describe('the saved microphone', () => {
    const deviceStream = (id: string, stop = vi.fn()) => ({
      getTracks: () => [{ stop }],
      getAudioTracks: () => [{ getSettings: () => ({ deviceId: id }) }],
    });
    const withDevices = (list: Array<{ deviceId: string; kind: string; label: string }>) => {
      vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices: vi.fn(async () => list) } });
    };
    const SAVED = { id: 'b2', label: 'Headset' };
    const list = [
      { deviceId: 'default', kind: 'audioinput', label: 'Default - Desk mic' },
      { deviceId: 'a1', kind: 'audioinput', label: 'Desk mic' },
      { deviceId: 'b2', kind: 'audioinput', label: 'Headset' },
    ];
    const start = async (saved: { id: string; label: string } | null) => {
      mocks.openLoopback.mockResolvedValue(streamOf([track()]));
      mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
      await beginCapture('loopback', { micDevice: saved });
    };

    it('without a saved device the default microphone is opened and no list is read', async () => {
      withDevices(list);
      mocks.openMicrophone.mockResolvedValue(deviceStream('default'));
      await start(null);
      expect(mocks.openMicrophone).toHaveBeenCalledOnce();
      expect(mocks.openMicrophone).toHaveBeenCalledWith(expect.anything(), undefined);
    });

    it('matches the saved device by id and reopens it, stopping the default one', async () => {
      withDevices(list);
      const stopDefault = vi.fn();
      mocks.openMicrophone
        .mockResolvedValueOnce(deviceStream('default', stopDefault))
        .mockResolvedValueOnce(deviceStream('b2'));
      await start(SAVED);
      expect(mocks.openMicrophone).toHaveBeenLastCalledWith(expect.anything(), 'b2');
      expect(stopDefault).toHaveBeenCalledOnce();
      expect(mocks.setMicDeviceId).toHaveBeenLastCalledWith('b2');
    });

    it('matches by name when the id is gone', async () => {
      withDevices(list);
      mocks.openMicrophone.mockResolvedValueOnce(deviceStream('default')).mockResolvedValueOnce(deviceStream('b2'));
      await start({ id: 'old-id', label: 'Headset' });
      expect(mocks.openMicrophone).toHaveBeenLastCalledWith(expect.anything(), 'b2');
    });

    it('keeps the default microphone when the saved device is gone', async () => {
      withDevices(list);
      const stopDefault = vi.fn();
      mocks.openMicrophone.mockResolvedValue(deviceStream('default', stopDefault));
      await start({ id: 'old-id', label: 'Gone mic' });
      expect(mocks.openMicrophone).toHaveBeenCalledOnce();
      expect(stopDefault).not.toHaveBeenCalled();
      expect(mocks.setMicDeviceId).toHaveBeenLastCalledWith('default');
    });

    it('keeps the default microphone when the saved device is listed but cannot be opened', async () => {
      withDevices(list);
      const stopDefault = vi.fn();
      mocks.openMicrophone
        .mockResolvedValueOnce(deviceStream('default', stopDefault))
        .mockRejectedValueOnce(new DOMException('x', 'OverconstrainedError'));
      await start(SAVED);
      expect(stopDefault).not.toHaveBeenCalled();
      expect(mocks.setMicDeviceId).toHaveBeenLastCalledWith('default');
    });

    it('keeps the default microphone when the list cannot be read', async () => {
      vi.stubGlobal('navigator', {
        mediaDevices: { enumerateDevices: vi.fn(async () => Promise.reject(new Error('no'))) },
      });
      mocks.openMicrophone.mockResolvedValue(deviceStream('default'));
      await start(SAVED);
      expect(mocks.openMicrophone).toHaveBeenCalledOnce();
    });
  });

  it('a silent loopback frame stays on the capture', async () => {
    mocks.openLoopback.mockResolvedValue(streamOf([track()]));
    const stop = vi.fn();
    mocks.startPcmCapture.mockResolvedValue({ stop });
    await beginCapture('loopback', { microphone: false });
    const quiet = new Int16Array(1280).buffer;
    mocks.startPcmCapture.mock.calls[0][1](quiet);
    expect(sendMeetingAudio).toHaveBeenCalledWith(quiet, 'others');
    expect(stop).not.toHaveBeenCalled();
  });
});

describe('a microphone that is unplugged', () => {
  /** A microphone track that can end by itself, as an unplugged device's does. */
  function micTrack(readyState = 'live') {
    let ended: (() => void) | null = null;
    return {
      stop: vi.fn(),
      readyState,
      addEventListener: (_type: 'ended', listener: () => void) => void (ended = listener),
      removeEventListener: () => void (ended = null),
      end: () => ended?.(),
    };
  }
  const micStream = (t: unknown) => ({ getTracks: () => [t], getAudioTracks: () => [t] });

  async function started(mic: ReturnType<typeof micTrack>) {
    const stopWorklet = vi.fn();
    mocks.openLoopback.mockResolvedValue(streamOf([track()]));
    mocks.openMicrophone.mockResolvedValue(micStream(mic));
    mocks.startPcmCapture.mockResolvedValueOnce({ stop: vi.fn() }).mockResolvedValueOnce({ stop: stopWorklet });
    const onMicFailed = vi.fn();
    await beginCapture('loopback', { onMicFailed });
    return { onMicFailed, stopWorklet };
  }

  it('is reported once, and its capture is stopped', async () => {
    const mic = micTrack();
    const t = await started(mic);
    expect(t.onMicFailed).not.toHaveBeenCalled();
    mic.end();
    mic.end();
    expect(t.onMicFailed).toHaveBeenCalledOnce();
    expect(t.stopWorklet).toHaveBeenCalledOnce();
    expect(mocks.setMicDeviceId).toHaveBeenLastCalledWith(null);
  });

  it('is not reported when the app stops it itself', async () => {
    const mic = micTrack();
    const t = await started(mic);
    stopSource('mic');
    mic.end();
    expect(t.onMicFailed).not.toHaveBeenCalled();
  });

  it('is watched too when the control switches the microphone on again', async () => {
    const mic = micTrack();
    mocks.openMicrophone.mockResolvedValue(micStream(mic));
    mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
    const onMicFailed = vi.fn();
    await expect(startSource('mic', { onMicFailed })).resolves.toBe(true);
    mic.end();
    expect(onMicFailed).toHaveBeenCalledOnce();
  });

  it('is reported when its track had already ended as it was opened', async () => {
    mocks.openMicrophone.mockResolvedValue(micStream(micTrack('ended')));
    mocks.startPcmCapture.mockResolvedValue({ stop: vi.fn() });
    const onMicFailed = vi.fn();
    await expect(startSource('mic', { onMicFailed })).resolves.toBe(false);
    expect(onMicFailed).toHaveBeenCalledOnce();
  });
});
