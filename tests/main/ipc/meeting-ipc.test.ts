import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as HandleModule from '../../../src/main/ipc/handle';
import { AUDIO_FORMAT, AUDIO_FRAME_BYTES, MAX_AUDIO_FRAME_BYTES } from '../../../src/shared/audio';
import { INVOKE_ARGS, IPC, SEND_ARGS } from '../../../src/shared/ipc-contract';
import { fakeMeetingApi } from '../../helpers/meeting-fakes';
import { NOT_FROM_THIS_WINDOW } from '../../../src/main/ipc/handle';
import { MSG_NOTHING_HEARD } from '../../../src/main/services/meeting/meeting-types';

const h = vi.hoisted(() => ({
  on: new Map<string, (e: unknown, ...a: unknown[]) => void>(),
  handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  ipcMain: {
    on: (c: string, f: (e: unknown, ...a: unknown[]) => void) => void h.on.set(c, f),
    handle: (c: string, f: (e: unknown, ...a: unknown[]) => Promise<unknown>) => void h.handle.set(c, f),
  },
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return [];
    }
  },
  dialog: {},
  shell: {},
  clipboard: {},
  safeStorage: {},
}));

describe('the audio channel schema', () => {
  const schema = SEND_ARGS[IPC.sendMeetingAudio];
  const ok = (frame: unknown, format: unknown = AUDIO_FORMAT, source: unknown = 'others'): boolean =>
    schema.safeParse([format, frame, source]).success;

  it('accepts a bounded, even-sized ArrayBuffer in the one declared format', () => {
    expect(ok(new ArrayBuffer(AUDIO_FRAME_BYTES))).toBe(true);
    expect(ok(new ArrayBuffer(2))).toBe(true);
    expect(ok(new ArrayBuffer(MAX_AUDIO_FRAME_BYTES))).toBe(true);
  });

  it('accepts only the two source tags', () => {
    const f = new ArrayBuffer(AUDIO_FRAME_BYTES);
    expect(ok(f, AUDIO_FORMAT, 'others')).toBe(true);
    expect(ok(f, AUDIO_FORMAT, 'you')).toBe(true);
    for (const bad of ['', 'me', 'YOU', 'both', 1, null, undefined])
      expect(schema.safeParse([AUDIO_FORMAT, f, bad]).success).toBe(false);
  });

  it('rejects every other payload', () => {
    const bad: [string, unknown][] = [
      ['a string', 'AAAA'],
      ['base64 text of a real frame', Buffer.alloc(AUDIO_FRAME_BYTES).toString('base64')],
      ['a number array', [1, 2, 3, 4]],
      ['an object with a length', { length: AUDIO_FRAME_BYTES }],
      ['null', null],
      ['undefined', undefined],
      ['a Uint8Array', new Uint8Array(AUDIO_FRAME_BYTES)],
      ['an Int16Array', new Int16Array(AUDIO_FRAME_BYTES / 2)],
      ['a Float32Array (wrong sample format)', new Float32Array(640)],
      ['a Node Buffer', Buffer.alloc(AUDIO_FRAME_BYTES)],
      ['a SharedArrayBuffer', new SharedArrayBuffer(AUDIO_FRAME_BYTES)],
      ['an empty buffer', new ArrayBuffer(0)],
      ['an odd number of bytes', new ArrayBuffer(AUDIO_FRAME_BYTES + 1)],
      ['an oversize frame', new ArrayBuffer(MAX_AUDIO_FRAME_BYTES + 2)],
      ['a megabyte', new ArrayBuffer(1_000_000)],
    ];
    for (const [label, value] of bad) expect(ok(value), label).toBe(false);
  });

  it('rejects another format tag, a missing frame and extra arguments', () => {
    expect(ok(new ArrayBuffer(AUDIO_FRAME_BYTES), 'pcm_f32le_48000_mono')).toBe(false);
    expect(schema.safeParse([undefined, new ArrayBuffer(AUDIO_FRAME_BYTES)]).success).toBe(false); // not via ok(): a default parameter would turn undefined into the real tag
    expect(schema.safeParse([AUDIO_FORMAT]).success).toBe(false);
    expect(schema.safeParse([AUDIO_FORMAT, new ArrayBuffer(AUDIO_FRAME_BYTES), 'others', 'extra']).success).toBe(false);
    expect(schema.safeParse([AUDIO_FORMAT, new ArrayBuffer(AUDIO_FRAME_BYTES)]).success).toBe(false); // the source tag is required
  });

  it('the invoke channels take no arguments from the window, except the request id and the input flag', () => {
    expect(INVOKE_ARGS[IPC.meetingStart].safeParse([]).success).toBe(true);
    expect(INVOKE_ARGS[IPC.meetingStart].safeParse(['C:\\project']).success).toBe(false);
    expect(INVOKE_ARGS[IPC.meetingStop].safeParse([]).success).toBe(true);
    expect(INVOKE_ARGS[IPC.meetingStatus].safeParse([]).success).toBe(true);
    expect(INVOKE_ARGS[IPC.meetingAsk].safeParse([1]).success).toBe(true);
    expect(INVOKE_ARGS[IPC.meetingAsk].safeParse(['1']).success).toBe(false);
    expect(INVOKE_ARGS[IPC.meetingAsk].safeParse([1, true]).success).toBe(true);
    expect(INVOKE_ARGS[IPC.meetingAsk].safeParse([1, 'auto']).success).toBe(false);
    expect(INVOKE_ARGS[IPC.meetingAsk].safeParse([1, true, 'x']).success).toBe(false);
    expect(INVOKE_ARGS[IPC.meetingAsk].safeParse([0]).success).toBe(false);
    expect(INVOKE_ARGS[IPC.overlayAskInput].safeParse([true]).success).toBe(true);
    expect(INVOKE_ARGS[IPC.overlayAskInput].safeParse(['yes']).success).toBe(false);
  });
});

