import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MeetingDeps, QuestionCallRequest } from '../../../../src/main/services/meeting/meeting';
import { buildTurnCall } from '../../../../src/main/brain/meeting/question-call';
import { askQuestionCall } from '../../../../src/main/services/meeting/question-call';
import type { LlmProvider } from '../../../../src/main/services/llm/provider';
import type { SttHandlers, SttSession } from '../../../../src/main/services/stt/provider';
import { OVERLAY, note, setup as buildService } from '../../../helpers/meeting-service';

// Turns that break off, and what the call is told was answered. The model's reply goes through the real parser. Synthetic speech only.

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
type Kind = 'update' | 'eager' | 'end' | 'resumed';
type TurnRequest = Extract<QuestionCallRequest, { kind: 'turn' }>;

/** What the model says: OPEN to words that stop in the middle, NEW to words with a question mark, else NONE. */
const judge = (turn: string): string =>
  turn.endsWith('?') ? `NEW Written: ${turn}` : /\b(if|they|and)$/.test(turn) ? 'OPEN' : 'NONE';

afterEach(() => vi.restoreAllMocks());

async function setup(over: Partial<MeetingDeps> & { reply?: (turn: string) => string } = {}) {
  const { reply = judge, ...rest } = over;
  const requests: TurnRequest[] = [];
  /** Replies held back until the test lets them go. */
  const gate = { hold: false, waiting: [] as Array<() => void> };
  const model = (text: string): LlmProvider =>
    ({
      stream: async function* () {
        if (gate.hold) await new Promise<void>((resolve) => gate.waiting.push(resolve));
        yield { type: 'delta', text };
        yield { type: 'done', end: 'complete' };
      },
    }) as unknown as LlmProvider;
  const onAuto = vi.fn();
  const startEarlyAnswer = vi.fn(() => null);
  const handlers: SttHandlers[] = [];
  const session = { sendAudio: vi.fn(() => true), close: vi.fn() } satisfies SttSession;
  const { svc, tick } = buildService(
    {
      takeAgreement: () => note({ microphone: true, autoAnswer: true, destination: 'anthropic' }),
      answerDestination: () => 'anthropic',
      autoAnswer: () => true,
      onAutoQuestion: onAuto,
      startEarlyAnswer,
      questionCall: (call, signal) => {
        if (call.kind === 'turn') requests.push(call);
        const text = call.kind === 'turn' ? reply(call.turn) : 'Which one?';
        return askQuestionCall(
          {
            target: () => ({ providerId: 'p', model: 'm' }),
            getProvider: () => model(text),
            contextFor: () => ({ apiKey: 'k' }),
          },
          { projectName: 'Orders', ...call },
          signal,
        );
      },
      ...rest,
    },
    async (h) => (handlers.push(h), session),
  );
  await svc.start(OVERLAY);
  const others = async (turnIndex: number, text: string, kind: Kind = 'end'): Promise<void> => {
    handlers[0].onTurn({ kind, turnIndex, text });
    await flush();
  };
  const you = async (turnIndex: number, text: string): Promise<void> => {
    handlers[1].onTurn({ kind: 'end', turnIndex, text });
    await flush();
  };
  const release = async (): Promise<void> => {
    gate.hold = false;
    for (const go of gate.waiting.splice(0)) go();
    await flush();
  };
  /** The written question waiting for the bar, taken. */
  const answer = (): string | null => svc.takeAutoInput()?.query ?? null;
  return { svc, tick, others, you, requests, onAuto, startEarlyAnswer, gate, release, answer };
}

const JOINED = 'And what if they cancel on the 20th?';

