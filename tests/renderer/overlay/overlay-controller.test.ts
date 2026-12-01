import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeetingStatus, MeetingTranscript, Settings } from '../../../src/shared/types';

const capture = vi.hoisted(() => ({
  beginCapture: vi.fn(),
  endCapture: vi.fn(),
  startSource: vi.fn(),
  stopSource: vi.fn(),
}));
vi.mock('../../../src/renderer/overlay/audio/meeting-capture', () => capture);

import {
  captureWanted,
  chooseMicrophone,
  initController,
  pressSource,
  startMeeting,
  stopMeeting,
} from '../../../src/renderer/overlay/controller';
import { useOverlayStore } from '../../../src/renderer/overlay/store';
import { MSG_AGREE_RUNNING } from '../../../src/shared/constants';

let onState: (m: MeetingStatus) => void = () => undefined;
let onTranscript: (t: MeetingTranscript) => void = () => undefined;
let onPaused: () => void = () => undefined;
let onQuestion: (e: { requestId: number; question: string }) => void = () => undefined;
const api = {
  settingsGet: vi.fn(),
  onSettingsChanged: vi.fn(),
  onMeetingState: vi.fn((cb: (m: MeetingStatus) => void) => {
    onState = cb;
    return () => undefined;
  }),
  onMeetingTranscript: vi.fn((cb: (t: MeetingTranscript) => void) => {
    onTranscript = cb;
    return () => undefined;
  }),
  meetingStatus: vi.fn(),
  meetingStart: vi.fn(),
  meetingStop: vi.fn(),
  meetingCaptureFailed: vi.fn(),
  onAutoPaused: vi.fn((cb: () => void) => {
    onPaused = cb;
    return () => undefined;
  }),
  onAnswerQuestion: vi.fn((cb: (e: { requestId: number; question: string }) => void) => {
    onQuestion = cb;
    return () => undefined;
  }),
};

function deferred(): { promise: Promise<void>; resolve(): void; reject(e: unknown): void } {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
function deferredValue<T>(): { promise: Promise<T>; resolve(v: T): void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  vi.clearAllMocks();
  (globalThis as unknown as { window: unknown }).window = { howdunnit: api };
  api.settingsGet.mockResolvedValue({} as Settings);
  api.meetingStatus.mockResolvedValue({ state: 'idle' });
  api.meetingStart.mockResolvedValue({ source: 'synthetic', microphone: true, meetingId: 1 });
  api.meetingStop.mockResolvedValue(undefined);
  api.meetingCaptureFailed.mockResolvedValue(undefined);
  capture.beginCapture.mockReset();
  capture.endCapture.mockReset();
  capture.beginCapture.mockResolvedValue(undefined);
  useOverlayStore.setState({ meeting: { state: 'idle' }, turns: [], heardQuestions: {} });
  useOverlayStore.getState().resetNotices();
  await initController();
  await stopMeeting(); // the controller keeps module state between tests: start each from nothing
  useOverlayStore.setState({ meeting: { state: 'idle' } });
  useOverlayStore.getState().resetNotices();
  capture.endCapture.mockClear();
  api.meetingStop.mockClear();
  api.meetingCaptureFailed.mockClear();
});

const live = (meetingId: number, microphone = true): MeetingStatus => ({ state: 'listening', meetingId, microphone });
const connecting = (meetingId: number): MeetingStatus => ({ state: 'starting', meetingId, microphone: true });