describe('the meeting handlers', () => {
  const OVERLAY = 1;
  const SETTINGS_WINDOW = 2;
  const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
  const page = (name: string) => pathToFileURL(join(rendererDir, name, 'index.html')).href;
  const event = (senderId: number, url = page('overlay')) => ({
    sender: { id: senderId, isDestroyed: () => false, send: vi.fn() },
    senderFrame: { url, parent: null },
  });

  function fakeMeeting() {
    return {
      ...fakeMeetingApi(),
      start: vi.fn(async () => ({ ok: true as const, source: 'loopback' as const })),
      stop: vi.fn(),
      status: vi.fn(() => ({ state: 'listening' as const })),
      acceptAudio: vi.fn(() => true),
      askInput: vi.fn(),
      beginAsk: vi.fn(),
    };
  }

  let meeting: ReturnType<typeof fakeMeeting>;
  beforeEach(async () => {
    vi.resetModules();
    h.on.clear();
    h.handle.clear();
    meeting = fakeMeeting();
    const handleMod = await import('../../../src/main/ipc/handle');
    handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
    handleMod.setWindowIds({ main: () => SETTINGS_WINDOW, bar: () => OVERLAY });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const mod = await import('../../../src/main/ipc/meeting');
    mod.registerMeetingIpc(meeting as never, () => OVERLAY);
  });

  const frame = new ArrayBuffer(AUDIO_FRAME_BYTES);
  const audio = (e: unknown, ...args: unknown[]) => h.on.get(IPC.sendMeetingAudio)!(e, ...args);
  const invoke = (channel: string, e: unknown, ...args: unknown[]) => h.handle.get(channel)!(e, ...args);

  it('passes a frame from the overlay to the service', () => {
    audio(event(OVERLAY), AUDIO_FORMAT, frame, 'others');
    expect(meeting.acceptAudio).toHaveBeenCalledExactlyOnceWith(OVERLAY, frame, 'others');
    audio(event(OVERLAY), AUDIO_FORMAT, frame, 'you');
    expect(meeting.acceptAudio).toHaveBeenLastCalledWith(OVERLAY, frame, 'you');
    audio(event(OVERLAY), AUDIO_FORMAT, frame, 'someone');
    expect(meeting.acceptAudio).toHaveBeenCalledTimes(2);
  });

  it('drops a frame from another window, even a page of ours', () => {
    audio(event(SETTINGS_WINDOW, page('app')), AUDIO_FORMAT, frame, 'others');
    expect(meeting.acceptAudio).not.toHaveBeenCalled();
  });

  it('drops a frame from a foreign frame, and a frame that is not audio', () => {
    audio(event(OVERLAY, 'https://evil.example/'), AUDIO_FORMAT, frame, 'others');
    audio(event(OVERLAY), AUDIO_FORMAT, new Uint8Array(AUDIO_FRAME_BYTES), 'others');
    audio(event(OVERLAY), AUDIO_FORMAT, 'AAAA', 'others');
    audio(event(OVERLAY), AUDIO_FORMAT, new ArrayBuffer(MAX_AUDIO_FRAME_BYTES + 2), 'others');
    audio(event(OVERLAY), 'wav', frame, 'others');
    expect(meeting.acceptAudio).not.toHaveBeenCalled();
  });

  it('start, ask and the input flag work only from the overlay', async () => {
    await expect(invoke(IPC.meetingStart, event(SETTINGS_WINDOW, page('app')))).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    await expect(invoke(IPC.meetingAsk, event(SETTINGS_WINDOW, page('app')), 1)).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    await expect(invoke(IPC.overlayAskInput, event(SETTINGS_WINDOW, page('app')), true)).rejects.toThrow(
      NOT_FROM_THIS_WINDOW,
    );
    expect(meeting.start).not.toHaveBeenCalled();
    expect(meeting.askInput).not.toHaveBeenCalled();
    await expect(invoke(IPC.meetingStart, event(OVERLAY))).resolves.toEqual({ source: 'loopback' });
    expect(meeting.start).toHaveBeenCalledWith(OVERLAY);
  });

  it('Stop works from any of our pages, the overlay or the settings window (stopping is always safe)', async () => {
    await invoke(IPC.meetingStop, event(OVERLAY));
    await invoke(IPC.meetingStop, event(SETTINGS_WINDOW, page('app')));
    expect(meeting.stop).toHaveBeenCalledTimes(2);
  });

  it('Stop from a foreign frame is refused by the wrapper', async () => {
    await expect(invoke(IPC.meetingStop, event(OVERLAY, 'https://evil.example/'))).rejects.toThrow(
      'IPC meeting:stop: sender not allowed',
    );
    expect(meeting.stop).not.toHaveBeenCalled();
  });

  it("start tells the window why it was refused, in the service's own words", async () => {
    meeting.start.mockResolvedValueOnce({ ok: false, message: 'Add a Deepgram key to listen to meetings.' } as never);
    await expect(invoke(IPC.meetingStart, event(OVERLAY))).rejects.toThrow('Add a Deepgram key to listen to meetings.');
  });

  it('status may be read from any of our pages', async () => {
    await expect(invoke(IPC.meetingStatus, event(SETTINGS_WINDOW, page('app')))).resolves.toEqual({
      state: 'listening',
    });
  });
});

