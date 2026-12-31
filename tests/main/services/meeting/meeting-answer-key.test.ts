import { describe, expect, it } from 'vitest';
import { TranscriptTail } from '../../../../src/main/brain/meeting/transcript';
import { AnswerKey } from '../../../../src/main/services/meeting/meeting-answer-key';
import { ASK_REPLACED, type QuestionCallRequest } from '../../../../src/main/services/meeting/meeting';
import type { QuestionCallOutcome } from '../../../../src/main/services/meeting/question-call';

function rig() {
  const tail = new TranscriptTail();
  tail.apply({ kind: 'end', turnIndex: 0, text: 'For which one?' }, 'others', 0);
  const calls: Array<{ request: QuestionCallRequest; settle: (o: QuestionCallOutcome) => void }> = [];
  const state = { listening: true };
  const key = new AnswerKey(
    {
      project: 'p1',
      tail,
      questions: { writtenFor: () => null, answered: () => ['Earlier?'], pressed: () => undefined },
      listening: () => state.listening,
    },
    (request) => new Promise((settle) => void calls.push({ request, settle })),
  );
  return { key, calls, state };
}

describe('the Answer key', () => {
  it('a second press replaces the first: the first is told so, the second gets its question', async () => {
    const r = rig();
    const first = r.key.writeOut(1_500);
    const second = r.key.writeOut(1_500);
    r.calls[1].settle({ ok: true, result: { kind: 'question', text: 'Which retry limit?' } });
    expect(await first).toBe(ASK_REPLACED);
    expect(await second).toBe('Which retry limit?');
    expect(r.calls[0].request).toMatchObject({
      kind: 'answer-key',
      projectId: 'p1',
      answered: ['Earlier?'],
    });
  });
});
