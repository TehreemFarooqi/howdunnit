import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MeetingDeps, QuestionCallRequest } from '../../../../src/main/services/meeting/meeting';
import type { EarlyAnswer } from '../../../../src/main/services/meeting/early-answer';
import type { QuestionCallOutcome } from '../../../../src/main/services/meeting/question-call';
import { OVERLAY, note, setup as buildService } from '../../../helpers/meeting-service';

// The early end-of-turn signal in the meeting service. Synthetic speech only; nothing here is stored or logged.

const destination = { current: 'anthropic' };
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const question = (text: string): QuestionCallOutcome => ({ ok: true, result: { kind: 'question', text } });
const skip: QuestionCallOutcome = { ok: true, result: { kind: 'skip' } };

type Kind = 'start' | 'update' | 'eager' | 'end' | 'resumed';

/** Question calls that stay out until the test settles them, and end at once when aborted. */
function pendingCalls() {
  const calls: Array<{ request: QuestionCallRequest; signal: AbortSignal; settle: (o: QuestionCallOutcome) => void }> =
    [];
  const call = (request: QuestionCallRequest, signal: AbortSignal): Promise<QuestionCallOutcome> =>
    new Promise((resolve) => {
      calls.push({ request, signal, settle: resolve });
      signal.addEventListener('abort', () => resolve({ ok: false, reason: 'aborted' }));
    });
  return { calls, call };
}

async function setup(over: Partial<MeetingDeps> = {}) {
  destination.current = 'anthropic';
  const pending = pendingCalls();
  const answers: Array<EarlyAnswer & { cancel: ReturnType<typeof vi.fn> }> = [];
  const startEarlyAnswer = vi.fn((_input: { projectId: string; query: string; heard: string[] }) => {
    const a = { attach: vi.fn(async () => true), cancel: vi.fn() };
    answers.push(a);
    return a as EarlyAnswer & { cancel: ReturnType<typeof vi.fn> };
  });
  const onAuto = vi.fn();
  const { svc, handlers } = buildService({
    takeAgreement: () => note({ autoAnswer: true, destination: 'anthropic' }),
    answerDestination: () => destination.current,
    now: () => 0,
    autoAnswer: () => true,
    questionCall: pending.call,
    startEarlyAnswer,
    onAutoQuestion: onAuto,
    ...over,
  });
  await svc.start(OVERLAY);
  const say = (turnIndex: number, text: string, kind: Kind): void => handlers().onTurn({ kind, turnIndex, text });
  return { svc, say, onAuto, startEarlyAnswer, answers, ...pending };
}

afterEach(() => vi.restoreAllMocks());