describe('overlay controller', () => {
  it('starts the capture for the source main chose', async () => {
    onState(live(1));
    await startMeeting();
    expect(capture.beginCapture).toHaveBeenCalledWith('synthetic', expect.objectContaining({ microphone: true }));
    expect(api.meetingCaptureFailed).not.toHaveBeenCalled();
    expect(useOverlayStore.getState().notices).toEqual([]);
  });

  it('passes the microphone value main read for the dialog to the capture, not its own copy of the setting', async () => {
    useOverlayStore.getState().setSettings({ meeting: { autoAnswer: true, microphone: true } } as Settings);
    onState(live(1));
    api.meetingStart.mockResolvedValue({ source: 'synthetic', microphone: false, meetingId: 1 });
    await startMeeting();
    expect(capture.beginCapture).toHaveBeenLastCalledWith('synthetic', expect.objectContaining({ microphone: false }));
    onState({ state: 'idle' });
    onState(live(2));
    api.meetingStart.mockResolvedValue({ source: 'synthetic', microphone: true, meetingId: 2 });
    await startMeeting();
    expect(capture.beginCapture).toHaveBeenLastCalledWith('synthetic', expect.objectContaining({ microphone: true }));
  });

  it('a capture that cannot start tells main once and marks PC audio unavailable, without retrying', async () => {
    onState(live(1));
    capture.beginCapture.mockRejectedValue(new Error('denied'));
    await startMeeting();
    expect(api.meetingCaptureFailed).toHaveBeenCalledTimes(1);
    expect(useOverlayStore.getState().failed.pc).toBe(true);
    expect(useOverlayStore.getState().notices).toEqual(['pc-unavailable']);
    expect(capture.endCapture).not.toHaveBeenCalled();
    onState(live(1)); // the same listening status again: main's events do not start the capture a second time
    await tick();
    expect(capture.beginCapture).toHaveBeenCalledTimes(1);
    expect(api.meetingCaptureFailed).toHaveBeenCalledTimes(1);
    onState({ state: 'idle' }); // the meeting ends later: the capture that is there is ended
    expect(capture.endCapture).toHaveBeenCalledTimes(1);
  });

  it('a reply for a meeting that main already ended starts nothing', async () => {
    onState({ state: 'idle' });
    await startMeeting();
    expect(capture.beginCapture).not.toHaveBeenCalled();
  });

  it('every state that is not listening ends the capture; idle also drops the turns', async () => {
    onState(live(1));
    await startMeeting();
    onTranscript({ turns: [{ index: 0, text: 'x', final: true, speaker: 'others', endedAt: 1 }] });
    expect(useOverlayStore.getState().turns).toHaveLength(1);
    expect(capture.endCapture).not.toHaveBeenCalled();
    onState({ state: 'error', message: 'gone' });
    expect(capture.endCapture).toHaveBeenCalledTimes(1);
    expect(useOverlayStore.getState().turns).toHaveLength(1);
    onState({ state: 'idle' });
    expect(useOverlayStore.getState().turns).toHaveLength(0);
  });

  it('idle also drops the heard questions kept for the answer card, and no other state does', () => {
    onQuestion({ requestId: 4, question: 'Who owns it?' });
    onState({ state: 'error', message: 'gone' });
    expect(useOverlayStore.getState().heardQuestions).toEqual({ 4: 'Who owns it?' });
    onState({ state: 'idle' });
    expect(useOverlayStore.getState().heardQuestions).toEqual({});
  });

  it('a socket error while the capture is starting is not reported as a capture failure and is not turned into idle', async () => {
    onState(live(1));
    const d = deferred();
    capture.beginCapture.mockReturnValue(d.promise);
    const started = startMeeting();
    await tick();
    onState({ state: 'error', message: 'The speech service disconnected.' });
    d.reject(new Error('aborted'));
    await started;
    expect(capture.endCapture).toHaveBeenCalledTimes(1);
    expect(api.meetingCaptureFailed).not.toHaveBeenCalled();
    expect(useOverlayStore.getState().notices).toEqual([]);
  });

  it('a capture that fails after main ended its meeting cannot cancel the next meeting', async () => {
    onState(live(1));
    const d = deferred();
    capture.beginCapture.mockReturnValue(d.promise);
    const a = startMeeting();
    await tick();
    onState({ state: 'error', message: 'The speech service disconnected.' });
    onState(connecting(2)); // the user pressed Listen again: meeting B is connecting
    d.reject(new Error('aborted'));
    await a;
    expect(api.meetingCaptureFailed).not.toHaveBeenCalled();
    expect(useOverlayStore.getState().notices).toEqual([]);
  });

  it('a capture that fails after Stop is not blamed on anything', async () => {
    onState(live(1));
    const d = deferred();
    capture.beginCapture.mockReturnValue(d.promise);
    const a = startMeeting();
    await tick();
    await stopMeeting();
    api.meetingStop.mockClear();
    d.reject(new Error('aborted'));
    await a;
    expect(api.meetingCaptureFailed).not.toHaveBeenCalled();
    expect(useOverlayStore.getState().notices).toEqual([]);
  });

  it('Stop then Listen while the first capture is still starting: the stale failure is not blamed on the new meeting', async () => {
    onState(live(1));
    const first = deferred();
    capture.beginCapture.mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
    const a = startMeeting();
    await tick();
    await stopMeeting();
    api.meetingStart.mockResolvedValue({ source: 'synthetic', microphone: true, meetingId: 2 });
    onState(live(2));
    const b = startMeeting();
    await tick();
    capture.endCapture.mockClear();
    api.meetingStop.mockClear();
    first.reject(new Error('stale'));
    await Promise.all([a, b]);
    expect(api.meetingCaptureFailed).not.toHaveBeenCalled();
    expect(useOverlayStore.getState().notices).toEqual([]);
    expect(capture.endCapture).not.toHaveBeenCalled();
  });

  it('a stale capture that succeeds late does not end the newer capture', async () => {
    onState(live(1));
    const first = deferred();
    capture.beginCapture.mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
    const a = startMeeting();
    await tick();
    await stopMeeting();
    api.meetingStart.mockResolvedValue({ source: 'synthetic', microphone: true, meetingId: 2 });
    onState(live(2));
    await startMeeting();
    capture.endCapture.mockClear();
    first.resolve();
    await a;
    expect(capture.endCapture).not.toHaveBeenCalled();
  });

  it('Stop reaches main even when ending the capture throws', async () => {
    capture.endCapture.mockImplementation(() => {
      throw new Error('disconnect failed');
    });
    await expect(stopMeeting()).rejects.toThrow('disconnect failed');
    expect(api.meetingStop).toHaveBeenCalledTimes(1);
  });
});

