import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MeetingService,
  type MeetingDeps,
  type QuestionCallRequest,
} from '../../../../src/main/services/meeting/meeting';
import type { EarlyAnswer } from '../../../../src/main/services/meeting/early-answer';
import type { QuestionCallOutcome } from '../../../../src/main/services/meeting/question-call';
import type { SttHandlers, SttProvider, SttSession } from '../../../../src/main/services/stt/provider';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  ipcMain: { on: vi.fn(), handle: vi.fn() },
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

// The meeting pipeline is imported in this one place, so moving it changes one line.
const loadAsk = () => import('../../../../src/main/services/meeting/meeting-ask');

const OVERLAY = 7;
const ASKED = 'How does the worker retry a failed job';
const NEXT = 'Why does the cache clear on start';
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const question = (text: string): QuestionCallOutcome => ({ ok: true, result: { kind: 'question', text } });

afterEach(() => vi.restoreAllMocks());

/**
 * A meeting service with every outside step recorded in `order`. The microphone is agreed, so each start opens two streams, the PC
 * audio's first. Question calls stay out until the test settles them and do not end when aborted, so a reply can come after the
 * meeting that asked has ended. A closed stream reports its own close at once, as a misbehaving provider would.
 */
function rig() {
  const order: string[] = [];
  const streams: SttHandlers[] = [];
  const calls: Array<{ request: QuestionCallRequest; signal: AbortSignal; settle: (o: QuestionCallOutcome) => void }> =
    [];
  const answers: Array<{ attach: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> }> = [];
  const warmSignals: AbortSignal[] = [];
  const ends: unknown[] = [];
  const destination = { current: 'anthropic' };
  const flags = { auto: true };
  const onAuto = vi.fn();
  const paused = vi.fn();
  const latency = vi.fn();
  let clock = 1000;
  const ref = {} as { svc: MeetingService };
  const open = vi.fn(async (h: SttHandlers) => {
    const n = streams.push(h) - 1;
    const session: SttSession = {
      sendAudio: () => true,
      close: () => {
        order.push(`close:${n}:${ref.svc.status().state}`);
        h.onClose('closed');
      },
    };
    return session;
  });
  const provider = { id: 'p', displayName: 'p', needsApiKey: true, verify: vi.fn(), open } as unknown as SttProvider;
  const transcripts: Array<{ turns: Array<{ speaker: string; index: number }>; topic?: string[] }> = [];
  const deps: MeetingDeps = {
    overlayId: () => OVERLAY,
    sttProvider: () => provider,
    sttName: () => 'Speech',
    hasKey: () => true,
    takeAgreement: () => ({
      projectId: 'p1',
      microphone: true,
      autoAnswer: true,
      hideFromScreenShare: false,
      destination: 'anthropic',
    }),
    activeProject: () => 'p1',
    captureSource: () => 'loopback',
    windowChars: () => 4000,
    emitState: (s) => void order.push(`state:${s.state}`),
    emitTranscript: (t) => {
      order.push(`transcript:${t.turns.length}`);
      transcripts.push(t);
    },
    topicSearch: () => [{ id: 'retries', title: 'Retries' }],
    setPassive: (on) => void order.push(`passive:${on}`),
    setMeetingActive: (on) => void order.push(`active:${on}`),
    now: () => clock,
    recordLatency: latency,
    onEnded: () => void order.push('ended'),
    onEnd: (e) => {
      order.push(`end:${e.message}`);
      ends.push(e);
    },
    autoAnswer: () => flags.auto,
    answerDestination: () => destination.current,
    onAutoPaused: paused,
    onAutoQuestion: onAuto,
    questionCall: (request, signal) =>
      new Promise<QuestionCallOutcome>((settle) => {
        const i = calls.push({ request, signal, settle }) - 1;
        signal.addEventListener('abort', () => void order.push(`abort:call${i}`));
      }),
    startEarlyAnswer: () => {
      const i = answers.length;
      const a = { attach: vi.fn(async () => true), cancel: vi.fn(() => void order.push(`cancel:answer${i}`)) };
      answers.push(a);
      return a as unknown as EarlyAnswer;
    },
    warmCache: (_projectId, signal) => {
      warmSignals.push(signal);
      signal.addEventListener('abort', () => void order.push('abort:warm'));
    },
  };
  const svc = new MeetingService(deps);
  ref.svc = svc;
  /** The two streams of the meeting started last: the other side (PC audio) and you (microphone). */
  const current = () => ({ others: streams.at(-2)!, you: streams.at(-1)! });
  const say = (h: SttHandlers, turnIndex: number, text: string, kind: 'update' | 'eager' | 'end' = 'end'): void =>
    h.onTurn({ kind, turnIndex, text });
  return {
    svc,
    open,
    transcripts,
    order,
    calls,
    answers,
    warmSignals,
    ends,
    destination,
    flags,
    onAuto,
    paused,
    latency,
    current,
    say,
    tick: (ms: number) => void (clock += ms),
  };
}