describe('the overlay id is read on every call', () => {
  const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
  const overlayPage = pathToFileURL(join(rendererDir, 'overlay', 'index.html')).href;
  const event = (senderId: number) => ({
    sender: { id: senderId, isDestroyed: () => false, send: vi.fn() },
    senderFrame: { url: overlayPage, parent: null },
  });
  const frame = new ArrayBuffer(AUDIO_FRAME_BYTES);
  let current: number | null;
  let meeting: ReturnType<typeof liveFake>;
  let mod: typeof HandleModule;

  function liveFake() {
    return {
      ...fakeMeetingApi(),
      start: vi.fn(async () => ({ ok: true as const, source: 'loopback' as const })),
      stop: vi.fn(),
      status: vi.fn(() => ({ state: 'listening' as const })),
      acceptAudio: vi.fn(() => true),
      askInput: vi.fn(() => null),
      beginAsk: vi.fn(),
    };
  }

  beforeEach(async () => {
    vi.resetModules();
    h.on.clear();
    h.handle.clear();
    current = 1;
    meeting = liveFake();
    mod = await import('../../../src/main/ipc/handle');
    mod.setSenderPolicy({ devOrigin: null, rendererDir });
    mod.setWindowIds({ main: () => 2, bar: () => current });
    vi.spyOn(console, 'error')
      .mockImplementation(() => undefined)
      .mockClear();
    (await import('../../../src/main/ipc/meeting')).registerMeetingIpc(meeting as never, () => current);
  });

  const audio = (e: unknown) => h.on.get(IPC.sendMeetingAudio)!(e, AUDIO_FORMAT, frame, 'others');
  const invoke = (channel: string, e: unknown, ...args: unknown[]) => h.handle.get(channel)!(e, ...args);
  const refused = NOT_FROM_THIS_WINDOW;

  it('with no overlay, start, ask and the input flag are refused and audio is dropped', async () => {
    current = null;
    await expect(invoke(IPC.meetingStart, event(1))).rejects.toThrow(refused);
    await expect(invoke(IPC.meetingAsk, event(1), 1)).rejects.toThrow(refused);
    await expect(invoke(IPC.overlayAskInput, event(1), true)).rejects.toThrow(refused);
    audio(event(1));
    expect(meeting.start).not.toHaveBeenCalled();
    expect(meeting.askInput).not.toHaveBeenCalled();
    expect(meeting.acceptAudio).not.toHaveBeenCalled();
  });

  it('when the overlay is re-created under another id, the old id is refused and the new one accepted', async () => {
    await invoke(IPC.meetingStart, event(1));
    audio(event(1));
    expect(meeting.start).toHaveBeenLastCalledWith(1);
    expect(meeting.acceptAudio).toHaveBeenCalledTimes(1);
    current = 3;
    await expect(invoke(IPC.meetingStart, event(1))).rejects.toThrow(refused);
    await expect(invoke(IPC.meetingAsk, event(1), 1)).rejects.toThrow(refused);
    await expect(invoke(IPC.overlayAskInput, event(1), true)).rejects.toThrow(refused);
    audio(event(1));
    expect(meeting.acceptAudio).toHaveBeenCalledTimes(1);
    await invoke(IPC.meetingStart, event(3));
    audio(event(3));
    expect(meeting.start).toHaveBeenLastCalledWith(3);
    expect(meeting.acceptAudio).toHaveBeenLastCalledWith(3, frame, 'others');
  });

  it('counts audio it did not pass on: from a window that is not the bar, and frames the service refuses', () => {
    audio(event(2));
    audio(event(2));
    expect(mod.droppedSendReasonCount(IPC.sendMeetingAudio, 'audience')).toBe(2);
    meeting.acceptAudio.mockReturnValueOnce(false);
    audio(event(1));
    expect(mod.droppedSendReasonCount(IPC.sendMeetingAudio, 'refused')).toBe(1);
    audio(event(1));
    expect(mod.droppedSendReasonCount(IPC.sendMeetingAudio, 'refused')).toBe(1);
    expect(mod.droppedSendCount(IPC.sendMeetingAudio)).toBe(3);
    // each reason is logged once, in fixed words
    expect((console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]))).toEqual([
      '[ipc] meeting:audio dropped a message: audience',
      '[ipc] meeting:audio dropped a message: refused',
    ]);
  });
});