describe('captureWanted', () => {
  const s = { meetingId: 4 };
  it.each([
    [{ state: 'listening', meetingId: 4 }, s, true],
    [{ state: 'listening', meetingId: 5 }, s, false],
    [{ state: 'listening' }, s, false],
    [{ state: 'listening', meetingId: 4 }, null, false],
    [{ state: 'starting', meetingId: 4 }, s, false],
    [{ state: 'idle' }, s, false],
    [{ state: 'error', message: 'x' }, s, false],
  ] as [MeetingStatus, { meetingId: number } | null, boolean][])('%j with %j is %s', (meeting, started, wanted) => {
    expect(captureWanted(meeting, started)).toBe(wanted);
  });
});

describe('overlay controller: the start reply and the state events in either order', () => {
  const reply = (meetingId: number) => ({ source: 'synthetic', microphone: true, meetingId });
  const listening = (meetingId: number): MeetingStatus => ({ state: 'listening', meetingId, microphone: true });
  const starting = (meetingId: number): MeetingStatus => ({ state: 'starting', meetingId, microphone: true });

  it('events first: starting, listening, then the reply starts one capture and ends nothing', async () => {
    api.meetingStart.mockResolvedValue(reply(1));
    onState(starting(1));
    onState(listening(1));
    await startMeeting();
    expect(capture.beginCapture).toHaveBeenCalledTimes(1);
    expect(capture.beginCapture).toHaveBeenCalledWith('synthetic', expect.objectContaining({ microphone: true }));
    expect(capture.endCapture).not.toHaveBeenCalled();
  });

  it('reply first: the reply, then starting, then listening starts one capture and ends nothing', async () => {
    api.meetingStart.mockResolvedValue(reply(1));
    await startMeeting();
    onState(starting(1));
    onState(listening(1));
    await tick();
    expect(capture.beginCapture).toHaveBeenCalledTimes(1);
    expect(capture.endCapture).not.toHaveBeenCalled();
  });

  it('reply first with a slow capture that settles after both events: the capture is kept', async () => {
    api.meetingStart.mockResolvedValue(reply(1));
    const d = deferred();
    capture.beginCapture.mockReturnValue(d.promise);
    const p = startMeeting();
    await tick();
    onState(starting(1));
    onState(listening(1));
    await tick();
    d.resolve();
    await p;
    await tick();
    expect(capture.beginCapture).toHaveBeenCalledTimes(1);
    expect(capture.endCapture).not.toHaveBeenCalled();
  });

  it('reply, then the idle of an earlier meeting, then starting and listening of this one: the capture starts', async () => {
    api.meetingStart.mockResolvedValue(reply(2));
    await startMeeting();
    onState({ state: 'idle' });
    onState(starting(2));
    onState(listening(2));
    await tick();
    expect(capture.beginCapture).toHaveBeenCalledTimes(1);
    expect(capture.endCapture).not.toHaveBeenCalled();
  });

  it('a listening event for another meeting than the reply names does not start a capture', async () => {
    api.meetingStart.mockResolvedValue(reply(3));
    await startMeeting();
    onState(listening(2));
    await tick();
    expect(capture.beginCapture).not.toHaveBeenCalled();
  });

  it('a meeting that is listening in main with no start reply held by this page captures nothing (page reload)', async () => {
    api.meetingStatus.mockResolvedValue(listening(7));
    await initController();
    onState(listening(7));
    await tick();
    expect(capture.beginCapture).not.toHaveBeenCalled();
  });

  it.each([
    ['idle', { state: 'idle' }],
    ['error', { state: 'error', message: 'gone' }],
  ] as [string, MeetingStatus][])(
    '%s after the capture is running ends it once; idle clears the turns',
    async (name, next) => {
      api.meetingStart.mockResolvedValue(reply(1));
      onState(listening(1));
      await startMeeting();
      onTranscript({ turns: [{ index: 0, text: 'x', final: true, speaker: 'others', endedAt: 1 }] });
      onState(next);
      onState(next);
      expect(capture.endCapture).toHaveBeenCalledTimes(1);
      expect(useOverlayStore.getState().turns).toHaveLength(name === 'idle' ? 0 : 1);
    },
  );

  it('Stop while the capture is still starting ends it and tells main once; the late settle is quiet', async () => {
    api.meetingStart.mockResolvedValue(reply(1));
    onState(listening(1));
    const d = deferred();
    capture.beginCapture.mockReturnValue(d.promise);
    const p = startMeeting();
    await tick();
    await stopMeeting();
    expect(capture.endCapture).toHaveBeenCalledTimes(1);
    expect(api.meetingStop).toHaveBeenCalledTimes(1);
    onState({ state: 'idle' });
    d.resolve();
    await p;
    expect(api.meetingStop).toHaveBeenCalledTimes(1);
    expect(useOverlayStore.getState().notices).toEqual([]);
  });

  it('Stop before the reply arrives: a reply that comes after it starts nothing once main says idle', async () => {
    const r = deferredValue<ReturnType<typeof reply>>();
    api.meetingStart.mockReturnValue(r.promise);
    const p = startMeeting();
    await stopMeeting();
    onState({ state: 'idle' });
    r.resolve(reply(1));
    await p;
    await tick();
    expect(capture.beginCapture).not.toHaveBeenCalled();
    expect(api.meetingStop).toHaveBeenCalledTimes(1);
  });

  it('a second start call while one is running leaves the first capture alone', async () => {
    api.meetingStart.mockResolvedValueOnce(reply(1)).mockRejectedValueOnce(new Error(MSG_AGREE_RUNNING));
    onState(listening(1));
    await startMeeting();
    await startMeeting();
    expect(capture.beginCapture).toHaveBeenCalledTimes(1);
    expect(capture.endCapture).not.toHaveBeenCalled();
    expect(api.meetingCaptureFailed).not.toHaveBeenCalled();
  });

  it('a start that is rejected captures nothing and shows nothing (main closes the bar and the main window says why)', async () => {
    api.meetingStart.mockRejectedValue(new Error('The meeting was not started.'));
    await startMeeting();
    expect(capture.beginCapture).not.toHaveBeenCalled();
    expect(useOverlayStore.getState().notices).toEqual([]);
    expect(api.meetingCaptureFailed).not.toHaveBeenCalled();
    expect(api.meetingStop).not.toHaveBeenCalled();
  });

  it('a capture that throws tells main, marks PC audio unavailable and leaves nothing running', async () => {
    api.meetingStart.mockResolvedValue(reply(1));
    capture.beginCapture.mockRejectedValue(new Error('denied'));
    await startMeeting();
    onState(starting(1));
    onState(listening(1));
    await tick();
    expect(api.meetingCaptureFailed).toHaveBeenCalledTimes(1);
    expect(useOverlayStore.getState().notices).toEqual(['pc-unavailable']);
    onState({ state: 'idle' });
    expect(capture.beginCapture).toHaveBeenCalledTimes(1);
  });
});

