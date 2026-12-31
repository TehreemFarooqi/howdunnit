import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ASK_REPLACED,
  MeetingService,
  type MeetingDeps,
  type QuestionCallRequest,
} from '../../../../src/main/services/meeting/meeting';
import type { QuestionCallOutcome } from '../../../../src/main/services/meeting/question-call';
import type { MeetingTranscript } from '../../../../src/shared/types';
import type { SttHandlers, SttSession } from '../../../../src/main/services/stt/provider';
import { OVERLAY, note, setup as buildService } from '../../../helpers/meeting-service';

const destination = { current: 'anthropic' };

/** Lets every promise that is already settled run its continuation. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const skip: QuestionCallOutcome = { ok: true, result: { kind: 'skip' } };
const question = (text: string): QuestionCallOutcome => ({ ok: true, result: { kind: 'question', text } });

type Call = (c: QuestionCallRequest, signal: AbortSignal) => Promise<QuestionCallOutcome>;

/** The turn the call is to judge (for the Answer key, the last one heard), and what an Answer key call is told was answered. */
const judged = (c: QuestionCallRequest): string => (c.kind === 'turn' ? c.turn : c.turns.at(-1)!.text);
const answeredList = (c: QuestionCallRequest): string[] | undefined =>
  c.kind === 'answer-key' ? c.answered : undefined;

/** The default question call: writes the turn it was asked to judge out as "Written: <turn>". */
const writesTurnOut: Call = async (c) => question(`Written: ${judged(c)}`);

async function setup(over: Partial<MeetingDeps> & { call?: Call } = {}) {
  destination.current = 'anthropic';
  const { call, ...rest } = over;
  const ask = vi.fn<Call>(call ?? writesTurnOut);
  const onAuto = vi.fn();
  const { svc, handlers } = buildService({
    takeAgreement: () => note({ autoAnswer: true, destination: 'anthropic' }),
    answerDestination: () => destination.current,
    now: () => 0,
    autoAnswer: () => true,
    questionCall: ask,
    onAutoQuestion: onAuto,
    ...rest,
  });
  await svc.start(OVERLAY);
  const say = (turnIndex: number, text: string, kind: 'start' | 'update' | 'end' | 'resumed' = 'end'): void =>
    handlers().onTurn({ kind, turnIndex, text });
  return { svc, ask, onAuto, say, handlers };
}

/** Question calls that stay out until the test settles them, and end at once when aborted. */
function pendingCalls() {
  const calls: Array<{ request: QuestionCallRequest; signal: AbortSignal; settle: (o: QuestionCallOutcome) => void }> =
    [];
  const call: Call = (request, signal) =>
    new Promise((resolve) => {
      calls.push({ request, signal, settle: resolve });
      signal.addEventListener('abort', () => resolve({ ok: false, reason: 'aborted' }));
    });
  return { calls, call };
}

afterEach(() => vi.restoreAllMocks());