/** A first meeting that leaves something in every part of its state, then Stop, then a second start. */
async function secondMeeting() {
  const r = rig();
  vi.spyOn(console, 'log').mockImplementation(() => undefined); // the end logs its counts
  await r.svc.start(OVERLAY);
  const first = r.current();
  r.flags.auto = false;
  r.say(first.others, 0, 'we should retry the failed job later');
  r.tick(1500);
  r.say(first.you, 0, 'we should retry the failed job'); // the speakers' echo: dropped, and its number remembered
  r.flags.auto = true;
  r.say(first.others, 1, ASKED); // calls[0]: the question call for a finished turn
  r.calls[0].settle(question(`${ASKED}?`));
  await flush(); // held for the bar, and kept as written out for that turn
  r.svc.noteAsked(`${ASKED}?`);
  r.svc.noteAnswer({ coverage: 'thin', topicIds: [], text: 'x', notFound: false });
  expect(r.svc.activeTopic().ids).toEqual(['retries']); // the first meeting leaves a topic behind
  r.say(first.others, 2, NEXT, 'eager'); // calls[1]: early work under way
  r.svc.noteHotkey();
  r.svc.setSource(OVERLAY, 'mic', false);
  r.svc.stop();
  r.tick(1000);
  await r.svc.start(OVERLAY);
  return { r, first, second: r.current() };
}

describe('a meeting started after a stopped one starts clean', () => {
  it('the status, the held question, the counts and the topic are those of a new meeting', async () => {
    const { r } = await secondMeeting();
    expect(r.svc.status()).toEqual({
      state: 'listening',
      microphone: true,
      meetingId: expect.any(Number),
      projectId: expect.any(String),
      autoAnswer: true,
      pcOn: true,
      pcUnavailable: false,
      micOn: true,
      micUnavailable: false,
    });
    expect(r.svc.takeAutoInput()).toBeNull();
    expect(r.svc.gaps()).toMatchObject({ answers: 0, total: 0 });
    expect(r.svc.activeTopic()).toEqual({ ids: [], titles: [] });
    expect(r.svc.askInput()).toBeNull();
    expect(r.transcripts.at(-1)).toEqual({ turns: [], topic: [] });
  });

  it('the turns of the first meeting are not numbered on: the new meeting counts from zero', async () => {
    const { r, second } = await secondMeeting();
    r.flags.auto = false;
    r.say(second.others, 0, 'we talked about retries');
    r.say(second.you, 0, 'I think the limit is three attempts');
    expect(r.transcripts.at(-1)!.turns.map((t) => [t.speaker, t.index])).toEqual([
      ['others', 0],
      ['you', 0],
    ]);
  });

  it('the echo of the first meeting is forgotten: a microphone turn with the same number is heard', async () => {
    const { r, second } = await secondMeeting();
    r.flags.auto = false;
    r.say(second.others, 0, 'we talked about retries');
    r.tick(5000);
    r.say(second.you, 0, 'I think the limit is three attempts');
    expect(r.svc.askInput()!.heard).toEqual([
      'Others: we talked about retries',
      'You: I think the limit is three attempts',
    ]);
  });

  it('the Answer key asks afresh: the question written in the first meeting and its answered list are not reused', async () => {
    const { r, second } = await secondMeeting();
    r.flags.auto = false;
    r.say(second.others, 0, 'we talked about the queue');
    r.say(second.others, 1, ASKED); // the turn number and words the first meeting wrote a question for
    const asked = r.svc.writeOutAsk();
    const call = r.calls.at(-1)!;
    expect(call.request).toMatchObject({ mustAnswer: true, answered: [] });
    call.settle(question('Which retry limit does the worker use?'));
    expect(await asked).toBe('Which retry limit does the worker use?');
  });

  it('the early work of the first meeting is gone: its call ended and its late reply starts nothing', async () => {
    const { r, second } = await secondMeeting();
    expect(r.calls[1].signal.aborted).toBe(true);
    r.calls[1].settle(question(`${NEXT}?`));
    await flush();
    expect(r.answers).toHaveLength(0);
    expect(r.onAuto).toHaveBeenCalledOnce(); // the first meeting's question only
    r.say(second.others, 2, NEXT); // the turn number and words of the first meeting's early work
    expect(r.calls.at(-1)!.request).toMatchObject({ mustAnswer: false, turns: [{ speaker: 'others', text: NEXT }] });
  });

  it("the hotkey press and the warm-up of the first meeting are not the second's", async () => {
    const { r } = await secondMeeting();
    expect(r.warmSignals.map((s) => s.aborted)).toEqual([true, false]);
    const handle = r.svc.beginAsk('manual');
    r.tick(40);
    handle.firstToken();
    expect(r.latency).toHaveBeenLastCalledWith(40, 'manual');
  });
});