describe('overlay controller: the bar page', () => {
  it('the capture failure is reported once even if the state events repeat afterwards', async () => {
    api.meetingStart.mockResolvedValue({ source: 'synthetic', microphone: true, meetingId: 1 });
    capture.beginCapture.mockRejectedValue(new Error('denied'));
    onState({ state: 'listening', meetingId: 1, microphone: true });
    await startMeeting();
    onState({ state: 'listening', meetingId: 1, microphone: true });
    onState({ state: 'idle' });
    await tick();
    expect(api.meetingCaptureFailed).toHaveBeenCalledTimes(1);
    expect(api.meetingStop).not.toHaveBeenCalled();
  });

  it('counts the meeting from the moment the page sees listening, and not again for a repeated listening event', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(10_000);
      onState({ state: 'starting', meetingId: 1, microphone: true });
      expect(useOverlayStore.getState().listeningSince).toBeNull();
      vi.setSystemTime(12_000);
      onState({ state: 'listening', meetingId: 1, microphone: true });
      expect(useOverlayStore.getState().listeningSince).toBe(12_000);
      vi.setSystemTime(20_000);
      onState({ state: 'listening', meetingId: 1, microphone: true });
      expect(useOverlayStore.getState().listeningSince).toBe(12_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a pause of automatic answers is kept for the bar to show', () => {
    expect(useOverlayStore.getState().autoPaused).toBe(false);
    onPaused();
    expect(useOverlayStore.getState().autoPaused).toBe(true);
  });

  it('the question main took for an answer is kept by request id, before or after other answer events', () => {
    onQuestion({ requestId: 41, question: 'How does the retry back off?' });
    expect(useOverlayStore.getState().heardQuestions[41]).toBe('How does the retry back off?');
    onState({ state: 'listening', meetingId: 1, microphone: true });
    onQuestion({ requestId: 42, question: 'Who owns the queue?' });
    const known = useOverlayStore.getState().heardQuestions;
    expect(known[41]).toBe('How does the retry back off?');
    expect(known[42]).toBe('Who owns the queue?');
  });
});