describe('the question call in the meeting service', () => {
  it('small talk makes no call at all, and a turn the rules call an ask is sent to the call', async () => {
    const s = await setup();
    s.say(0, 'Hey, how are you?');
    s.say(1, 'Thanks everyone, see you next week');
    await flush();
    expect(s.ask).not.toHaveBeenCalled();
    s.say(2, 'Can you walk me through the retry settings?');
    await flush();
    expect(s.ask).toHaveBeenCalledOnce();
    expect(s.ask.mock.calls[0][0]).toMatchObject({ kind: 'turn', turn: 'Can you walk me through the retry settings?' });
  });

  it('a finished turn the call writes out is held for an automatic answer, as the written-out question, with the tail as heard', async () => {
    const s = await setup();
    s.say(0, 'We merged the retry change yesterday');
    await flush();
    s.ask.mockClear();
    s.onAuto.mockClear();
    s.say(1, 'How does the worker retry a failed job');
    await flush();
    expect(s.ask).toHaveBeenCalledOnce();
    expect(s.ask.mock.calls[0][0]).toEqual({
      kind: 'turn',
      projectId: 'p1',
      before: [{ speaker: 'others', text: 'We merged the retry change yesterday', answered: false }],
      turn: 'How does the worker retry a failed job',
    });
    expect(s.onAuto).toHaveBeenCalledOnce();
    expect(s.svc.takeAutoInput()).toEqual({
      query: 'Written: How does the worker retry a failed job',
      heard: ['Others: We merged the retry change yesterday', 'Others: How does the worker retry a failed job'],
    });
    expect(s.svc.takeAutoInput()).toBeNull(); // taken once
  });

  it('a question already held is dropped, with its early answer, when automatic answers are switched off before it is taken', async () => {
    let on = true;
    const s = await setup({ autoAnswer: () => on });
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
    on = false; // switched off from the bar while the question waits
    expect(s.svc.takeAutoInput()).toBeNull();
  });

  it('only a finished turn is judged', async () => {
    const s = await setup();
    s.say(0, 'How does the worker', 'start');
    s.say(0, 'How does the worker retry', 'update');
    await flush();
    expect(s.ask).not.toHaveBeenCalled();
    expect(s.onAuto).not.toHaveBeenCalled();
  });

  it('every finished turn of the other side of at least three words makes one call; a shorter one makes none', async () => {
    const s = await setup({ call: async () => skip });
    s.say(0, 'Thanks all for joining');
    s.say(1, 'For which one?');
    s.say(2, 'Right, thanks');
    s.say(3, 'Yes');
    s.say(4, '   ');
    await flush();
    expect(s.ask).toHaveBeenCalledTimes(2);
    expect(judged(s.ask.mock.calls[0][0])).toBe('Thanks all for joining');
    expect(judged(s.ask.mock.calls[1][0])).toBe('For which one?');
  });

  it('a skip starts nothing', async () => {
    const s = await setup({ call: async () => skip });
    s.say(0, 'Thanks all for joining');
    await flush();
    expect(s.onAuto).not.toHaveBeenCalled();
    expect(s.svc.takeAutoInput()).toBeNull();
  });

  it('a failed call, a rejected one and one that throws start nothing and leave the meeting listening', async () => {
    for (const call of [
      async () => ({ ok: false as const, reason: 'failed' as const }),
      () => Promise.reject(new Error('boom')),
      () => {
        throw new Error('boom');
      },
    ]) {
      const s = await setup({ call });
      s.say(0, 'How does the worker retry a failed job');
      await flush();
      expect(s.onAuto).not.toHaveBeenCalled();
      expect(s.svc.takeAutoInput()).toBeNull();
      expect(s.svc.status().state).toBe('listening');
    }
  });

  it('the same finished turn arriving twice is judged once', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry a failed job');
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.ask).toHaveBeenCalledOnce();
    expect(s.onAuto).toHaveBeenCalledOnce();
  });

  it('with the setting off no call is made, and the hotkey path still works', async () => {
    const s = await setup({ autoAnswer: () => false });
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.ask).not.toHaveBeenCalled();
    expect(s.onAuto).not.toHaveBeenCalled();
    expect(s.svc.takeAutoInput()).toBeNull();
    expect(s.svc.askInput()?.query).toBe('How does the worker retry a failed job');
  });

  it('with no question call in the deps nothing is judged', async () => {
    const s = await setup({ questionCall: undefined });
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.onAuto).not.toHaveBeenCalled();
  });

  it('the setting is read at each turn, and again when the call comes back', async () => {
    let on = false;
    const s = await setup({ autoAnswer: () => on });
    s.say(0, 'How does the worker retry a failed job');
    on = true;
    s.say(1, 'Why does the cache clear on start');
    await flush();
    expect(s.ask).toHaveBeenCalledOnce();
    expect(s.onAuto).toHaveBeenCalledOnce();
    const late = pendingCalls();
    const t = await setup({ autoAnswer: () => on, call: late.call });
    t.say(0, 'How does the worker retry a failed job');
    on = false; // switched off while the call is out
    late.calls[0].settle(question('How does the worker retry a failed job?'));
    await flush();
    expect(t.onAuto).not.toHaveBeenCalled();
  });

  it('a newer finished turn of the other side ends the call in flight and starts one over both turns', async () => {
    const p = pendingCalls();
    const s = await setup({ call: p.call });
    s.say(0, 'How does the worker pick up a job');
    s.say(1, 'For which one?');
    await flush();
    expect(p.calls).toHaveLength(2);
    expect(p.calls[0].signal.aborted).toBe(true);
    expect(p.calls[1].signal.aborted).toBe(false);
    expect(p.calls[1].request).toMatchObject({
      before: [{ text: 'How does the worker pick up a job' }],
      turn: 'For which one?',
    });
    // The first call settling late with a question changes nothing; the second one fills the slot.
    p.calls[0].settle(question('OLD'));
    await flush();
    expect(s.onAuto).not.toHaveBeenCalled();
    p.calls[1].settle(question('How does the worker pick up a job, for which job?'));
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
    expect(s.svc.takeAutoInput()?.query).toBe('How does the worker pick up a job, for which job?');
  });

  it('a newer turn too short to be judged leaves the call in flight alone', async () => {
    const p = pendingCalls();
    const s = await setup({ call: p.call });
    s.say(0, 'How does the worker pick up a job');
    s.say(1, 'Right');
    await flush();
    expect(p.calls).toHaveLength(1);
    expect(p.calls[0].signal.aborted).toBe(false);
  });

  it('a newer question replaces one that has not been taken yet', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    s.say(1, 'Why does the cache clear on start');
    await flush();
    expect(s.svc.takeAutoInput()?.query).toBe('Written: Why does the cache clear on start');
  });

  it('a manual Ask takes the pending automatic question away, and ends a call still out', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.svc.askInput()).not.toBeNull();
    expect(s.svc.takeAutoInput()).toBeNull();
    const p = pendingCalls();
    const t = await setup({ call: p.call });
    t.say(0, 'How does the worker retry a failed job');
    t.svc.askInput();
    expect(p.calls[0].signal.aborted).toBe(true);
    p.calls[0].settle(question('late'));
    await flush();
    expect(t.onAuto).not.toHaveBeenCalled();
  });

  it('nothing is held after the meeting stops, a call still out is ended, and a late turn does nothing', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    s.svc.stop();
    expect(s.svc.takeAutoInput()).toBeNull();
    s.onAuto.mockClear();
    s.say(1, 'Why does the cache clear on start');
    await flush();
    expect(s.onAuto).not.toHaveBeenCalled();
    const p = pendingCalls();
    const t = await setup({ call: p.call });
    t.say(0, 'How does the worker retry a failed job');
    t.svc.stop();
    expect(p.calls[0].signal.aborted).toBe(true);
    p.calls[0].settle(question('late'));
    await flush();
    expect(t.onAuto).not.toHaveBeenCalled();
  });

  it('a notify that throws does not break the meeting', async () => {
    const s = await setup({
      onAutoQuestion: () => {
        throw new Error('boom');
      },
    });
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.svc.status().state).toBe('listening');
  });

  it('logs nothing at all about the turn or the written question', async () => {
    const calls: unknown[][] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void calls.push(a));
    const s = await setup();
    s.say(0, 'How does the secret retry a failed job');
    await flush();
    s.svc.takeAutoInput();
    s.say(1, 'And the secret again, please');
    await flush();
    s.svc.stop();
    expect(JSON.stringify(calls)).not.toContain('secret');
  });
});

