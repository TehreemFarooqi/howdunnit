import { describe, expect, it, vi } from 'vitest';
import type { AnswerDone } from '../../../../src/shared/types';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, safeStorage: {} }));

import { streamAsk } from '../../../../src/main/services/ask/ask-stream';
import { AskTracker } from '../../../../src/main/services/ask/ask-tracker';

const doneVal: AnswerDone = { usage: null, text: 'The answer.', notFound: null, references: [], cutShort: false };
const target = () => {
  const sent: [string, any][] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  return { sent, isDestroyed: () => false, send: (c: string, p?: unknown) => void sent.push([c, p]) };
};

describe('streamAsk and the feedback id', () => {
  it('adds the id the log gave to the done event and to the reply, and records the question as asked', async () => {
    const w = target();
    const feedback = vi.fn(() => '0b6f8a7e-3c1d-4f5a-9e2b-7d4c1a2b3c4d');
    const out = await streamAsk(
      w,
      { projectId: 'p1', question: 'Where is it?', requestId: 3 },
      { tracker: new AskTracker(), ask: async (o) => o.sink.done(doneVal), feedback },
    );
    const withId = { ...doneVal, feedbackId: '0b6f8a7e-3c1d-4f5a-9e2b-7d4c1a2b3c4d' };
    expect(feedback).toHaveBeenCalledWith('Where is it?', doneVal);
    expect(w.sent.find(([c]) => c === 'answer:done')![1]).toEqual({ requestId: 3, done: withId });
    expect(out).toEqual({ kind: 'done', done: withId });
  });

  it('leaves the payload as it was when nothing was recorded', async () => {
    const w = target();
    const out = await streamAsk(
      w,
      { projectId: 'p1', question: 'q', requestId: 3 },
      { tracker: new AskTracker(), ask: async (o) => o.sink.done(doneVal), feedback: () => null },
    );
    expect(w.sent.find(([c]) => c === 'answer:done')![1]).toEqual({ requestId: 3, done: doneVal });
    expect(out).toEqual({ kind: 'done', done: doneVal });
  });

  it('records nothing for an answer that failed', async () => {
    const feedback = vi.fn(() => 'x');
    await streamAsk(
      target(),
      { projectId: 'p1', question: 'q', requestId: 3 },
      { tracker: new AskTracker(), ask: async (o) => o.sink.error('failed'), feedback },
    );
    expect(feedback).not.toHaveBeenCalled();
  });

  it('adds no id in the GitHub build, where the default is used', async () => {
    const w = target();
    await streamAsk(
      w,
      { projectId: 'p1', question: 'q', requestId: 3 },
      { tracker: new AskTracker(), ask: async (o) => o.sink.done(doneVal) },
    );
    expect(w.sent.find(([c]) => c === 'answer:done')![1].done).not.toHaveProperty('feedbackId');
  });
});