describe('the notice lines that bring a collapsed bar back', () => {
  beforeEach(() => {
    useOverlayStore.getState().resetNotices();
    useOverlayStore.setState({ noticeSeq: 0 });
  });

  it('counts a change to lines that say something, not the same lines again and not the lines going away', () => {
    const { setMainNotices } = useOverlayStore.getState();
    setMainNotices(['mic-unavailable']);
    expect(useOverlayStore.getState().noticeSeq).toBe(1);
    setMainNotices(['mic-unavailable']);
    expect(useOverlayStore.getState().noticeSeq).toBe(1);
    setMainNotices(['pc-unavailable', 'mic-unavailable']);
    expect(useOverlayStore.getState().noticeSeq).toBe(2);
    setMainNotices([]);
    expect(useOverlayStore.getState().noticeSeq).toBe(2);
    expect(useOverlayStore.getState().notices).toEqual([]);
  });

  it('a transcript that carries the code again with every turn is not news each time, and one without it clears the line', async () => {
    api.meetingStatus.mockResolvedValue({ state: 'listening', microphone: true });
    await initController();
    const turn = { turns: [], notice: 'x', noticeCode: 'mic-unavailable' } as unknown as MeetingTranscript;
    onTranscript(turn);
    onTranscript(turn);
    onTranscript(turn);
    expect(useOverlayStore.getState().noticeSeq).toBe(1);
    expect(useOverlayStore.getState().notices).toEqual(['mic-unavailable']);
    onTranscript({ turns: [] }); // the state it described ended
    expect(useOverlayStore.getState().notices).toEqual([]);
  });

  it('shows what main lists, the PC audio first, and what the page could not open itself, until the meeting ends', async () => {
    api.meetingStatus.mockResolvedValue({ state: 'listening', microphone: true });
    await initController();
    onTranscript({ turns: [], noticeCode: 'pc-unavailable', noticeCodes: ['pc-unavailable', 'mic-unavailable'] });
    expect(useOverlayStore.getState().notices).toEqual(['pc-unavailable', 'mic-unavailable']);
    useOverlayStore.getState().setFailed('mic', true);
    onTranscript({ turns: [] });
    expect(useOverlayStore.getState().notices).toEqual(['mic-unavailable']);
    onState({ state: 'idle' });
    expect(useOverlayStore.getState().notices).toEqual([]);
    expect(useOverlayStore.getState().failed).toEqual({ pc: false, mic: false });
  });
});