describe('answer:question (the heard question reaches the bar before the answer)', () => {
  async function load() {
    vi.resetModules();
    return import('../../../src/main/services/meeting/meeting-ask');
  }
  const target = () => {
    const events: [string, unknown][] = [];
    return {
      events,
      wc: { id: 2, isDestroyed: () => false, send: vi.fn((c: string, p?: unknown) => void events.push([c, p])) },
    };
  };
  const meetingFake = () => ({
    ...fakeMeetingApi(),
    status: vi.fn(() => ({ state: 'listening' as const })),
    askInput: vi.fn(() => ({ query: 'where is claimJobs', heard: ['where is claimJobs'] })),
    beginAsk: vi.fn(() => ({ firstToken: vi.fn(), noteAnswer: vi.fn() })),
    takeAutoInput: vi.fn(() => ({ query: 'how does claimJobs retry', heard: ['how does claimJobs retry'] })),
  });

  it('is sent with the request id and taken question before the first answer event, hotkey or automatic', async () => {
    const { meetingAsk } = await load();
    for (const auto of [false, true]) {
      const { events, wc } = target();
      const stream = vi.fn(async (w: { send(c: string, p?: unknown): void }, o: { requestId: number }) => {
        w.send('answer:delta', { requestId: o.requestId, text: 'x' });
        return { kind: 'done' as const };
      });
      await meetingAsk(
        wc as never,
        9,
        { meeting: meetingFake(), activeProject: () => 'p', stream: stream as never, ask: vi.fn() as never },
        auto,
      );
      expect(events.map((e) => e[0])).toEqual(['answer:question', 'answer:delta']);
      expect(events[0][1]).toEqual({
        requestId: 9,
        question: auto ? 'how does claimJobs retry' : 'where is claimJobs',
      });
    }
  });

  it('is not sent when the ask is refused, nor for a typed ask', async () => {
    const { meetingAsk } = await load();
    const { events, wc } = target();
    const m = meetingFake();
    m.askInput.mockReturnValue(null as never);
    await expect(
      meetingAsk(wc as never, 1, {
        meeting: m,
        activeProject: () => 'p',
        stream: vi.fn() as never,
        ask: vi.fn() as never,
        cancelRunning: vi.fn(),
      }),
    ).resolves.toEqual({ kind: 'error', message: MSG_NOTHING_HEARD, reason: 'nothing-heard' });
    expect(events).toEqual([]);
    // A typed ask goes through streamAsk (ask:start), which never sends it.
    const { streamAsk } = await import('../../../src/main/services/ask/ask-stream');
    const { askTracker } = await import('../../../src/main/services/ask/ask-tracker');
    const typed = target();
    const ask = async (o: { sink: { delta(t: string): void; done(d: unknown): void } }): Promise<void> => {
      o.sink.delta('a');
      o.sink.done({ usage: null, text: 'a', notFound: null, references: [] });
    };
    await streamAsk(
      typed.wc as never,
      { projectId: 'p', question: 'typed', requestId: 3 },
      { tracker: askTracker, ask: ask as never },
    );
    expect(typed.events.map((e) => e[0])).not.toContain('answer:question');
  });
});