describe('the questions already answered, told to the question call of the Answer key', () => {
  it('are the last three heard questions an answer was started for, oldest first', async () => {
    const s = await setup({ autoAnswer: () => false });
    for (const q of ['q one', 'q two', 'q three', 'q four']) s.svc.noteAsked(q);
    s.say(0, 'How does the worker retry a failed job');
    await s.svc.writeOutAsk();
    expect(answeredList(s.ask.mock.calls[0][0])).toEqual(['q two', 'q three', 'q four']);
  });

  it('are only those of the last two minutes, so that a question asked again later is answered again', async () => {
    let clock = 0;
    const s = await setup({ now: () => clock, autoAnswer: () => false });
    s.svc.noteAsked('q one');
    clock += 90_000;
    s.svc.noteAsked('q two');
    clock += 60_000;
    s.say(0, 'How does the worker retry a failed job');
    await s.svc.writeOutAsk();
    expect(answeredList(s.ask.mock.calls[0][0])).toEqual(['q two']);
  });

  it('are cleared when the meeting ends, and the next meeting starts with none', async () => {
    const notes = [1, 2].map(() => ({
      projectId: 'p1',
      microphone: false,
      autoAnswer: true,
      hideFromScreenShare: false,
      destination: 'anthropic',
    }));
    const s = await setup({ takeAgreement: () => notes.shift() ?? null, autoAnswer: () => false });
    s.svc.noteAsked('q one');
    s.svc.stop();
    await s.svc.start(OVERLAY);
    s.say(0, 'How does the worker retry a failed job');
    await s.svc.writeOutAsk();
    expect(answeredList(s.ask.mock.calls[0][0])).toEqual([]);
  });

  it('are not kept when no meeting is listening', async () => {
    const s = await setup({ autoAnswer: () => false });
    s.svc.stop();
    s.svc.noteAsked('after the end');
    const t = await setup({ autoAnswer: () => false });
    t.say(0, 'How does the worker retry a failed job');
    await t.svc.writeOutAsk();
    expect(answeredList(t.ask.mock.calls[0][0])).toEqual([]);
  });
});