describe('a turn that breaks off', () => {
  it('is joined to the next one said within ten seconds, and answered once', async () => {
    const s = await setup();
    await s.others(0, 'We bill on the first');
    await s.others(1, 'And what if');
    s.tick(9_000);
    await s.others(2, 'they cancel on the 20th?');
    expect(s.requests.at(-1)).toMatchObject({
      turn: JOINED,
      before: [{ speaker: 'others', text: 'We bill on the first', answered: false }],
    });
    expect(s.onAuto).toHaveBeenCalledOnce();
    expect(s.svc.takeAutoInput()).toEqual({
      query: `Written: ${JOINED}`,
      heard: ['Others: We bill on the first', 'Others: And what if', 'Others: they cancel on the 20th?'],
    });
  });

  it('is not joined to one first heard later than that', async () => {
    const s = await setup();
    await s.others(0, 'And what if');
    s.tick(10_001);
    await s.others(1, 'they cancel on the 20th?');
    expect(s.requests.at(-1)).toMatchObject({
      turn: 'they cancel on the 20th?',
      before: [{ text: 'And what if' }],
    });
  });

  it('does not count the empty updates the speech service sends in silence as the next turn being heard', async () => {
    const s = await setup();
    await s.others(0, 'And what if');
    s.tick(250);
    await s.others(1, '', 'update');
    s.tick(600_000);
    await s.others(1, 'Does the worker retry a job?');
    expect(s.requests.at(-1)!.turn).toBe('Does the worker retry a job?');
  });

  it('is joined to a short next turn that ended while it was checked, also when more turns ended since', async () => {
    const s = await setup();
    s.gate.hold = true;
    await s.others(0, 'And what if');
    await s.others(1, 'twice');
    await s.others(2, 'okay');
    await s.others(3, '');
    await s.release();
    expect(s.requests.map((r) => r.turn)).toEqual(['And what if', 'And what if twice']);
  });

  it('is in the request when the next turn is so long that the joined words are cut', async () => {
    const s = await setup();
    await s.others(0, 'And what if');
    await s.others(1, `${'word '.repeat(150)}does the worker retry a job?`);
    const { user } = buildTurnCall({ projectName: 'Orders', ...s.requests.at(-1)! });
    expect(user).toContain('And what if');
    expect(user).toContain('does the worker retry a job?');
  });

  it('is joined to a short next turn when it was long itself', async () => {
    const s = await setup();
    await s.others(0, `${'word '.repeat(150)}and what if`);
    await s.others(1, 'they cancel on the 20th?');
    const { user } = buildTurnCall({ projectName: 'Orders', ...s.requests.at(-1)! });
    expect(user).toContain('and what if they cancel on the 20th?');
  });

  it('counts the ten seconds from its own end, not from when the check replied', async () => {
    const s = await setup();
    s.gate.hold = true;
    await s.others(0, 'And what if');
    s.tick(11_000);
    await s.others(1, 'twice');
    await s.release();
    expect(s.requests.map((r) => r.turn)).toEqual(['And what if']);
  });

  it('is not joined to a next turn that was cut off when the audio was switched off', async () => {
    const s = await setup();
    s.gate.hold = true;
    await s.others(0, 'And what if');
    await s.others(1, 'twice', 'update');
    s.svc.setSource(OVERLAY, 'pc', false);
    await s.release();
    expect(s.requests.map((r) => r.turn)).toEqual(['And what if']);
    expect(s.answer()).toBeNull();
  });

  it('counts from when the next turn is first heard, not from when it ends', async () => {
    const s = await setup();
    await s.others(0, 'And what if');
    s.tick(9_000);
    await s.others(1, 'they cancel', 'update');
    s.tick(8_000);
    await s.others(1, 'they cancel on the 20th?');
    expect(s.requests.at(-1)!.turn).toBe(JOINED);
  });

  it('starts no answer when nothing follows', async () => {
    const s = await setup();
    await s.others(0, 'And what if');
    expect(s.requests).toHaveLength(1);
    expect(s.onAuto).not.toHaveBeenCalled();
    expect(s.answer()).toBeNull();
  });

  it('takes in three pieces, past a turn of your own', async () => {
    const s = await setup();
    await s.others(0, 'So tell me and');
    await s.you(0, 'Yes go on');
    s.tick(6_000);
    await s.others(1, 'what if');
    s.tick(6_000);
    await s.others(2, 'they');
    s.tick(6_000);
    await s.others(3, 'cancel?');
    expect(s.requests.at(-1)).toMatchObject({
      turn: 'So tell me and what if they cancel?',
      before: [{ speaker: 'you', text: 'Yes go on' }],
    });
    expect(s.requests.at(-1)!.before).toHaveLength(1);
    expect(s.answer()).toBe('Written: So tell me and what if they cancel?');
  });

  it('has the next turn judged even when that is small talk or too short on its own', async () => {
    for (const next of ['okay', 'twice?']) {
      const s = await setup();
      await s.others(0, 'what if it comes');
      expect(s.requests).toHaveLength(1);
      await s.others(1, 'Okay');
      expect(s.requests, 'no piece: small talk makes no call').toHaveLength(1);
      await s.others(2, 'And what if');
      await s.others(3, next);
      expect(s.requests.at(-1)!.turn).toBe(`And what if ${next}`);
    }
  });

  it('judges a short turn that had already ended when the piece was found unfinished', async () => {
    const s = await setup();
    s.gate.hold = true;
    await s.others(0, 'And what if');
    s.gate.hold = false;
    await s.others(1, 'twice?');
    expect(s.requests).toHaveLength(1);
    await s.release();
    expect(s.requests.at(-1)!.turn).toBe('And what if twice?');
    expect(s.answer()).toBe('Written: And what if twice?');
  });

  it('goes to no turn after the next one', async () => {
    const s = await setup();
    await s.others(0, 'And what if');
    await s.others(1, 'We looked at the logs');
    await s.others(2, 'Does it retry?');
    expect(s.requests.at(-1)!.turn).toBe('Does it retry?');
  });

  it('keeps the piece through a press of the Answer key', async () => {
    const s = await setup();
    await s.others(0, 'And what if');
    s.svc.askInput();
    await s.others(1, 'they cancel on the 20th?');
    expect(s.requests.at(-1)!.turn).toBe(JOINED);
  });
});

