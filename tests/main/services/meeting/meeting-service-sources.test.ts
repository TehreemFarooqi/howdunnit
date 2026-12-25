import { describe, expect, it, vi } from 'vitest';
import { type MeetingDeps } from '../../../../src/main/services/meeting/meeting';
import type { SttHandlers, SttSession } from '../../../../src/main/services/stt/provider';
import { MIC_UNAVAILABLE_NOTICE, PC_UNAVAILABLE_NOTICE } from '../../../../src/shared/audio';
import { OVERLAY, MIC_LIVE, MIC_LOST, frame, note, setup, goneForGood } from '../../../helpers/meeting-service';
import { MSG_SPEECH_DISCONNECTED } from '../../../../src/main/services/meeting/meeting-agreement';
import { RECONNECT_LIMIT_MS } from '../../../../src/main/services/meeting/meeting-audio';

describe('two speech sessions (microphone on)', () => {
  /** A provider whose open() hands out a fresh session per call, so each can be driven on its own. */
  function twoSessions(over: Partial<MeetingDeps> = {}, failOpen: number[] = []) {
    const handlers: SttHandlers[] = [];
    const sessions: SttSession[] = [];
    const s = setup({ takeAgreement: () => note({ microphone: true }), ...over }, async (h) => {
      const n = handlers.push(h) - 1;
      if (failOpen.includes(n)) throw new Error('refused');
      const session = { sendAudio: vi.fn(() => true), close: vi.fn() } satisfies SttSession;
      sessions[n] = session;
      return session;
    });
    return { ...s, others: () => handlers[0], mic: () => handlers[1], sessions };
  }

  it('opens two sessions when the microphone is on and one when it is off, and Stop closes both', async () => {
    const on = twoSessions();
    await on.svc.start(OVERLAY);
    expect(on.open).toHaveBeenCalledTimes(2);
    on.svc.stop();
    expect(on.sessions[0].close).toHaveBeenCalledOnce();
    expect(on.sessions[1].close).toHaveBeenCalledOnce();
    const off = twoSessions({ takeAgreement: () => note({ microphone: false }) });
    await off.svc.start(OVERLAY);
    expect(off.open).toHaveBeenCalledOnce();
  });

  it('routes frames by tag', async () => {
    const s = twoSessions();
    await s.svc.start(OVERLAY);
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'you')).toBe(true);
    expect(s.sessions[1].sendAudio).toHaveBeenCalledOnce();
    expect(s.sessions[0].sendAudio).not.toHaveBeenCalled();
    s.svc.acceptAudio(OVERLAY, frame(), 'others');
    expect(s.sessions[0].sendAudio).toHaveBeenCalledOnce();
    expect(s.sessions[1].sendAudio).toHaveBeenCalledOnce();
  });

  it('keeps turn 3 from both sessions as two labelled turns', async () => {
    const s = twoSessions();
    await s.svc.start(OVERLAY);
    s.others().onTurn({ kind: 'end', turnIndex: 3, text: 'what is the retry limit for jobs' });
    s.mic().onTurn({ kind: 'end', turnIndex: 3, text: 'I think it is three' });
    expect(s.transcripts.at(-1)!.turns.map((x) => [x.speaker, x.index])).toEqual([
      ['others', 3],
      ['you', 3],
    ]);
    expect(s.svc.askInput()!.heard).toEqual(['Others: what is the retry limit for jobs', 'You: I think it is three']);
  });

  it('reports the live microphone in the status: the wish while starting, the open session while listening, gone when it drops', async () => {
    const s = twoSessions();
    await s.svc.start(OVERLAY);
    expect(s.states.map((x) => [x.state, x.microphone])).toEqual([
      ['starting', true],
      ['listening', true],
    ]);
    expect(s.svc.status()).toEqual({
      state: 'listening',
      microphone: true,
      meetingId: expect.any(Number),
      projectId: expect.any(String),
      autoAnswer: false,
      ...MIC_LIVE,
    });
    goneForGood(s.mic());
    expect(s.svc.status()).toEqual({
      state: 'listening',
      microphone: false,
      meetingId: expect.any(Number),
      projectId: expect.any(String),
      autoAnswer: false,
      ...MIC_LOST,
    });
    expect(s.states.at(-1)).toEqual({
      state: 'listening',
      microphone: false,
      meetingId: expect.any(Number),
      projectId: expect.any(String),
      autoAnswer: false,
      ...MIC_LOST,
    });
    s.svc.stop();
    expect(s.svc.status()).toEqual({ state: 'idle' });
    const failed = twoSessions({}, [1]);
    await failed.svc.start(OVERLAY);
    expect(failed.svc.status()).toEqual({
      state: 'listening',
      microphone: false,
      meetingId: expect.any(Number),
      projectId: expect.any(String),
      autoAnswer: false,
      ...MIC_LOST,
    });
  });

  it('keeps listening on PC audio, with the notice, when the microphone session fails to open', async () => {
    const s = twoSessions({}, [1]);
    // No microphone session, so the renderer is told not to open the microphone either.
    expect(await s.svc.start(OVERLAY)).toEqual({
      ok: true,
      source: 'loopback',
      microphone: false,
      meetingId: expect.any(Number),
    });
    expect(s.svc.status()).toEqual({
      state: 'listening',
      microphone: false,
      meetingId: expect.any(Number),
      projectId: expect.any(String),
      autoAnswer: false,
      ...MIC_LOST,
    });
    expect(s.transcripts.at(-1)!.notice).toBe(MIC_UNAVAILABLE_NOTICE);
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'you')).toBe(true); // dropped, not an error
    s.others().onTurn({ kind: 'end', turnIndex: 0, text: 'still hearing the pc' });
    expect(s.transcripts.at(-1)!.turns).toHaveLength(1);
    expect(s.transcripts.at(-1)!.notice).toBe(MIC_UNAVAILABLE_NOTICE);
  });

  it('keeps listening, with the notice, when the microphone session closes with an error later', async () => {
    const s = twoSessions();
    await s.svc.start(OVERLAY);
    goneForGood(s.mic());
    expect(s.svc.status()).toEqual({
      state: 'listening',
      microphone: false,
      meetingId: expect.any(Number),
      projectId: expect.any(String),
      autoAnswer: false,
      ...MIC_LOST,
    });
    expect(s.transcripts.at(-1)!.notice).toBe(MIC_UNAVAILABLE_NOTICE);
    s.svc.stop();
    expect(s.sessions[0].close).toHaveBeenCalledOnce();
    expect(s.transcripts.at(-1)).toEqual({ turns: [], topic: [] });
  });

  it('ends the meeting as before when the PC session closes, and closes the microphone one too', async () => {
    const s = twoSessions();
    await s.svc.start(OVERLAY);
    goneForGood(s.others());
    expect(s.svc.status().state).toBe('error');
    expect(s.sessions[1].close).toHaveBeenCalledOnce();
  });

  it('is an error, with nothing left open, when the PC session cannot open but the microphone did', async () => {
    const s = twoSessions({}, [0]);
    const r = await s.svc.start(OVERLAY);
    expect(r.ok).toBe(false);
    expect(s.svc.status().state).toBe('error');
    expect(s.sessions[1].close).toHaveBeenCalledOnce();
  });
});