describe('the Answer key writes the question out', () => {
  it('asks over everything heard, and gives the question back', async () => {
    const s = await setup({
      autoAnswer: () => false,
      call: async () => question('Which retry limit does the worker use?'),
    });
    s.say(0, 'We were talking about retries');
    s.say(1, 'For which one?');
    expect(await s.svc.writeOutAsk()).toBe('Which retry limit does the worker use?');
    expect(s.ask).toHaveBeenCalledOnce();
    expect(s.ask.mock.calls[0][0]).toEqual({
      kind: 'answer-key',
      projectId: 'p1',
      turns: [
        { speaker: 'others', text: 'We were talking about retries' },
        { speaker: 'others', text: 'For which one?' },
      ],
      answered: [],
    });
  });

  it('works whether automatic answers are on or off', async () => {
    const s = await setup({ autoAnswer: () => false, call: async () => question('Q?') });
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.ask).not.toHaveBeenCalled(); // no automatic call
    expect(await s.svc.writeOutAsk()).toBe('Q?');
  });

  it('gives null for a skip, a failure, a throw, no turns, no call and no meeting', async () => {
    for (const call of [
      async () => skip,
      async () => ({ ok: false as const, reason: 'failed' as const }),
      () => Promise.reject(new Error('x')),
    ]) {
      const s = await setup({ autoAnswer: () => false, call });
      s.say(0, 'How does the worker retry a failed job');
      expect(await s.svc.writeOutAsk()).toBeNull();
    }
    const empty = await setup();
    expect(await empty.svc.writeOutAsk()).toBeNull();
    const none = await setup({ questionCall: undefined });
    none.say(0, 'How does the worker retry a failed job');
    expect(await none.svc.writeOutAsk()).toBeNull();
    none.svc.stop();
    expect(await none.svc.writeOutAsk()).toBeNull();
  });

  it('gives null after the limit even when the call ignores its signal', async () => {
    const s = await setup({ autoAnswer: () => false, call: () => new Promise<QuestionCallOutcome>(() => undefined) });
    s.say(0, 'How does the worker retry a failed job');
    // The limit is a timer inside the call: the test fires it with a fake clock instead of waiting for it.
    vi.useFakeTimers();
    try {
      const written = s.svc.writeOutAsk(30);
      await vi.advanceTimersByTimeAsync(30);
      expect(await written).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives null when the meeting ends while the call is out', async () => {
    const p = pendingCalls();
    const s = await setup({ autoAnswer: () => false, call: p.call });
    s.say(0, 'How does the worker retry a failed job');
    const out = s.svc.writeOutAsk(5000);
    s.svc.stop();
    expect(await out).toBeNull();
    expect(p.calls[0].signal.aborted).toBe(true);
  });
});

describe('the pending question expires', () => {
  it('is handed over within 30 s of being heard and dropped after', async () => {
    let clock = 1000;
    const s = await setup({ now: () => clock });
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    clock += 29_999;
    expect(s.svc.takeAutoInput()?.query).toBe('Written: How does the worker retry a failed job');
    s.say(1, 'Why does the cache clear on start');
    await flush();
    clock += 30_001;
    expect(s.svc.takeAutoInput()).toBeNull();
  });
});