describe('automatic answers look only at the other side', () => {
  it('a question in your own words starts nothing, at the early signal or at the end of the turn', async () => {
    const r = rig();
    await r.svc.start(OVERLAY);
    const m = r.current();
    r.say(m.you, 0, ASKED, 'eager');
    r.say(m.you, 0, ASKED);
    await flush();
    expect(r.calls).toHaveLength(0);
    r.tick(5000);
    r.say(m.others, 0, NEXT, 'eager');
    expect(r.calls).toHaveLength(1);
  });
});

describe('a question mark in the words so far starts the work before the speech service signals the end', () => {
  const WHOLE = `${ASKED}?`;
  async function started() {
    const r = rig();
    await r.svc.start(OVERLAY);
    return { r, m: r.current() };
  }

  it('the answer is started from it once eager arrives and shown when the turn ends with those words, from one question call', async () => {
    const { r, m } = await started();
    r.say(m.others, 0, ASKED, 'update');
    expect(r.calls).toHaveLength(0); // no question mark yet
    r.say(m.others, 0, WHOLE, 'update');
    expect(r.calls).toHaveLength(1);
    r.calls[0].settle(question(WHOLE));
    await flush();
    expect(r.answers).toHaveLength(0); // held until eager so mid-turn question marks do not start wasted answers
    r.say(m.others, 0, WHOLE, 'update');
    r.say(m.others, 0, WHOLE, 'eager');
    expect(r.answers).toHaveLength(1);
    expect(r.onAuto).not.toHaveBeenCalled();
    r.say(m.others, 0, WHOLE);
    expect(r.onAuto).toHaveBeenCalledOnce();
    expect(r.calls).toHaveLength(1);
    expect(r.answers).toHaveLength(1);
    expect(r.answers[0].cancel).not.toHaveBeenCalled();
  });

  it('more words end it: the call is stopped, or the answer started from it is dropped', async () => {
    const { r, m } = await started();
    r.say(m.others, 0, WHOLE, 'update');
    r.say(m.others, 0, `${WHOLE} I mean`, 'update');
    expect(r.calls[0].signal.aborted).toBe(true);
    r.say(m.others, 0, `${WHOLE} I mean in production?`, 'update');
    r.say(m.others, 0, `${WHOLE} I mean in production?`, 'eager');
    r.calls[1].settle(question(WHOLE));
    await flush();
    expect(r.answers).toHaveLength(1);
    r.say(m.others, 0, `${WHOLE} I mean in production? Because`, 'update');
    expect(r.answers[0].cancel).toHaveBeenCalled();
    expect(r.onAuto).not.toHaveBeenCalled();
  });

  it('the call for a turn that has ended goes on when the next turn holds a question mark', async () => {
    const { r, m } = await started();
    r.say(m.others, 0, ASKED);
    r.say(m.others, 1, `${NEXT}?`, 'update');
    expect(r.calls).toHaveLength(1);
    r.calls[0].settle(question(WHOLE));
    await flush();
    expect(r.onAuto).toHaveBeenCalledOnce();
  });

  it('so does the call that was started before that turn ended', async () => {
    const { r, m } = await started();
    r.say(m.others, 0, WHOLE, 'update');
    r.say(m.others, 0, WHOLE);
    r.say(m.others, 1, `${NEXT}?`, 'update');
    expect(r.calls).toHaveLength(1);
    r.calls[0].settle(question(WHOLE));
    await flush();
    expect(r.onAuto).toHaveBeenCalledOnce();
  });

  it('words that come late, for a turn that has ended, start nothing', async () => {
    const { r, m } = await started();
    r.flags.auto = false;
    r.say(m.others, 0, WHOLE);
    r.flags.auto = true;
    r.say(m.others, 0, WHOLE, 'update');
    expect(r.calls).toHaveLength(0);
  });

  it('your own question starts nothing', async () => {
    const { r, m } = await started();
    r.say(m.you, 0, WHOLE, 'update');
    expect(r.calls).toHaveLength(0);
  });
});