describe('a meeting keeps its project for its whole life', () => {
  /** A meeting for p1 whose settings move to another project after it started (project:set-active is accepted from either page). */
  function withProbes() {
    const live = { project: 'p1' as string | null };
    const questionCall = vi.fn(async (_call: { projectId: string; turns: unknown[] }, _signal: AbortSignal) => ({
      ok: true as const,
      result: { kind: 'skip' as const },
    }));
    const topicSearch = vi.fn((_text: string, _project: string) => []);
    const warmTopics = vi.fn((_project: string) => undefined);
    const s = setup({
      activeProject: () => live.project,
      takeAgreement: () => note({ autoAnswer: true, destination: 'a' }),
      answerDestination: () => 'a',
      autoAnswer: () => true,
      questionCall,
      topicSearch,
      warmTopics,
    });
    const say = (i: number, text: string) => s.handlers().onTurn({ kind: 'end', turnIndex: i, text });
    return { s, live, questionCall, topicSearch, warmTopics, say };
  }

  it("remembers the note's project from the start, and forgets it at the end", async () => {
    const { s } = withProbes();
    expect(s.svc.projectId()).toBeNull();
    await s.svc.start(OVERLAY);
    expect(s.svc.projectId()).toBe('p1');
    s.svc.stop();
    expect(s.svc.projectId()).toBeNull();
  });

  it("the status carries the meeting's project while it runs, and none otherwise", async () => {
    const { s } = withProbes();
    expect(s.svc.status().projectId).toBeUndefined();
    await s.svc.start(OVERLAY);
    expect(s.svc.status().projectId).toBe('p1');
    s.svc.stop();
    expect(s.svc.status().projectId).toBeUndefined();
  });

  it('a start that fails leaves no project remembered', async () => {
    const wrong = setup({ activeProject: () => 'p2' });
    await wrong.svc.start(OVERLAY);
    expect(wrong.svc.projectId()).toBeNull();
    const none = setup({ takeAgreement: () => null });
    await none.svc.start(OVERLAY);
    expect(none.svc.projectId()).toBeNull();
  });

  it("the question call, topic search and the warm-up use the meeting's project after the active project changed", async () => {
    const t = withProbes();
    await t.s.svc.start(OVERLAY);
    expect(t.warmTopics).toHaveBeenCalledExactlyOnceWith('p1');
    t.live.project = 'p2';
    t.say(0, 'How does the worker retry a failed job');
    expect(t.questionCall).toHaveBeenCalledOnce();
    expect(t.questionCall.mock.calls[0][0]).toMatchObject({
      projectId: 'p1',
      turns: [{ speaker: 'others', text: 'How does the worker retry a failed job' }],
    });
    expect(t.topicSearch).toHaveBeenCalledExactlyOnceWith('How does the worker retry a failed job', 'p1');
    expect(t.s.svc.projectId()).toBe('p1');
    t.live.project = null; // even with nothing active
    expect(t.s.svc.projectId()).toBe('p1');
  });
});