describe('a turn that breaks off, on the early path', () => {
  it('holds the piece when the turn then ends with the same words, whichever comes first', async () => {
    for (const order of ['verdict first', 'end first'] as const) {
      const s = await setup();
      s.gate.hold = order === 'end first';
      await s.others(0, 'And what if', 'eager');
      await s.others(0, 'And what if', 'end');
      if (order === 'end first') await s.release();
      expect(s.requests, order).toHaveLength(1);
      await s.others(1, 'they cancel on the 20th?');
      expect(s.requests.at(-1)!.turn, order).toBe(JOINED);
      expect(s.answer(), order).toBe(`Written: ${JOINED}`);
    }
  });

  it('holds nothing when the speaker carries on in the same turn', async () => {
    const s = await setup();
    await s.others(0, 'And what if', 'eager');
    await s.others(0, 'And what if they', 'resumed');
    await s.others(0, 'And what if they cancel?', 'end');
    expect(s.requests.at(-1)).toMatchObject({ turn: 'And what if they cancel?', before: [] });
    await s.others(1, 'Does it retry?');
    expect(s.requests.at(-1)!.turn).toBe('Does it retry?');
  });

  it('uses the same piece at the question mark, the early signal and the end of the next turn, one call for the same words', async () => {
    const s = await setup();
    await s.others(0, 'And what if');
    await s.others(1, 'they cancel on the 20th?', 'update');
    await s.others(1, 'they cancel on the 20th?', 'eager');
    expect(s.requests).toHaveLength(2);
    await s.others(1, 'they cancel on the 20th? Or later?', 'end');
    expect(s.requests).toHaveLength(3);
    expect(s.requests[1].turn).toBe(JOINED);
    expect(s.requests[2].turn).toBe(`${JOINED} Or later?`);
    expect(s.answer()).toBe(`Written: ${JOINED} Or later?`);
  });

  it('shows the answer of a joined turn when it ends with the words it had at the early signal', async () => {
    const s = await setup();
    await s.others(0, 'And what if');
    await s.others(1, 'they cancel on the 20th?', 'eager');
    await s.others(1, 'They cancel on the 20th?', 'end');
    expect(s.requests).toHaveLength(2);
    expect(s.onAuto).toHaveBeenCalledOnce();
  });
});

describe('what the next call is told was answered', () => {
  const ASKED = 'Does the worker retry?';
  const marks = (r: TurnRequest): boolean[] => r.before.map((b) => b.answered);
  const vectors = async (): Promise<null> => null;

  it('marks the turn an automatic answer came from, not the pieces or other turns, for two minutes', async () => {
    const s = await setup({ questionVector: vectors });
    await s.others(0, 'And what if');
    await s.others(1, 'they cancel on the 20th?');
    s.svc.noteAsked(s.answer()!);
    await s.others(2, 'Is there a limit?');
    expect(marks(s.requests.at(-1)!)).toEqual([false, true]);
    s.tick(120_001);
    await s.others(3, 'Where is it logged?');
    expect(marks(s.requests.at(-1)!)).toEqual([false, false, false]);
  });

  it('marks nothing when the answer failed or was stopped', async () => {
    const s = await setup();
    await s.others(0, ASKED);
    const notAnswered = s.svc.noteAsked(s.answer()!);
    notAnswered();
    await s.others(1, 'Is there a limit?');
    expect(marks(s.requests.at(-1)!)).toEqual([false]);
  });

  it('marks, for the Answer key, the turn whose question was written already, else the latest turn of the other side at the press', async () => {
    const s = await setup();
    await s.others(0, ASKED);
    const written = s.answer()!;
    await s.others(1, 'Right');
    s.svc.noteAsked(written); // the bar asks again for what was written for turn 0
    await s.others(2, 'Is there a limit?');
    expect(marks(s.requests.at(-1)!)).toEqual([true, false]);

    const t = await setup();
    await t.others(0, 'We merged it yesterday');
    await t.others(1, 'So the retry limit');
    await t.you(0, 'Let me check');
    t.svc.noteAsked((await t.svc.writeOutAsk()) as string);
    await t.others(2, 'Is there a limit?');
    expect(marks(t.requests.at(-1)!)).toEqual([false, true, false]);
  });
});

describe('a reply without its leading word', () => {
  it('starts no automatic answer', async () => {
    for (const reply of ['Does the worker retry a failed job?', 'SKIP', 'The new turn asks about retries.']) {
      const s = await setup({ reply: () => reply });
      await s.others(0, 'Does the worker retry a failed job?', 'eager');
      await s.others(0, 'Does the worker retry a failed job?');
      await s.others(1, 'How long does it wait?');
      expect(s.onAuto, reply).not.toHaveBeenCalled();
      expect(s.startEarlyAnswer, reply).not.toHaveBeenCalled();
    }
  });
});

describe('the turn an Answer key press is for', () => {
  it('is the one last heard at the press, not one said while the question was written out', async () => {
    const s = await setup();
    await s.others(0, 'We merged the retry change yesterday');
    s.gate.hold = true;
    const written = s.svc.writeOutAsk();
    await s.others(1, 'So we wait');
    await s.release();
    s.svc.noteAsked((await written) as string);
    await s.others(2, 'Is there a limit on it?');
    expect(s.requests.at(-1)!.before.map((b) => [b.text, b.answered])).toEqual([
      ['We merged the retry change yesterday', true],
      ['So we wait', false],
    ]);
  });
});