describe('the destination is checked again at every step of an automatic answer', () => {
  async function earlyCallOut() {
    const r = rig();
    await r.svc.start(OVERLAY);
    const m = r.current();
    r.say(m.others, 0, ASKED, 'eager');
    return { r, m };
  }

  it('changed while the early call is out: no answer is started and automatic answers pause', async () => {
    const { r } = await earlyCallOut();
    r.destination.current = 'openai';
    r.calls[0].settle(question(`${ASKED}?`));
    await flush();
    expect(r.answers).toHaveLength(0);
    expect(r.onAuto).not.toHaveBeenCalled();
    expect(r.paused).toHaveBeenCalledOnce();
  });

  it('changed while the call for a finished turn is out: no answer is started and automatic answers pause', async () => {
    const r = rig();
    await r.svc.start(OVERLAY);
    r.say(r.current().others, 0, ASKED); // the turn ends with no early signal: calls[0] is the finished-turn call
    expect(r.calls).toHaveLength(1);
    r.destination.current = 'openai';
    r.calls[0].settle(question(`${ASKED}?`));
    await flush();
    expect(r.answers).toHaveLength(0);
    expect(r.onAuto).not.toHaveBeenCalled();
    expect(r.svc.takeAutoInput()).toBeNull();
    expect(r.paused).toHaveBeenCalledOnce();
  });

  it('changed before the turn is heard: no question call is made and automatic answers pause', async () => {
    const r = rig();
    await r.svc.start(OVERLAY);
    r.destination.current = 'openai';
    r.say(r.current().others, 0, ASKED, 'eager');
    r.say(r.current().others, 0, ASKED);
    await flush();
    expect(r.calls).toHaveLength(0);
    expect(r.answers).toHaveLength(0);
    expect(r.paused).toHaveBeenCalledOnce();
  });

  it('changed after the early answer started, before the turn ended: the bar is never told and the answer is dropped', async () => {
    const { r, m } = await earlyCallOut();
    r.calls[0].settle(question(`${ASKED}?`));
    await flush();
    expect(r.answers).toHaveLength(1);
    r.destination.current = 'openai';
    r.say(m.others, 0, ASKED);
    expect(r.onAuto).not.toHaveBeenCalled();
    expect(r.answers[0].cancel).toHaveBeenCalled();
    expect(r.paused).toHaveBeenCalledOnce();
  });

  it('changed after the bar was told, before it took the question: nothing is handed out and the answer is dropped', async () => {
    const { r, m } = await earlyCallOut();
    r.calls[0].settle(question(`${ASKED}?`));
    await flush();
    r.say(m.others, 0, ASKED);
    expect(r.onAuto).toHaveBeenCalledOnce();
    r.destination.current = 'openai';
    expect(r.svc.takeAutoInput()).toBeNull();
    expect(r.answers[0].cancel).toHaveBeenCalled();
    expect(r.paused).toHaveBeenCalledOnce();
  });
});