describe('the PC audio and the microphone as two sources a meeting can lose or switch off', () => {
  /** Every open is recorded in order: 0 is the PC stream, 1 the microphone's (when agreed), later ones are reopened streams. */
  function sources(over: Partial<MeetingDeps> = {}, mic = true, failOpen: number[] = []) {
    const handlers: SttHandlers[] = [];
    const sessions: SttSession[] = [];
    const ends: unknown[] = [];
    const s = setup(
      { takeAgreement: () => note({ microphone: mic }), onEnd: (e) => ends.push(e), ...over },
      async (h) => {
        const n = handlers.push(h) - 1;
        if (failOpen.includes(n)) throw new Error('refused');
        const session = { sendAudio: vi.fn(() => true), close: vi.fn() } satisfies SttSession;
        sessions[n] = session;
        return session;
      },
    );
    return { ...s, handlers, sessions, ends };
  }
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
  const DISCONNECTED = MSG_SPEECH_DISCONNECTED;

  it('a capture failure keeps the meeting listening, reports the PC audio unavailable and closes its stream on purpose', async () => {
    const s = sources({}, false);
    await s.svc.start(OVERLAY);
    s.svc.captureFailed(OVERLAY);
    expect(s.svc.status()).toMatchObject({ state: 'listening', pcOn: true, pcUnavailable: true });
    expect(s.states.at(-1)).toMatchObject({ state: 'listening', pcUnavailable: true });
    expect(s.sessions[0].close).toHaveBeenCalledOnce();
    expect(s.ends).toEqual([]);
    expect(s.active).toEqual([true]); // still protected: nothing was torn down
    expect(s.transcripts.at(-1)).toMatchObject({ notice: PC_UNAVAILABLE_NOTICE, noticeCode: 'pc-unavailable' });
    s.svc.captureFailed(OVERLAY); // twice is the same
    expect(s.sessions[0].close).toHaveBeenCalledOnce();
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(true); // dropped, not an error
    expect(s.sessions[0].sendAudio).not.toHaveBeenCalled();
    s.svc.stop();
  });

  it('a capture failure reported while the meeting is still starting is not lost', async () => {
    const s = sources({}, false);
    const started = s.svc.start(OVERLAY);
    s.svc.captureFailed(OVERLAY);
    await started;
    expect(s.svc.status()).toMatchObject({ state: 'listening', pcUnavailable: true });
    expect(s.sessions[0].close).toHaveBeenCalledOnce();
    s.svc.stop();
  });

  it('a capture failure with no meeting running does nothing', () => {
    const s = sources();
    s.svc.captureFailed(OVERLAY);
    expect(s.svc.status()).toEqual({ state: 'idle' });
    expect(s.ends).toEqual([]);
  });

  it('a deliberate close is not taken for the speech service failing, even if the old session reports a close late', async () => {
    const s = sources({}, false);
    await s.svc.start(OVERLAY);
    s.svc.captureFailed(OVERLAY);
    s.handlers[0].onClose('closed'); // a late report from the stream we closed
    expect(s.svc.status().state).toBe('listening');
    expect(s.ends).toEqual([]);
    s.svc.setSource(OVERLAY, 'pc', false);
    s.handlers[0].onClose('error');
    expect(s.svc.status().state).toBe('listening');
    s.svc.stop();
  });

  it('a real disconnect of the PC stream still ends the meeting, also for a stream that was reopened', async () => {
    const s = sources({}, false);
    await s.svc.start(OVERLAY);
    s.svc.setSource(OVERLAY, 'pc', false);
    s.svc.setSource(OVERLAY, 'pc', true);
    await settle();
    expect(s.open).toHaveBeenCalledTimes(2);
    s.handlers[0].onClose('error'); // the first stream is long closed
    expect(s.svc.status().state).toBe('listening');
    goneForGood(s.handlers[1], 'closed');
    expect(s.svc.status()).toEqual({ state: 'error', message: DISCONNECTED });
    expect(s.ends).toEqual([{ message: DISCONNECTED }]);
  });

  it('frames of a source that is off are dropped in main and never reach the speech service', async () => {
    const s = sources();
    await s.svc.start(OVERLAY);
    expect(s.svc.setSource(OVERLAY, 'pc', false)).toBe(true);
    expect(s.svc.status()).toMatchObject({ pcOn: false, pcUnavailable: false, micOn: true });
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(true);
    expect(s.sessions[0].sendAudio).not.toHaveBeenCalled();
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'you')).toBe(true);
    expect(s.sessions[1].sendAudio).toHaveBeenCalledOnce();
    expect(s.svc.setSource(OVERLAY, 'mic', false)).toBe(true);
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'you')).toBe(true);
    expect(s.sessions[1].sendAudio).toHaveBeenCalledOnce();
    expect(s.svc.status()).toMatchObject({ micOn: false, micUnavailable: false, microphone: false, pcOn: false });
    // Frames from a window that is not the bar are still refused outright.
    expect(s.svc.acceptAudio(OVERLAY + 1, frame(), 'others')).toBe(false);
    s.svc.stop();
  });

  it('switching PC audio off closes its stream and on opens a new one; turn numbers go on', async () => {
    const s = sources({}, false);
    await s.svc.start(OVERLAY);
    s.handlers[0].onTurn({ kind: 'end', turnIndex: 0, text: 'first thing heard' });
    s.svc.setSource(OVERLAY, 'pc', false);
    expect(s.sessions[0].close).toHaveBeenCalledOnce();
    s.svc.setSource(OVERLAY, 'pc', true);
    expect(s.svc.status()).toMatchObject({ pcOn: true, pcUnavailable: false });
    await settle();
    expect(s.open).toHaveBeenCalledTimes(2);
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(true);
    expect(s.sessions[1].sendAudio).toHaveBeenCalledOnce();
    s.handlers[1].onTurn({ kind: 'end', turnIndex: 0, text: 'second thing heard' });
    expect(s.transcripts.at(-1)!.turns.map((t) => [t.index, t.text])).toEqual([
      [0, 'first thing heard'],
      [1, 'second thing heard'],
    ]);
    s.svc.stop();
    expect(s.sessions[1].close).toHaveBeenCalledOnce();
  });

  it('pressing the PC audio on after a capture failure clears the fact and opens the stream again', async () => {
    const s = sources({}, false);
    await s.svc.start(OVERLAY);
    s.svc.captureFailed(OVERLAY);
    s.svc.setSource(OVERLAY, 'pc', true);
    await settle();
    expect(s.svc.status()).toMatchObject({ pcOn: true, pcUnavailable: false });
    expect(s.open).toHaveBeenCalledTimes(2);
    expect(s.transcripts.at(-1)!.notice).toBeUndefined();
    s.svc.captureFailed(OVERLAY); // the page tried again and failed again
    expect(s.svc.status()).toMatchObject({ state: 'listening', pcUnavailable: true });
    expect(s.sessions[1].close).toHaveBeenCalledOnce();
    s.svc.stop();
  });

  it('turning the same source on twice opens one stream', async () => {
    const s = sources({}, false);
    await s.svc.start(OVERLAY);
    s.svc.setSource(OVERLAY, 'pc', true);
    s.svc.setSource(OVERLAY, 'pc', true);
    await settle();
    expect(s.open).toHaveBeenCalledOnce();
    s.svc.setSource(OVERLAY, 'pc', false);
    s.svc.setSource(OVERLAY, 'pc', true);
    s.svc.setSource(OVERLAY, 'pc', true);
    await settle();
    expect(s.open).toHaveBeenCalledTimes(2);
    s.svc.stop();
  });

  it('switches the microphone on in a meeting that started with it off: its stream opens then and takes the frames', async () => {
    const s = sources({}, false);
    await s.svc.start(OVERLAY);
    expect(s.svc.status()).toMatchObject({ micOn: false, micUnavailable: false, microphone: false });
    expect(s.svc.status()).not.toHaveProperty('micAgreed');
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'you')).toBe(true); // off: dropped in main
    expect(s.sessions).toHaveLength(1);
    expect(s.svc.setSource(OVERLAY, 'mic', true)).toBe(true);
    await settle();
    expect(s.open).toHaveBeenCalledTimes(2);
    expect(s.svc.status()).toMatchObject({ micOn: true, micUnavailable: false, microphone: true });
    s.svc.acceptAudio(OVERLAY, frame(), 'you');
    expect(s.sessions[1].sendAudio).toHaveBeenCalledOnce();
    s.svc.stop();
  });

  it('a microphone on at the start: off closes its stream, on opens one again', async () => {
    const s = sources();
    await s.svc.start(OVERLAY);
    expect(s.svc.status()).toMatchObject({ micOn: true, micUnavailable: false, microphone: true });
    s.svc.setSource(OVERLAY, 'mic', false);
    expect(s.sessions[1].close).toHaveBeenCalledOnce();
    s.handlers[1].onClose('closed'); // a stale report is no failure
    expect(s.svc.status()).toMatchObject({ micOn: false, micUnavailable: false, microphone: false });
    expect(s.transcripts.at(-1)!.notice).toBeUndefined();
    s.svc.setSource(OVERLAY, 'mic', true);
    await settle();
    expect(s.open).toHaveBeenCalledTimes(3);
    expect(s.svc.status()).toMatchObject({ micOn: true, micUnavailable: false, microphone: true });
    s.svc.acceptAudio(OVERLAY, frame(), 'you');
    expect(s.sessions[2].sendAudio).toHaveBeenCalledOnce();
    s.svc.stop();
  });

  it('a dropped microphone stream is unavailable and can be retried; a failed retry is tried again', async () => {
    const s = sources({}, true, [3]);
    await s.svc.start(OVERLAY);
    goneForGood(s.handlers[1]); // the third open is the one try made before the minute passed
    expect(s.svc.status()).toMatchObject({ state: 'listening', micOn: true, micUnavailable: true, microphone: false });
    expect(s.transcripts.at(-1)).toMatchObject({ notice: MIC_UNAVAILABLE_NOTICE, noticeCode: 'mic-unavailable' });
    s.svc.setSource(OVERLAY, 'mic', true); // the fourth open is refused, and tried again at once
    await settle();
    expect(s.open).toHaveBeenCalledTimes(5);
    expect(s.svc.status()).toMatchObject({ state: 'listening', micUnavailable: false, microphone: true });
    expect(s.ends).toEqual([]);
    s.svc.stop();
  });

  it('a PC stream that cannot be opened again is tried for a minute, then the meeting ends', async () => {
    const s = sources({}, false, [1, 2, 3, 4, 5, 6, 7, 8]);
    await s.svc.start(OVERLAY);
    s.svc.setSource(OVERLAY, 'pc', false);
    vi.useFakeTimers();
    try {
      s.svc.setSource(OVERLAY, 'pc', true);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(s.svc.status()).toMatchObject({ state: 'listening', reconnecting: true });
      await vi.advanceTimersByTimeAsync(RECONNECT_LIMIT_MS);
    } finally {
      vi.useRealTimers();
    }
    expect(s.svc.status()).toMatchObject({ state: 'error', message: DISCONNECTED });
    expect(s.ends).toEqual([{ message: DISCONNECTED }]);
  });

  it('a stream that finishes opening after the source was switched off again is closed at once', async () => {
    let release!: (s: SttSession) => void;
    const late = { sendAudio: vi.fn(() => true), close: vi.fn() } satisfies SttSession;
    let n = 0;
    const s = setup({ takeAgreement: () => note({ microphone: false }) }, () => {
      if (n++ === 0) return Promise.resolve({ sendAudio: vi.fn(() => true), close: vi.fn() });
      return new Promise<SttSession>((r) => (release = r));
    });
    await s.svc.start(OVERLAY);
    s.svc.setSource(OVERLAY, 'pc', false);
    s.svc.setSource(OVERLAY, 'pc', true);
    s.svc.setSource(OVERLAY, 'pc', false);
    release(late);
    await settle();
    expect(late.close).toHaveBeenCalledOnce();
    expect(s.svc.status()).toMatchObject({ state: 'listening', pcOn: false, pcUnavailable: false });
    s.svc.stop();
  });

  it('only the bar of the running meeting can switch a source, and only while it is listening', async () => {
    const s = sources();
    expect(s.svc.setSource(OVERLAY, 'pc', false)).toBe(false); // idle
    await s.svc.start(OVERLAY);
    expect(s.svc.setSource(OVERLAY + 1, 'pc', false)).toBe(false);
    expect(s.svc.status()).toMatchObject({ pcOn: true });
    s.svc.stop();
    expect(s.svc.setSource(OVERLAY, 'pc', false)).toBe(false); // ended
  });

  it('a capture failure from a stale or foreign sender changes nothing', async () => {
    const s = sources({}, false);
    s.svc.captureFailed(OVERLAY); // no meeting yet
    await s.svc.start(OVERLAY);
    s.svc.captureFailed(OVERLAY + 1);
    expect(s.svc.status()).toMatchObject({ state: 'listening', pcOn: true, pcUnavailable: false });
    expect(s.sessions[0].close).not.toHaveBeenCalled();
    s.svc.stop();
    s.svc.captureFailed(OVERLAY); // the meeting is over
    expect(s.svc.status()).toEqual({ state: 'idle' });
  });

  it('a real disconnect that arrives just before a deliberate close still ends the meeting', async () => {
    const s = sources({}, false);
    await s.svc.start(OVERLAY);
    goneForGood(s.handlers[0]);
    expect(s.svc.setSource(OVERLAY, 'pc', false)).toBe(false); // too late: the meeting is over
    expect(s.svc.status()).toEqual({ state: 'error', message: DISCONNECTED });
    expect(s.ends).toEqual([{ message: DISCONNECTED }]);
  });

  it('a capture failure reported twice is harmless: one close, one notice, the meeting goes on', async () => {
    const s = sources({}, false);
    await s.svc.start(OVERLAY);
    s.svc.captureFailed(OVERLAY);
    const emitted = s.states.length;
    s.svc.captureFailed(OVERLAY);
    expect(s.sessions[0].close).toHaveBeenCalledOnce();
    expect(s.svc.status()).toMatchObject({ state: 'listening', pcUnavailable: true });
    expect(s.ends).toEqual([]);
    expect(s.states.length).toBeGreaterThanOrEqual(emitted);
    s.svc.stop();
  });

  it('a meeting that ends while a reopen is in flight closes the late session', async () => {
    let release!: (s: SttSession) => void;
    const late = { sendAudio: vi.fn(() => true), close: vi.fn() } satisfies SttSession;
    let n = 0;
    const s = setup({ takeAgreement: () => note({ microphone: false }) }, () => {
      if (n++ === 0) return Promise.resolve({ sendAudio: vi.fn(() => true), close: vi.fn() });
      return new Promise<SttSession>((r) => (release = r));
    });
    await s.svc.start(OVERLAY);
    s.svc.setSource(OVERLAY, 'pc', false);
    s.svc.setSource(OVERLAY, 'pc', true);
    s.svc.stop();
    release(late);
    await settle();
    expect(late.close).toHaveBeenCalledOnce();
    expect(s.svc.status()).toEqual({ state: 'idle' });
  });

  it('with both sources off the meeting keeps listening, and a typed question and the Answer key still have what was heard', async () => {
    const s = sources();
    await s.svc.start(OVERLAY);
    s.handlers[0].onTurn({ kind: 'end', turnIndex: 0, text: 'How does the worker retry a failed job?' });
    s.svc.setSource(OVERLAY, 'pc', false);
    s.svc.setSource(OVERLAY, 'mic', false);
    expect(s.svc.status()).toMatchObject({ state: 'listening', pcOn: false, micOn: false, microphone: false });
    expect(s.svc.askInput()).toEqual({
      query: 'How does the worker retry a failed job?',
      heard: ['Others: How does the worker retry a failed job?'],
    });
    expect(s.ends).toEqual([]);
    s.svc.stop();
  });

  it('turn numbers stay unique after a microphone stream is reopened', async () => {
    const s = sources();
    await s.svc.start(OVERLAY);
    s.handlers[1].onTurn({ kind: 'end', turnIndex: 0, text: 'mic one' });
    s.svc.setSource(OVERLAY, 'mic', false);
    s.svc.setSource(OVERLAY, 'mic', true);
    await settle();
    s.handlers[2].onTurn({ kind: 'end', turnIndex: 0, text: 'mic two' });
    expect(
      s.transcripts
        .at(-1)!
        .turns.filter((x) => x.speaker === 'you')
        .map((x) => [x.index, x.text]),
    ).toEqual([
      [0, 'mic one'],
      [1, 'mic two'],
    ]);
    s.svc.stop();
  });

  it('a turn that is open when its source is switched off is ended where it stands, and is not taken for a question to answer', async () => {
    const questionCall = vi.fn(async () => ({
      ok: true as const,
      result: { kind: 'question' as const, text: 'How does the retry work?' },
    }));
    const onAutoQuestion = vi.fn();
    const s = sources(
      {
        questionCall,
        onAutoQuestion,
        autoAnswer: () => true,
        takeAgreement: () => note({ microphone: false, autoAnswer: true }),
      },
      false,
    );
    await s.svc.start(OVERLAY);
    s.handlers[0].onTurn({ kind: 'update', turnIndex: 0, text: 'so how does the retry' });
    expect(s.transcripts.at(-1)!.turns[0].final).toBe(false);
    s.svc.setSource(OVERLAY, 'pc', false);
    expect(s.transcripts.at(-1)!.turns[0]).toMatchObject({ text: 'so how does the retry', final: true });
    expect(questionCall).not.toHaveBeenCalled();
    expect(onAutoQuestion).not.toHaveBeenCalled();
    s.svc.stop();
  });

  it('says in the PC notice only what is true in a meeting that started with the microphone off', async () => {
    const s = sources({}, false);
    await s.svc.start(OVERLAY);
    s.svc.captureFailed(OVERLAY);
    expect(s.transcripts.at(-1)).toMatchObject({
      notice: PC_UNAVAILABLE_NOTICE,
      noticeCode: 'pc-unavailable',
      noticeCodes: ['pc-unavailable'],
    });
    s.svc.stop();
  });

  it('when both sources are unavailable the notice codes list both, the PC first', async () => {
    const s = sources();
    await s.svc.start(OVERLAY);
    goneForGood(s.handlers[1]);
    expect(s.transcripts.at(-1)).toMatchObject({ noticeCode: 'mic-unavailable', noticeCodes: ['mic-unavailable'] });
    s.svc.captureFailed(OVERLAY);
    expect(s.transcripts.at(-1)).toMatchObject({
      notice: PC_UNAVAILABLE_NOTICE,
      noticeCode: 'pc-unavailable',
      noticeCodes: ['pc-unavailable', 'mic-unavailable'],
    });
    s.svc.setSource(OVERLAY, 'pc', false); // an off source has nothing to report
    expect(s.transcripts.at(-1)).toMatchObject({ noticeCodes: ['mic-unavailable'] });
    s.svc.stop();
  });

  it('the status carries the four facts while starting and listening, and none of them after', async () => {
    const s = sources();
    await s.svc.start(OVERLAY);
    expect(s.states.map((x) => [x.state, x.pcOn, x.pcUnavailable, x.micOn, x.micUnavailable])).toEqual([
      ['starting', true, false, true, false],
      ['listening', true, false, true, false],
    ]);
    expect(s.svc.status()).toMatchObject({ pcOn: true, pcUnavailable: false, micOn: true, micUnavailable: false });
    s.svc.stop();
    expect(s.svc.status()).toEqual({ state: 'idle' });
    expect(s.states.at(-1)).toEqual({ state: 'idle' });
  });
});
