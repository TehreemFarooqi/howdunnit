import { describe, expect, it } from 'vitest';
import { TranscriptTail } from '../../../../src/main/brain/meeting/transcript';
import { QuestionDetector } from '../../../../src/main/services/meeting/meeting-questions';
import type { QuestionCallRequest } from '../../../../src/main/services/meeting/meeting';
import type { QuestionCallOutcome } from '../../../../src/main/services/meeting/question-call';

const TURNS: Array<[string, 'others' | 'you', number]> = [
  ['we talked about the queue', 'others', 0],
  ['I think it retries', 'you', 0],
  ['How does the worker retry a failed job', 'others', 1],
];

function detector(kindOfLast: 'eager' | 'end') {
  const tail = new TranscriptTail();
  for (const [text, speaker, index] of TURNS)
    tail.apply({ kind: index === 1 ? kindOfLast : 'end', turnIndex: index, text }, speaker, 0);
  const requests: QuestionCallRequest[] = [];
  const det = new QuestionDetector(
    { project: 'p1', tail, listening: () => true, autoHolds: () => true },
    {
      questionCall: async (r) => (requests.push(r), { ok: true, result: { kind: 'skip' } }),
      autoAnswer: () => true,
      now: () => 0,
      windowChars: () => 4000,
    },
  );
  return { det, requests };
}

