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
    expect(final.requests[0]).toMatchObject({ projectId: 'p1', mode: 'ask', mustAnswer: false, answered: [] });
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
      expect(requests[0]).toMatchObject({ mode: 'ask' });
      expect([cards, answers]).toEqual([0, 0]);
    }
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