describe('Ask timing names its trigger', () => {
  it('a manual Ask records manual and an automatic one records auto', async () => {
    const recordLatency = vi.fn();
    let clock = 0;
    const s = await setup({ recordLatency, now: () => clock });
    const manual = s.svc.beginAsk();
    clock = 40;
    manual.firstToken();
    const auto = s.svc.beginAsk('auto');
    clock = 90;
    auto.firstToken();
    expect(recordLatency.mock.calls).toEqual([
      [40, 'manual'],
      [50, 'auto'],
    ]);
  });
});

describe('auto-answer is a live switch: the setting decides, from the moment it changes', () => {
  const note =
    (autoAnswer: boolean, destination = 'anthropic') =>
    () => ({ projectId: 'p1', microphone: false, autoAnswer, hideFromScreenShare: false, destination });

  it('a meeting started with automatic answers off answers on its own once switched on, and stops when switched off', async () => {
    let on = false;
    const s = await setup({ takeAgreement: note(false), autoAnswer: () => on });
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.ask).not.toHaveBeenCalled();
    on = true; // switched on from the bar in the middle of the meeting
    s.say(1, 'Why does the cache clear on start');
    await flush();
    expect(s.onAuto).toHaveBeenCalled();
    s.ask.mockClear();
    s.onAuto.mockClear();
    on = false;
    s.say(2, 'Where are invoices written to disk');
    await flush();
    expect(s.onAuto).not.toHaveBeenCalled();
    expect(s.ask).not.toHaveBeenCalled();
  });

  it('the status says whether automatic answers are on now, as the setting is', async () => {
    let on = false;
    const s = await setup({ takeAgreement: note(false), autoAnswer: () => on });
    expect(s.svc.status().autoAnswer).toBe(false);
    on = true;
    expect(s.svc.status().autoAnswer).toBe(true);
  });

  it('no note is no meeting at all, so nothing is judged', async () => {
    const s = await setup({ takeAgreement: () => null });
    expect(s.svc.status().state).toBe('error');
    expect(() => s.say(0, 'How does the worker retry a failed job')).toThrow(); // no session was ever opened
    expect(s.ask).not.toHaveBeenCalled();
  });

  it('the next meeting needs its own note: with none it does not start, whatever the setting says', async () => {
    const notes = [
      { projectId: 'p1', microphone: false, autoAnswer: true, hideFromScreenShare: false, destination: 'anthropic' },
    ];
    const s = await setup({ takeAgreement: () => notes.shift() ?? null });
    s.svc.stop();
    await s.svc.start(OVERLAY);
    expect(s.svc.status().state).toBe('error');
    expect(s.ask).not.toHaveBeenCalled();
  });
});

describe('the answer destination is pinned to the one the agreement named', () => {
  it('a changed provider after consent stops automatic answers for the rest of the meeting, and no further call is made', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
    destination.current = 'ollama';
    s.say(1, 'Why does the cache clear on start');
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
    expect(s.ask).toHaveBeenCalledOnce();
    expect(s.svc.takeAutoInput()).toBeNull(); // the pending slot was cleared
    destination.current = 'anthropic'; // changing it back does not turn it on again
    s.say(2, 'Where do we store the settings');
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
    expect(s.ask).toHaveBeenCalledOnce();
  });

  it('a change while a call is out ends it and holds nothing', async () => {
    const p = pendingCalls();
    const s = await setup({ call: p.call });
    s.say(0, 'How does the worker retry a failed job');
    destination.current = 'ollama';
    s.say(1, 'Why does the cache clear on start');
    await flush();
    expect(p.calls[0].signal.aborted).toBe(true);
    expect(p.calls).toHaveLength(1);
    expect(s.onAuto).not.toHaveBeenCalled();
  });

  it('a question held before the change is not handed out after it', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    destination.current = 'gemini';
    expect(s.svc.takeAutoInput()).toBeNull();
  });

  it('a changed model counts too', async () => {
    const agreed = JSON.stringify(['ollama', 'http://localhost:11434', 'm1']);
    const s = await setup({
      takeAgreement: () => ({
        projectId: 'p1',
        microphone: false,
        autoAnswer: true,
        hideFromScreenShare: false,
        destination: agreed,
      }),
    });
    destination.current = agreed;
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
    destination.current = JSON.stringify(['ollama', 'http://localhost:11434', 'm2']);
    s.say(1, 'Why does the cache clear on start');
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
  });

  it('the manual path still works after the change', async () => {
    const s = await setup();
    destination.current = 'ollama';
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.svc.askInput()?.query).toBe('How does the worker retry a failed job');
  });

  it('tells the overlay once that auto-answer paused', async () => {
    const paused = vi.fn();
    const s = await setup({ onAutoPaused: paused });
    destination.current = 'ollama';
    s.say(0, 'How does the worker retry a failed job');
    s.say(1, 'Why does the cache clear on start');
    await flush();
    expect(paused).toHaveBeenCalledOnce();
  });

  it('a note that names no destination cannot start automatic answers while answers have one', async () => {
    const s = await setup({
      takeAgreement: () => ({
        projectId: 'p1',
        microphone: false,
        autoAnswer: true,
        hideFromScreenShare: false,
        destination: '',
      }),
    });
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.onAuto).not.toHaveBeenCalled();
    expect(s.ask).not.toHaveBeenCalled();
  });
});