describe('the question call of automatic answers', () => {
  it('the early signal and the end of a turn send the same request for the same turns', () => {
    const early = detector('eager');
    early.det.eager(1);
    const final = detector('end');
    final.det.finalTurn(1);
    expect(early.requests).toHaveLength(1);
    expect(early.requests).toEqual(final.requests);
    expect(final.requests[0]).toEqual({
      kind: 'turn',
      projectId: 'p1',
      before: [
        { speaker: 'others', text: 'we talked about the queue', answered: false },
        { speaker: 'you', text: 'I think it retries', answered: false },
      ],
      turn: 'How does the worker retry a failed job',
    });
  });

  it('shows no card for a turn the rules call an ask when the call skips it, at the end of the turn or before', async () => {
    for (const kind of ['end', 'eager'] as const) {
      const tail = new TranscriptTail();
      tail.apply({ kind, turnIndex: 0, text: 'What did you cook for dinner last night' }, 'others', 0);
      const requests: QuestionCallRequest[] = [];
      let cards = 0;
      let answers = 0;
      const det = new QuestionDetector(
        { project: 'p1', tail, listening: () => true, autoHolds: () => true },
        {
          questionCall: async (r) => (requests.push(r), { ok: true, result: { kind: 'skip' } }),
          autoAnswer: () => true,
          now: () => 0,
          windowChars: () => 4000,
          onAutoQuestion: () => void cards++,
          startEarlyAnswer: () => (answers++, null),
        },
      );
      if (kind === 'eager') det.eager(0);
      else det.finalTurn(0);
      await new Promise((r) => setTimeout(r, 0));
      expect(requests[0]).toMatchObject({ kind: 'turn', turn: 'What did you cook for dinner last night' });
      expect([cards, answers]).toEqual([0, 0]);
    }
  });

  it('silently skips an exact or semantically duplicate auto-question within the dedup window, and answers again after it', async () => {
    const vecA = new Float32Array(384);
    vecA[0] = 1;
    const vecNear = new Float32Array(384);
    vecNear[0] = 0.96;
    vecNear[1] = Math.sqrt(1 - 0.96 * 0.96);
    const vecOther = new Float32Array(384);
    vecOther[2] = 1;

    let clock = 1_000;
    let cards = 0;
    const vectors: Record<string, Float32Array> = {
      'How does the worker retry a failed job?': vecA,
      'How does a worker retry failed jobs?': vecNear,
      'Where is the cache timeout configured?': vecOther,
    };
    const tail = new TranscriptTail();
    let reply = 'How does the worker retry a failed job?';
    const det = new QuestionDetector(
      { project: 'p1', tail, listening: () => true, autoHolds: () => true },
      {
        questionCall: async () => ({ ok: true, result: { kind: 'question', text: reply } }),
        questionVector: async (q) => vectors[q] ?? null,
        autoAnswer: () => true,
        now: () => clock,
        windowChars: () => 4000,
        onAutoQuestion: () => void cards++,
      },
    );
    const askTurn = async (index: number, text: string, q: string) => {
      reply = q;
      tail.apply({ kind: 'end', turnIndex: index, text }, 'others', clock);
      det.finalTurn(index);
      await new Promise((r) => setTimeout(r, 0));
      const h = det.takeHeld();
      if (h) det.noteAsked(h.query);
      return h;
    };

    // First ask: fires.
    expect(
      await askTurn(0, 'How does the worker retry a failed job?', 'How does the worker retry a failed job?'),
    ).not.toBeNull();
    // Near-duplicate 10 seconds later: skipped silently.
    clock += 10_000;
    expect(await askTurn(1, 'How does a worker retry failed jobs?', 'How does a worker retry failed jobs?')).toBeNull();
    // Distinct question 10 seconds later: fires.
    clock += 10_000;
    expect(
      await askTurn(2, 'Where is the cache timeout configured?', 'Where is the cache timeout configured?'),
    ).not.toBeNull();
    // Same first question after the 120s window has elapsed: fires again.
    clock += 130_000;
    expect(
      await askTurn(3, 'How does the worker retry a failed job?', 'How does the worker retry a failed job?'),
    ).not.toBeNull();
    expect(cards).toBe(3);
  });

  it('answers a question again when its first answer never came, and still tells the call only of the answered ones', async () => {
    const QUESTION = 'How does the worker retry a failed job?';
    const tail = new TranscriptTail();
    const requests: QuestionCallRequest[] = [];
    const det = new QuestionDetector(
      { project: 'p1', tail, listening: () => true, autoHolds: () => true },
      {
        questionCall: async (r) => (requests.push(r), { ok: true, result: { kind: 'question', text: QUESTION } }),
        questionVector: async () => new Float32Array(384).fill(0.05),
        autoAnswer: () => true,
        now: () => 0,
        windowChars: () => 4000,
      },
    );
    const asked = async (index: number) => {
      tail.apply({ kind: 'end', turnIndex: index, text: QUESTION }, 'others', 0);
      det.finalTurn(index);
      await new Promise((r) => setTimeout(r, 0));
      return det.takeHeld();
    };
    expect(await asked(0)).not.toBeNull();
    const notAnswered = det.noteAsked(QUESTION);
    expect(await asked(1)).toBeNull(); // its answer is being written: the repeat waits for that one
    notAnswered();
    expect(await asked(2)).not.toBeNull();
    // Each call is told which earlier turns were answered: the first one's, until that is taken back.
    expect(requests.map((r) => r.kind === 'turn' && r.before.map((b) => b.answered))).toEqual([
      [],
      [true],
      [false, false],
    ]);
    // Taking back the first does not touch the same question asked again since.
    det.noteAsked(QUESTION);
    notAnswered();
    expect(await asked(3)).toBeNull();
  });

  it('knows a repeat of the last two minutes however many questions came between', async () => {
    const tail = new TranscriptTail();
    let reply = '';
    const det = new QuestionDetector(
      { project: 'p1', tail, listening: () => true, autoHolds: () => true },
      {
        questionCall: async () => ({ ok: true, result: { kind: 'question', text: reply } }),
        autoAnswer: () => true,
        now: () => 0,
        windowChars: () => 4000,
      },
    );
    const first = 'How does the worker retry a failed job?';
    for (const q of [first, 'a?', 'b?', 'c?', 'd?', 'e?', 'f?']) det.noteAsked(q);
    reply = first;
    tail.apply({ kind: 'end', turnIndex: 0, text: first }, 'others', 0);
    det.finalTurn(0);
    await new Promise((r) => setTimeout(r, 0));
    expect(det.takeHeld()).toBeNull();
  });

  it('drops a question whose vector is still being made when the speaker resumes or the turn moves on, and publishes nothing', async () => {
    const tail = new TranscriptTail();
    tail.apply({ kind: 'eager', turnIndex: 0, text: 'How does the worker retry a failed job?' }, 'others', 0);
    let resolveVector!: (v: Float32Array | null) => void;
    let vectorSignal!: AbortSignal;
    let cards = 0;
    let answers = 0;
    const det = new QuestionDetector(
      { project: 'p1', tail, listening: () => true, autoHolds: () => true },
      {
        questionCall: async () => ({
          ok: true,
          result: { kind: 'question', text: 'How does the worker retry a failed job?' },
        }),
        questionVector: (_q, signal) => {
          vectorSignal = signal;
          return new Promise((r) => (resolveVector = r));
        },
        autoAnswer: () => true,
        now: () => 0,
        windowChars: () => 4000,
        onAutoQuestion: () => void cards++,
        startEarlyAnswer: () => (answers++, null),
      },
    );
    det.eager(0);
    await new Promise((r) => setTimeout(r, 0));
    expect(vectorSignal.aborted).toBe(false);
    // Speaker resumes while the vector is still being made.
    det.resumed(0);
    expect(vectorSignal.aborted).toBe(true);
    resolveVector(null);
    await new Promise((r) => setTimeout(r, 0));
    expect([cards, answers]).toEqual([0, 0]);
    expect(det.takeHeld()).toBeNull();
  });

  it('starts nothing when automatic answers may not run now', () => {
    const tail = new TranscriptTail();
    tail.apply({ kind: 'end', turnIndex: 0, text: 'How does the worker retry a failed job' }, 'others', 0);
    const requests: QuestionCallRequest[] = [];
    const det = new QuestionDetector(
      { project: 'p1', tail, listening: () => true, autoHolds: () => false },
      {
        questionCall: async (r) => (requests.push(r), { ok: true, result: { kind: 'skip' } }),
        autoAnswer: () => true,
        now: () => 0,
        windowChars: () => 4000,
      },
    );
    det.finalTurn(0);
    det.eager(0);
    expect(requests).toEqual([]);
  });
});