describe('a meeting ends in one order', () => {
  it('work under way is dropped, the streams close with the meeting already over, the windows are told, the reason last', async () => {
    const r = rig();
    await r.svc.start(OVERLAY);
    const m = r.current();
    r.say(m.others, 0, ASKED, 'eager');
    r.calls[0].settle(question(`${ASKED}?`));
    await flush();
    r.say(m.others, 0, ASKED); // confirmed: held for the bar, with its answer (answers[0])
    expect(r.onAuto).toHaveBeenCalledOnce();
    r.say(m.others, 1, NEXT, 'eager'); // calls[1] is out
    r.order.length = 0;
    r.svc.stop();
    expect(r.order).toEqual([
      'abort:warm',
      'cancel:answer0',
      'abort:call1',
      'close:0:idle',
      'close:1:idle', // the PC audio's stream, then the microphone's; each reported its own close, which ended nothing
      'passive:false',
      'active:false',
      'state:idle',
      'transcript:0',
      'ended',
      'end:null',
    ]);
    expect(r.ends).toEqual([{ message: null }]);
  });

  it('the call for a finished turn is ended with the meeting', async () => {
    const r = rig();
    await r.svc.start(OVERLAY);
    r.say(r.current().others, 0, ASKED);
    r.order.length = 0;
    r.svc.stop();
    expect(r.order.slice(0, 3)).toEqual(['abort:warm', 'abort:call0', 'close:0:idle']);
    expect(r.calls[0].signal.aborted).toBe(true);
  });
});

describe('a source that was closed on purpose is deaf to its old stream', () => {
  it('switched off: a late turn is not heard and a late close ends nothing, while the other source goes on', async () => {
    const r = rig();
    await r.svc.start(OVERLAY);
    const m = r.current();
    r.svc.setSource(OVERLAY, 'pc', false);
    r.say(m.others, 3, ASKED); // the old stream's turn, after the switch-off
    m.others.onClose('error');
    expect(r.calls).toHaveLength(0);
    expect(r.svc.status()).toMatchObject({ state: 'listening', pcOn: false, pcUnavailable: false });
    expect(r.ends).toEqual([]);
    r.say(m.you, 0, 'I will check the queue limit'); // the microphone's stream is still this meeting's
    expect(r.svc.askInput()!.heard).toEqual(['You: I will check the queue limit']);
  });

  it('capture failed: a late turn is not heard and a late close does not end the meeting', async () => {
    const r = rig();
    await r.svc.start(OVERLAY);
    const m = r.current();
    r.svc.captureFailed(OVERLAY);
    r.say(m.others, 3, ASKED);
    m.others.onClose('error');
    expect(r.calls).toHaveLength(0);
    expect(r.svc.status()).toMatchObject({ state: 'listening', pcOn: true, pcUnavailable: true });
    expect(r.ends).toEqual([]);
    expect(r.svc.askInput()).toBeNull();
  });
});

describe('a meeting stopped while its streams are still opening', () => {
  it('closes the streams that open late, flips no state and tells nobody again', async () => {
    const r = rig();
    const gates: Array<(s: SttSession) => void> = [];
    r.open.mockImplementation(() => new Promise<SttSession>((resolve) => void gates.push(resolve)));
    const started = r.svc.start(OVERLAY);
    expect(r.svc.status().state).toBe('starting');
    expect(gates).toHaveLength(2);
    r.svc.stop();
    r.order.length = 0;
    const close = vi.fn();
    for (const open of gates) open({ sendAudio: () => true, close });
    expect(await started).toMatchObject({ ok: false });
    expect(close).toHaveBeenCalledTimes(2);
    expect(r.svc.status().state).toBe('idle');
    expect(r.order).toEqual([]);
    expect(r.ends).toEqual([{ message: null }]);
  });
});