describe('autoDestinationHolds: the pin is checked again right before dispatch', () => {
  it('holds while the destination is the consented one', async () => {
    const s = await setup();
    expect(s.svc.autoDestinationHolds()).toBe(true);
  });

  it('a change after hand-out fails the check, pauses auto-answer and tells the overlay once', async () => {
    const paused = vi.fn();
    const s = await setup({ onAutoPaused: paused });
    s.say(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.svc.takeAutoInput()).not.toBeNull();
    destination.current = 'anthropic|m2';
    expect(s.svc.autoDestinationHolds()).toBe(false);
    expect(s.svc.autoDestinationHolds()).toBe(false);
    expect(paused).toHaveBeenCalledOnce();
  });

  it('is false with no meeting listening', () => {
    expect(new MeetingService({} as MeetingDeps).autoDestinationHolds()).toBe(false);
  });
});

describe('microphone echo and the two speakers', () => {
  async function withMic(call: Call = writesTurnOut) {
    const handlers: SttHandlers[] = [];
    const ask = vi.fn<Call>(call);
    const onAuto = vi.fn();
    const topicSearch = vi.fn((_t: string) => []);
    const transcripts: MeetingTranscript[] = [];
    const session = { sendAudio: vi.fn(() => true), close: vi.fn() } satisfies SttSession;
    const { svc, tick } = buildService(
      {
        takeAgreement: () => note({ microphone: true, autoAnswer: true, destination: 'anthropic' }),
        answerDestination: () => 'anthropic',
        emitTranscript: (t) => transcripts.push(t),
        autoAnswer: () => true,
        questionCall: ask,
        onAutoQuestion: onAuto,
        topicSearch,
      },
      async (h: SttHandlers) => (handlers.push(h), session),
    );
    await svc.start(OVERLAY);
    type Kind = 'start' | 'update' | 'end';
    return {
      svc,
      ask,
      onAuto,
      topicSearch,
      transcripts,
      others: (i: number, text: string, kind: Kind = 'end') => handlers[0].onTurn({ kind, turnIndex: i, text }),
      you: (i: number, text: string, kind: Kind = 'end') => handlers[1].onTurn({ kind, turnIndex: i, text }),
      tick,
    };
  }

  it('an echoed you turn never reaches the tail, the topic tracker, the overlay transcript or an Ask', async () => {
    const s = await withMic();
    s.others(0, 'we should retry the failed job later');
    s.ask.mockClear();
    s.topicSearch.mockClear();
    s.tick(1500);
    s.you(0, 'we should retry the failed job', 'update'); // shown while it is still open
    s.you(0, 'we should retry the failed job', 'end');
    expect(s.transcripts.at(-1)!.turns.map((x) => [x.speaker, x.text])).toEqual([
      ['others', 'we should retry the failed job later'],
    ]);
    expect(s.svc.askInput()!.heard).toEqual(['Others: we should retry the failed job later']);
    expect(s.topicSearch).not.toHaveBeenCalled();
    expect(s.ask).not.toHaveBeenCalled();
    s.you(0, 'we should retry the failed job', 'end'); // a repeat of the dropped turn stays dropped
    expect(s.svc.askInput()!.heard).toHaveLength(1);
  });

  it('an echo whose microphone turn ended before the others turn is removed when that turn ends', async () => {
    const s = await withMic();
    s.you(0, 'we should retry the failed job');
    expect(s.transcripts.at(-1)!.turns.map((x) => x.speaker)).toEqual(['you']);
    s.tick(500);
    s.others(0, 'we should retry the failed job later');
    expect(s.transcripts.at(-1)!.turns.map((x) => x.speaker)).toEqual(['others']);
    expect(s.svc.askInput()!.heard).toEqual(['Others: we should retry the failed job later']);
  });

  it('a you turn that is not an echo is kept', async () => {
    const s = await withMic();
    s.others(0, 'we should retry the failed job later');
    s.tick(1500);
    s.you(0, 'I think the limit is three attempts');
    expect(s.svc.askInput()!.heard).toEqual([
      'Others: we should retry the failed job later',
      'You: I think the limit is three attempts',
    ]);
  });

  it('a question spoken by you never makes a call; a turn from others does, and the call sees both sides', async () => {
    const s = await withMic();
    s.you(0, 'How does the worker retry a failed job');
    await flush();
    expect(s.ask).not.toHaveBeenCalled();
    expect(s.onAuto).not.toHaveBeenCalled();
    s.others(0, 'Why does the cache clear on start');
    await flush();
    expect(s.ask).toHaveBeenCalledOnce();
    expect(s.ask.mock.calls[0][0]).toMatchObject({
      before: [{ speaker: 'you', text: 'How does the worker retry a failed job' }],
      turn: 'Why does the cache clear on start',
    });
    expect(s.onAuto).toHaveBeenCalledOnce();
  });

  it('the tail of an automatic answer ends at the judged turn; later speech follows the question', async () => {
    const p = pendingCalls();
    const s = await withMic(p.call);
    s.others(0, 'How does the worker back off between retries');
    s.tick(100);
    expect(p.calls).toHaveLength(1);
    s.you(0, 'which retry do you mean?'); // said by you while the call is out
    s.others(1, 'Right, ok'); // too short for a call of its own
    expect(p.calls).toHaveLength(1);
    p.calls[0].settle({
      ok: true,
      result: { kind: 'question', text: 'How does the worker back off between retries?' },
    });
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
    expect(s.svc.takeAutoInput()).toEqual({
      query: 'How does the worker back off between retries?',
      heard: ['Others: How does the worker back off between retries'],
    });
  });

  it('the hotkey Ask hears both speakers, and its query is the others turn, not a later you turn', async () => {
    const s = await withMic();
    s.others(0, 'Why does the cache clear on start');
    s.tick(5000);
    s.you(0, 'Good question, let me think about that for a moment');
    const ask = s.svc.askInput()!;
    expect(ask.heard).toEqual([
      'Others: Why does the cache clear on start',
      'You: Good question, let me think about that for a moment',
    ]);
    expect(ask.query).toBe('Why does the cache clear on start');
  });
});