describe('the early path of the question call', () => {
  const ASKED = 'How does the worker retry a failed job';

  function early(text = ASKED) {
    const tail = new TranscriptTail();
    tail.apply({ kind: 'eager', turnIndex: 1, text }, 'others', 0);
    const calls: Array<{
      request: QuestionCallRequest;
      signal: AbortSignal;
      settle: (o: QuestionCallOutcome) => void;
    }> = [];
    const state = { holds: true, auto: 0 };
    const det = new QuestionDetector(
      { project: 'p1', tail, listening: () => true, autoHolds: () => state.holds },
      {
        questionCall: (request, signal) => new Promise((settle) => void calls.push({ request, signal, settle })),
        autoAnswer: () => true,
        now: () => 0,
        windowChars: () => 4000,
        onAutoQuestion: () => void state.auto++,
      },
    );
    const ends = (words: string): void => void tail.apply({ kind: 'end', turnIndex: 1, text: words }, 'others', 0);
    return { det, calls, state, ends };
  }
  const question: QuestionCallOutcome = {
    ok: true,
    result: { kind: 'question', text: 'How does a worker retry a failed job?' },
  };
  const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

  it('other words at the end cancel the early call and start a fresh one', async () => {
    const r = early();
    r.det.eager(1);
    r.calls[0].settle(question);
    await flush();
    // Only at the early signal: the question that came back is held, not published, while the turn has not ended.
    expect(r.state.auto).toBe(0);
    expect(r.calls[0].signal.aborted).toBe(false);
    r.ends('How does the worker retry a failed job in production');
    r.det.finalTurn(1);
    expect(r.calls[0].signal.aborted).toBe(true);
    expect(r.calls).toHaveLength(2);
    expect(r.calls[1].signal.aborted).toBe(false);
    expect(r.state.auto).toBe(0); // the early question is never published
    expect(r.det.takeHeld()).toBeNull();
  });

  it('the same signal twice with the same words makes one call', () => {
    const r = early();
    r.det.eager(1);
    r.det.eager(1);
    expect(r.calls).toHaveLength(1);
  });

  it('a reply that comes when automatic answers no longer hold publishes nothing', async () => {
    const r = early();
    r.det.eager(1);
    r.state.holds = false;
    r.calls[0].settle(question);
    await flush();
    expect(r.calls[0].signal.aborted).toBe(true); // the early work is dropped at the reply, not left for the end
    r.ends(ASKED);
    r.det.finalTurn(1);
    expect(r.calls).toHaveLength(1);
    expect(r.state.auto).toBe(0);
    expect(r.det.takeHeld()).toBeNull();
  });

  it('a question held at the early signal is not published when automatic answers stop holding before the turn ends', async () => {
    const r = early();
    r.det.eager(1);
    r.calls[0].settle(question);
    await flush();
    expect(r.state.auto).toBe(0); // held until the turn ends
    r.state.holds = false;
    r.ends(ASKED);
    r.det.finalTurn(1);
    expect(r.state.auto).toBe(0);
    expect(r.det.takeHeld()).toBeNull();
    expect(r.calls).toHaveLength(1);
  });
});