describe('the early end of turn', () => {
  it('starts the question call with the turns as they stand, and nothing is shown to the bar', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry', 'update');
    s.say(0, 'How does the worker retry a failed job', 'eager');
    await flush();
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0].request).toEqual({
      projectId: 'p1',
      turns: [{ speaker: 'others', text: 'How does the worker retry a failed job' }],
      answered: [],
      mode: 'ask',
      mustAnswer: false,
    });
    expect(s.onAuto).not.toHaveBeenCalled();
    expect(s.svc.takeAutoInput()).toBeNull();
  });

  it('small talk, a turn of fewer than three words the rules are unsure of, or automatic answers off, starts nothing', async () => {
    const s = await setup();
    s.say(0, 'Thanks a lot', 'eager');
    s.say(1, 'Yes', 'eager');
    s.say(2, 'Hey, how are you?', 'eager');
    s.say(3, 'Okay then', 'eager');
    expect(s.calls).toHaveLength(0);
    const off = await setup({ autoAnswer: () => false });
    off.say(0, 'How does the worker retry a failed job', 'eager');
    expect(off.calls).toHaveLength(0);
  });

  it('a turn the rules are unsure of is judged by the call (mode unsure); a plain ask is written out (mode ask)', async () => {
    const s = await setup();
    s.say(0, 'I think the retry limit is missing from the docs.', 'eager');
    s.say(1, 'Can you walk me through the retry limit?', 'eager');
    expect(s.calls.map((c) => c.request.mode)).toEqual(['unsure', 'ask']);
  });

  it('when the call returns a question the answer is started at once, with the question and the tail, and still not shown', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry a failed job', 'eager');
    s.calls[0].settle(question('How does the worker retry a failed job?'));
    await flush();
    expect(s.startEarlyAnswer).toHaveBeenCalledOnce();
    expect(s.startEarlyAnswer).toHaveBeenCalledWith({
      projectId: 'p1',
      query: 'How does the worker retry a failed job?',
      heard: ['Others: How does the worker retry a failed job'],
    });
    expect(s.onAuto).not.toHaveBeenCalled();
  });

  it('a repeat in other words starts no early answer and is not shown', async () => {
    const s = await setup({ questionVector: async () => new Float32Array(384).fill(Math.sqrt(1 / 384)) });
    s.svc.noteAsked('nothing heard yet'); // asked with the key: known by its words only
    const asks = async (turnIndex: number, text: string): Promise<void> => {
      s.say(turnIndex, text, 'eager');
      s.calls.at(-1)!.settle(question(`${text}?`));
      await flush();
      s.say(turnIndex, text, 'end');
      await flush();
    };
    await asks(0, 'How does the worker retry a failed job');
    expect(s.startEarlyAnswer).toHaveBeenCalledOnce();
    s.svc.noteAsked(s.svc.takeAutoInput()!.query);
    await asks(1, 'How does a worker retry failed jobs');
    expect(s.calls).toHaveLength(2);
    expect(s.startEarlyAnswer).toHaveBeenCalledOnce();
    expect(s.onAuto).toHaveBeenCalledOnce();
  });

  it('a final turn with the same words (case and punctuation aside) becomes the answer, shown once', async () => {
    const s = await setup();
    s.say(0, 'how does the worker retry a failed job', 'eager');
    s.calls[0].settle(question('How does the worker retry a failed job?'));
    await flush();
    s.say(0, 'How does the worker retry a failed job?', 'end');
    await flush();
    expect(s.calls).toHaveLength(1);
    expect(s.startEarlyAnswer).toHaveBeenCalledOnce();
    expect(s.onAuto).toHaveBeenCalledOnce();
    const taken = s.svc.takeAutoInput();
    expect(taken?.query).toBe('How does the worker retry a failed job?');
    expect(taken?.early).toBe(s.answers[0]);
    expect(s.answers[0].cancel).not.toHaveBeenCalled();
    expect(s.svc.takeAutoInput()).toBeNull();
  });

  it('a final turn that arrives while the call is still out is shown when the call returns', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry a failed job', 'eager');
    s.say(0, 'How does the worker retry a failed job.', 'end');
    await flush();
    expect(s.onAuto).not.toHaveBeenCalled();
    s.calls[0].settle(question('How does the worker retry a failed job?'));
    await flush();
    expect(s.calls).toHaveLength(1);
    expect(s.onAuto).toHaveBeenCalledOnce();
    expect(s.svc.takeAutoInput()?.early).toBe(s.answers[0]);
  });

  it('a final turn with other words cancels the early work and starts from the final turn as before', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry', 'eager');
    s.calls[0].settle(question('How does the worker retry?'));
    await flush();
    s.say(0, 'How does the worker retry a failed job after a crash', 'end');
    await flush();
    expect(s.answers[0].cancel).toHaveBeenCalledOnce();
    expect(s.onAuto).not.toHaveBeenCalled();
    expect(s.calls).toHaveLength(2);
    expect(s.calls[1].request.turns.at(-1)!.text).toBe('How does the worker retry a failed job after a crash');
    s.calls[1].settle(question('How does the worker retry after a crash?'));
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
    const taken = s.svc.takeAutoInput();
    expect(taken?.query).toBe('How does the worker retry after a crash?');
    expect(taken?.early).toBeUndefined();
  });

  it('a resumed turn cancels the call and the answer and shows nothing; the final turn is then judged as any turn', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry', 'eager');
    s.calls[0].settle(question('How does the worker retry?'));
    await flush();
    s.say(0, 'How does the worker retry a failed job', 'resumed');
    expect(s.answers[0].cancel).toHaveBeenCalledOnce();
    expect(s.onAuto).not.toHaveBeenCalled();
    expect(s.svc.takeAutoInput()).toBeNull();
    s.say(0, 'How does the worker retry a failed job', 'end');
    await flush();
    expect(s.calls).toHaveLength(2);
  });

  it('a resumed turn aborts a call that is still out', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry', 'eager');
    s.say(0, 'How does the worker retry a failed job', 'resumed');
    expect(s.calls[0].signal.aborted).toBe(true);
    await flush();
    expect(s.startEarlyAnswer).not.toHaveBeenCalled();
    expect(s.onAuto).not.toHaveBeenCalled();
  });

  it('a skip at the early signal is not asked again when the turn ends with the same words', async () => {
    const s = await setup();
    s.say(0, 'Thanks all for joining today', 'eager');
    s.calls[0].settle(skip);
    await flush();
    s.say(0, 'Thanks all for joining today.', 'end');
    await flush();
    expect(s.calls).toHaveLength(1);
    expect(s.startEarlyAnswer).not.toHaveBeenCalled();
    expect(s.onAuto).not.toHaveBeenCalled();
  });

  it('with no early answer available the question is still shown when the turn ends, and the answer starts then', async () => {
    const s = await setup({ startEarlyAnswer: () => null });
    s.say(0, 'How does the worker retry a failed job', 'eager');
    s.calls[0].settle(question('How does the worker retry a failed job?'));
    await flush();
    s.say(0, 'How does the worker retry a failed job', 'end');
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
    expect(s.svc.takeAutoInput()?.early).toBeUndefined();
  });

  it('a later turn of the other side replaces the early work of the earlier one', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry', 'eager');
    s.calls[0].settle(question('How does the worker retry?'));
    await flush();
    s.say(1, 'And what about the lease timeout', 'eager');
    expect(s.answers[0].cancel).toHaveBeenCalledOnce();
    expect(s.calls).toHaveLength(2);
  });

  it('Stop aborts the call and cancels the answer started from the early signal', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry', 'eager');
    s.calls[0].settle(question('How does the worker retry?'));
    await flush();
    s.say(1, 'And what about the lease timeout', 'eager');
    s.svc.stop();
    expect(s.calls[1].signal.aborted).toBe(true);
    await flush();
    expect(s.onAuto).not.toHaveBeenCalled();
    const held = await setup();
    held.say(0, 'How does the worker retry', 'eager');
    held.calls[0].settle(question('How does the worker retry?'));
    await flush();
    held.svc.stop();
    expect(held.answers[0].cancel).toHaveBeenCalledOnce();
  });

  it('a change of the answer destination cancels the early work and pauses automatic answers', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry', 'eager');
    s.calls[0].settle(question('How does the worker retry?'));
    await flush();
    destination.current = 'openai';
    s.say(0, 'How does the worker retry', 'end');
    await flush();
    expect(s.answers[0].cancel).toHaveBeenCalledOnce();
    expect(s.onAuto).not.toHaveBeenCalled();
    expect(s.svc.takeAutoInput()).toBeNull();
  });

  it('the Answer key takes over: the early answer is cancelled and nothing is left held', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry', 'eager');
    s.calls[0].settle(question('How does the worker retry?'));
    await flush();
    s.say(0, 'How does the worker retry', 'end');
    await flush();
    s.svc.askInput();
    expect(s.answers[0].cancel).toHaveBeenCalledOnce();
    expect(s.svc.takeAutoInput()).toBeNull();
  });

  it('an answer held and never taken is cancelled when its slot runs out', async () => {
    let t = 0;
    const s = await setup({ now: () => t });
    s.say(0, 'How does the worker retry', 'eager');
    s.calls[0].settle(question('How does the worker retry?'));
    await flush();
    s.say(0, 'How does the worker retry', 'end');
    await flush();
    t = 31_000;
    expect(s.svc.takeAutoInput()).toBeNull();
    expect(s.answers[0].cancel).toHaveBeenCalledOnce();
  });

  it('the Answer key reuses a question already written for the same turn instead of asking again', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry a failed job', 'eager');
    s.calls[0].settle(question('How does the worker retry a failed job?'));
    await flush();
    s.say(0, 'How does the worker retry a failed job', 'end');
    await flush();
    expect(await s.svc.writeOutAsk()).toBe('How does the worker retry a failed job?');
    expect(s.calls).toHaveLength(1);
  });

  it('a mid-turn question mark starts the question call early, holds the early answer until eager arrives, and never starts an answer if the speaker continues', async () => {
    const s = await setup();
    // Mid-turn '?' arrives: Haiku questionCall starts immediately.
    s.say(0, 'How does the worker retry?', 'update');
    await flush();
    expect(s.calls).toHaveLength(1);
    // Question call finishes BEFORE eager: Sonnet early answer must NOT start yet.
    s.calls[0].settle(question('How does the worker retry?'));
    await flush();
    expect(s.startEarlyAnswer).not.toHaveBeenCalled();
    // Speaker continues talking in the same turn without hitting eager: cancelled with zero Sonnet calls!
    s.say(0, 'How does the worker retry? Because we saw timeouts yesterday.', 'update');
    await flush();
    expect(s.startEarlyAnswer).not.toHaveBeenCalled();
    expect(s.onAuto).not.toHaveBeenCalled();
  });

  it('a mid-turn question mark whose question call finishes before eager starts the early answer as soon as eager arrives', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry?', 'update');
    s.calls[0].settle(question('How does the worker retry?'));
    await flush();
    expect(s.startEarlyAnswer).not.toHaveBeenCalled();
    // Eager arrives with the same words: starts early answer immediately without making a second question call.
    s.say(0, 'How does the worker retry?', 'eager');
    await flush();
    expect(s.calls).toHaveLength(1);
    expect(s.startEarlyAnswer).toHaveBeenCalledOnce();
    s.say(0, 'How does the worker retry?', 'end');
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
    expect(s.svc.takeAutoInput()?.early).toBe(s.answers[0]);
  });

  it('when eager arrives while the question-mark call is still in flight, the early answer starts as soon as the call returns', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry?', 'update');
    // Normal real-question timeline: eager arrives while Haiku is still running.
    s.say(0, 'How does the worker retry?', 'eager');
    expect(s.calls).toHaveLength(1);
    s.calls[0].settle(question('How does the worker retry?'));
    await flush();
    expect(s.startEarlyAnswer).toHaveBeenCalledOnce();
    s.say(0, 'How does the worker retry?', 'end');
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
    expect(s.svc.takeAutoInput()?.early).toBe(s.answers[0]);
  });

  it('the Answer key asks afresh when the conversation has moved on', async () => {
    const s = await setup();
    s.say(0, 'How does the worker retry a failed job', 'end');
    s.calls[0].settle(question('How does the worker retry a failed job?'));
    await flush();
    s.say(1, 'Something else entirely now', 'update');
    const written = s.svc.writeOutAsk(1_000);
    await flush();
    expect(s.calls).toHaveLength(2);
    s.calls[1].settle(question('Something else?'));
    expect(await written).toBe('Something else?');
  });
});

describe('an early question check that fails', () => {
  const asked = 'How does the worker retry a failed job';
  const failed: QuestionCallOutcome = { ok: false, reason: 'failed' };

  it('is not the verdict on the turn: its end is judged as usual', async () => {
    const s = await setup();
    s.say(0, asked, 'eager');
    s.calls[0].settle(failed);
    await flush();
    s.say(0, asked, 'eager'); // the same signal again is not tried again
    expect(s.calls).toHaveLength(1);
    s.say(0, asked, 'end');
    expect(s.calls).toHaveLength(2);
    s.calls[1].settle(question('How does the worker retry a failed job?'));
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
  });

  it('is judged again also when the turn ended while the check was still out', async () => {
    const s = await setup();
    s.say(0, asked, 'eager');
    s.say(0, asked, 'end');
    s.calls[0].settle(failed);
    await flush();
    expect(s.calls).toHaveLength(2);
    s.calls[1].settle(question('How does the worker retry a failed job?'));
    await flush();
    expect(s.onAuto).toHaveBeenCalledOnce();
  });
});