describe('Answer-key calls in flight', () => {
  it('a second press ends the first call, and stopping ends every call still out', async () => {
    const p = pendingCalls();
    const s = await setup({ autoAnswer: () => false, call: p.call });
    s.say(0, 'How does the worker retry a failed job');
    const first = s.svc.writeOutAsk(5000);
    const second = s.svc.writeOutAsk(5000);
    expect(p.calls).toHaveLength(2);
    expect(p.calls[0].signal.aborted).toBe(true);
    expect(p.calls[1].signal.aborted).toBe(false);
    s.svc.stop();
    expect(p.calls.every((c) => c.signal.aborted)).toBe(true);
    expect(await first).toBeNull();
    expect(await second).toBeNull();
  });

  it('the first press is told it was replaced, never that nothing was written; the second gets its question', async () => {
    const p = pendingCalls();
    const s = await setup({ autoAnswer: () => false, call: p.call });
    s.say(0, 'How does the worker retry a failed job');
    const first = s.svc.writeOutAsk(5000);
    const second = s.svc.writeOutAsk(5000);
    p.calls[1].settle(question('How does the worker retry a failed job?'));
    expect(await first).toBe(ASK_REPLACED);
    expect(await second).toBe('How does the worker retry a failed job?');
  });

  it('a call that runs out of time is still null, not a replaced press', async () => {
    const p = pendingCalls();
    const s = await setup({ autoAnswer: () => false, call: p.call });
    s.say(0, 'How does the worker retry a failed job');
    expect(await s.svc.writeOutAsk(20)).toBeNull();
  });
});