describe('late events belong to their meeting', () => {
  it('a reply, a close, a turn or a count from the stopped meeting changes nothing in the next one', async () => {
    const r = rig();
    await r.svc.start(OVERLAY);
    const first = r.current();
    r.say(first.others, 0, ASKED); // calls[0]: the automatic question call is out
    const handle = r.svc.beginAsk('manual');
    const key = r.svc.writeOutAsk(); // calls[1]: the Answer key's call is out
    r.svc.stop();
    expect(await key).toBeNull();
    await r.svc.start(OVERLAY);
    r.say(first.others, 4, 'a ghost of the last meeting');
    first.others.onClose('error');
    first.you.onClose('error');
    r.calls[0].settle(question(`${ASKED}?`));
    r.calls[1].settle(question(`${ASKED}?`));
    handle.noteAnswer({ coverage: 'none', topicIds: [], text: 'x', notFound: true });
    await flush();
    expect(r.svc.status()).toMatchObject({ state: 'listening', micOn: true, micUnavailable: false });
    expect(r.onAuto).not.toHaveBeenCalled();
    expect(r.svc.takeAutoInput()).toBeNull();
    expect(r.svc.gaps()).toMatchObject({ answers: 0, total: 0 });
    expect(r.svc.askInput()).toBeNull();
    expect(r.ends).toEqual([{ message: null }]);
  });
});

describe('an automatic Ask checks the destination once, after it takes the question and before anything is sent', () => {
  const wc = () => ({ id: 1, isDestroyed: () => false, send: vi.fn() });
  function api(steps: string[], holds: boolean, early?: { attach: () => Promise<boolean>; cancel: () => void }) {
    return {
      status: () => ({ state: 'listening' as const }),
      askInput: () => null,
      beginAsk: () => ({ firstToken: () => undefined, noteAnswer: () => undefined }),
      projectId: () => 'p1',
      takeAutoInput: () => {
        steps.push('take');
        return { query: 'q', heard: ['Others: q'], ...(early ? { early } : {}) };
      },
      autoDestinationHolds: () => {
        steps.push('holds');
        return holds;
      },
      activeTopic: () => ({ ids: [] as string[], titles: [] as string[] }),
      topicSettled: () => Promise.resolve(),
      writeOutAsk: async () => {
        steps.push('write-out');
        return null;
      },
      noteAsked: () => {
        steps.push('noted');
        return () => undefined;
      },
    };
  }

  it('holds: taken, checked, noted, then sent; no Answer key call', async () => {
    const { meetingAsk } = await loadAsk();
    const steps: string[] = [];
    const stream = vi.fn(async () => {
      steps.push('stream');
      return { kind: 'superseded' as const };
    });
    await meetingAsk(
      wc() as never,
      1,
      {
        meeting: api(steps, true),
        activeProject: () => 'p1',
        stream: stream as never,
        ask: vi.fn() as never,
        cancelRunning: vi.fn(),
      },
      true,
    );
    expect(steps).toEqual(['take', 'holds', 'noted', 'stream']);
    expect(steps).not.toContain('write-out'); // the question call already wrote the question out
  });

  it("does not hold: nothing is noted or sent, the held answer is dropped and this window's answer is stopped", async () => {
    const { meetingAsk } = await loadAsk();
    const steps: string[] = [];
    const early = { attach: vi.fn(async () => true), cancel: vi.fn() };
    const cancelRunning = vi.fn();
    const stream = vi.fn();
    await expect(
      meetingAsk(
        wc() as never,
        1,
        {
          meeting: api(steps, false, early),
          activeProject: () => 'p1',
          stream: stream as never,
          ask: vi.fn() as never,
          cancelRunning,
        },
        true,
      ),
    ).resolves.toEqual({ kind: 'superseded' });
    expect(steps).toEqual(['take', 'holds']);
    expect(steps).not.toContain('write-out');
    expect(early.cancel).toHaveBeenCalledOnce();
    expect(cancelRunning).toHaveBeenCalledOnce();
    expect(stream).not.toHaveBeenCalled();
  });
});