describe('the two audio controls', () => {
  const sourceFacts = { pcOn: true, pcUnavailable: false, micOn: true, micUnavailable: false };
  const listeningWith = (over: Partial<MeetingStatus> = {}): MeetingStatus => ({
    state: 'listening',
    meetingId: 1,
    microphone: true,
    ...sourceFacts,
    ...over,
  });
  const setSource = vi.fn();
  beforeEach(async () => {
    setSource.mockReset();
    setSource.mockResolvedValue(undefined);
    (api as Record<string, unknown>).meetingSetSource = setSource;
    capture.startSource.mockReset();
    capture.stopSource.mockReset();
    capture.startSource.mockResolvedValue(true);
    onState(listeningWith());
    await startMeeting();
  });

  it('pressing a source that is on stops that source capture and tells main it is off, and nothing else is stopped', async () => {
    await pressSource('mic');
    expect(capture.stopSource).toHaveBeenCalledExactlyOnceWith('mic');
    expect(setSource).toHaveBeenCalledExactlyOnceWith('mic', false);
    expect(capture.endCapture).not.toHaveBeenCalled();
    setSource.mockClear();
    await pressSource('pc');
    expect(capture.stopSource).toHaveBeenLastCalledWith('pc');
    expect(setSource).toHaveBeenCalledExactlyOnceWith('pc', false);
  });

  it('pressing a source that is off opens the capture first, and tells main it is on only after that worked', async () => {
    onState(listeningWith({ micOn: false, microphone: false }));
    const order: string[] = [];
    capture.startSource.mockImplementation(async () => {
      order.push('capture');
      return true;
    });
    setSource.mockImplementation(async () => void order.push('set-source'));
    await pressSource('mic');
    expect(order).toEqual(['capture', 'set-source']);
    expect(setSource).toHaveBeenCalledWith('mic', true);
    expect(capture.startSource).toHaveBeenCalledWith('mic', expect.objectContaining({ source: 'synthetic' }));
  });

  it('a failed reopen leaves the control unavailable, says so by the notice line, and does not tell main the source is on', async () => {
    onState(listeningWith({ micOn: false, microphone: false }));
    capture.startSource.mockRejectedValue(new Error('denied'));
    await pressSource('mic');
    expect(setSource).toHaveBeenCalledExactlyOnceWith('mic', false); // so main closes any stream for it
    expect(useOverlayStore.getState().failed).toEqual({ pc: false, mic: true });
    expect(useOverlayStore.getState().notices).toEqual(['mic-unavailable']);
    // pressing again tries again, and a success clears it and switches on
    capture.startSource.mockResolvedValue(true);
    setSource.mockClear();
    await pressSource('mic');
    expect(setSource).toHaveBeenCalledExactlyOnceWith('mic', true);
    expect(useOverlayStore.getState().failed.mic).toBe(false);
  });

  it('a PC audio capture that cannot be reopened tells main it failed and keeps the control unavailable', async () => {
    onState(listeningWith({ pcUnavailable: true }));
    capture.startSource.mockRejectedValue(new Error('no audio'));
    await pressSource('pc');
    expect(api.meetingCaptureFailed).toHaveBeenCalledTimes(1);
    expect(setSource).not.toHaveBeenCalled();
    expect(useOverlayStore.getState().failed.pc).toBe(true);
    capture.startSource.mockResolvedValue(true);
    await pressSource('pc');
    expect(setSource).toHaveBeenCalledExactlyOnceWith('pc', true);
    expect(useOverlayStore.getState().failed.pc).toBe(false);
  });

  it('a microphone that the page could not open at the start is reported to main as off and shown as unavailable', async () => {
    useOverlayStore.getState().setSettings({ meeting: { micDevice: { id: 'a', label: 'Desk mic' } } } as Settings);
    onState({ state: 'idle' });
    onState(listeningWith({ meetingId: 2 }));
    api.meetingStart.mockResolvedValue({ source: 'synthetic', microphone: true, meetingId: 2 });
    capture.beginCapture.mockImplementation(async (_s: string, o: { onMicFailed: () => void }) => o.onMicFailed());
    await startMeeting();
    expect(capture.beginCapture).toHaveBeenLastCalledWith(
      'synthetic',
      expect.objectContaining({ micDevice: { id: 'a', label: 'Desk mic' } }),
    );
    expect(setSource).toHaveBeenCalledWith('mic', false);
    expect(useOverlayStore.getState().failed.mic).toBe(true);
  });

  it('choosing a microphone reopens it with that device, switches it on, and saves nothing', async () => {
    const settingsSet = vi.fn();
    (api as Record<string, unknown>).settingsSet = settingsSet;
    onState(listeningWith({ micOn: false, microphone: false }));
    await chooseMicrophone('b2');
    expect(capture.startSource).toHaveBeenCalledWith('mic', expect.objectContaining({ deviceId: 'b2' }));
    expect(setSource).toHaveBeenCalledExactlyOnceWith('mic', true);
    expect(settingsSet).not.toHaveBeenCalled();
    // a later press while the control is off reopens the chosen one, not the saved one
    capture.startSource.mockClear();
    onState(listeningWith()); // main says it is on
    await pressSource('mic'); // on becomes off
    onState(listeningWith({ micOn: false, microphone: false }));
    await pressSource('mic'); // off becomes on again
    expect(capture.startSource).toHaveBeenCalledWith('mic', expect.objectContaining({ deviceId: 'b2' }));
  });

  it('a chosen microphone that cannot be opened is forgotten, so the retry opens the saved or default one', async () => {
    onState(listeningWith());
    capture.startSource.mockRejectedValueOnce(new Error('unplugged'));
    await chooseMicrophone('b2');
    expect(useOverlayStore.getState().failed.mic).toBe(true);
    expect(setSource).toHaveBeenLastCalledWith('mic', false);
    capture.startSource.mockClear();
    onState(listeningWith({ micUnavailable: true }));
    await pressSource('mic'); // Try the microphone again
    expect(capture.startSource).toHaveBeenCalledExactlyOnceWith(
      'mic',
      expect.objectContaining({ deviceId: undefined }),
    );
    expect(setSource).toHaveBeenLastCalledWith('mic', true);
    expect(useOverlayStore.getState().failed.mic).toBe(false);
  });

  it('a failed choice followed by a choice of another microphone opens that one', async () => {
    capture.startSource.mockRejectedValueOnce(new Error('unplugged'));
    await chooseMicrophone('b2');
    capture.startSource.mockClear();
    await chooseMicrophone('c3');
    expect(capture.startSource).toHaveBeenCalledWith('mic', expect.objectContaining({ deviceId: 'c3' }));
    expect(useOverlayStore.getState().failed.mic).toBe(false);
  });

  it('choosing a microphone while the microphone is off opens it with that device and switches it on', async () => {
    onState(listeningWith({ micOn: false, microphone: false }));
    await chooseMicrophone('b2');
    expect(capture.startSource).toHaveBeenCalledExactlyOnceWith('mic', expect.objectContaining({ deviceId: 'b2' }));
    expect(setSource).toHaveBeenCalledExactlyOnceWith('mic', true);
  });

  it('a choice made while the microphone is still opening is ignored, and the menu is told the source is busy', async () => {
    onState(listeningWith({ micOn: false, microphone: false }));
    const slow = deferredValue<boolean>();
    capture.startSource.mockReturnValueOnce(slow.promise);
    const press = pressSource('mic');
    expect(useOverlayStore.getState().busy.mic).toBe(true);
    expect(useOverlayStore.getState().busy.pc).toBe(false);
    await chooseMicrophone('b2');
    expect(capture.startSource).toHaveBeenCalledTimes(1);
    slow.resolve(true);
    await press;
    expect(useOverlayStore.getState().busy.mic).toBe(false);
    expect(setSource).toHaveBeenCalledExactlyOnceWith('mic', true);
  });

  it('choosing the same microphone twice reopens it each time', async () => {
    await chooseMicrophone('b2');
    await chooseMicrophone('b2');
    expect(capture.startSource).toHaveBeenCalledTimes(2);
    expect(capture.startSource).toHaveBeenLastCalledWith('mic', expect.objectContaining({ deviceId: 'b2' }));
    expect(useOverlayStore.getState().failed.mic).toBe(false);
  });

  it('when reopening the same microphone fails, the control is unavailable, main is told it is off, and nothing is ticked', async () => {
    await chooseMicrophone('b2');
    useOverlayStore.getState().setMicDeviceId('b2');
    setSource.mockClear();
    capture.startSource.mockRejectedValueOnce(new Error('gone'));
    await chooseMicrophone('b2');
    expect(useOverlayStore.getState().failed.mic).toBe(true);
    expect(useOverlayStore.getState().micDeviceId).toBeNull();
    expect(setSource).toHaveBeenCalledExactlyOnceWith('mic', false);
  });

  it('switching the microphone off clears the ticked device', async () => {
    useOverlayStore.getState().setMicDeviceId('b2');
    await pressSource('mic');
    expect(capture.stopSource).toHaveBeenCalledWith('mic');
    expect(useOverlayStore.getState().micDeviceId).toBeNull();
  });

  it('a PC audio open that fails after the user pressed PC audio off leaves it off, not unavailable', async () => {
    onState({ state: 'idle' });
    onState(listeningWith({ meetingId: 2 }));
    api.meetingStart.mockResolvedValue({ source: 'synthetic', microphone: true, meetingId: 2 });
    const opening = deferred();
    capture.beginCapture.mockReturnValueOnce(opening.promise);
    const start = startMeeting();
    await tick();
    await pressSource('pc'); // on becomes off while the open is still going on
    expect(setSource).toHaveBeenCalledWith('pc', false);
    api.meetingCaptureFailed.mockClear();
    opening.reject(new Error('no audio'));
    await start;
    expect(useOverlayStore.getState().failed.pc).toBe(false);
    expect(api.meetingCaptureFailed).not.toHaveBeenCalled();
  });

  it('a choice lasts for one meeting only', async () => {
    await chooseMicrophone('b2');
    onState({ state: 'idle' });
    onState(listeningWith({ meetingId: 2, micOn: false }));
    api.meetingStart.mockResolvedValue({ source: 'synthetic', microphone: true, meetingId: 2 });
    await startMeeting();
    capture.startSource.mockClear();
    await pressSource('mic');
    expect(capture.startSource).toHaveBeenCalledWith('mic', expect.objectContaining({ deviceId: undefined }));
  });

  it('ignores a press while the meeting is starting, and a second press while the first is being worked out', async () => {
    onState({ state: 'starting', meetingId: 1, microphone: true });
    await pressSource('pc');
    await pressSource('mic');
    await chooseMicrophone('b2');
    expect(capture.stopSource).not.toHaveBeenCalled();
    expect(capture.startSource).not.toHaveBeenCalled();
    expect(setSource).not.toHaveBeenCalled();
    onState(listeningWith({ pcOn: false }));
    const slow = deferredValue<boolean>();
    capture.startSource.mockReturnValueOnce(slow.promise);
    const first = pressSource('pc');
    await pressSource('pc');
    expect(capture.startSource).toHaveBeenCalledTimes(1);
    slow.resolve(true);
    await first;
    expect(setSource).toHaveBeenCalledExactlyOnceWith('pc', true);
  });

  it('a microphone that was off when the meeting started is opened by a press, and main is told it is on', async () => {
    onState(listeningWith({ micOn: false, microphone: false }));
    await pressSource('mic');
    expect(capture.startSource).toHaveBeenCalledWith('mic', expect.anything());
    expect(setSource).toHaveBeenCalledExactlyOnceWith('mic', true);
  });

  it('a capture that finishes opening after the meeting ended is stopped and main is not told', async () => {
    onState(listeningWith({ pcOn: false }));
    const slow = deferredValue<boolean>();
    capture.startSource.mockReturnValueOnce(slow.promise);
    const press = pressSource('pc');
    onState({ state: 'idle' });
    slow.resolve(true);
    await press;
    expect(capture.stopSource).toHaveBeenCalledWith('pc');
    expect(setSource).not.toHaveBeenCalled();
  });
});
