import { describe, expect, it, vi } from 'vitest';
import {
  ANSWER_MAX,
  FeedbackError,
  QUESTION_MAX,
  sendFeedback,
  type FeedbackDeps,
} from '../../../../src/main/services/account/feedback-client';
import type { LoggedAnswer } from '../../../../src/main/services/feedback/answer-log';

const ORIGIN = 'https://api.example.test';
const logged = (over: Partial<LoggedAnswer> = {}): LoggedAnswer => ({
  id: '0b6f8a7e-3c1d-4f5a-9e2b-7d4c1a2b3c4d',
  question: 'Where is the queue drained?',
  answer: 'In the worker loop.',
  notFound: false,
  model: 'claude-sonnet-5-5',
  answeredAt: 1_700_000_000_000,
  ...over,
});

function deps(status = 204, token: string | null = 'tok-1') {
  const fetch = vi.fn(async () => new Response(null, { status }));
  const d: FeedbackDeps = { origin: () => ORIGIN, credential: () => token, fetch: fetch as never, timeoutMs: 1000 };
  return { d, fetch };
}
const sent = (fetch: ReturnType<typeof deps>['fetch']) => {
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  return { url, init, body: JSON.parse(init.body as string) as Record<string, unknown> };
};

describe('sending a rating', () => {
  it('posts exactly the seven fields of the recorded answer, with the account token', async () => {
    const { d, fetch } = deps();
    await sendFeedback(logged(), 'up', d);
    const { url, init, body } = sent(fetch);
    expect(url).toBe(`${ORIGIN}/app/feedback`);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'content-type': 'application/json', 'x-api-key': 'tok-1' });
    expect(body).toEqual({
      answerId: '0b6f8a7e-3c1d-4f5a-9e2b-7d4c1a2b3c4d',
      rating: 'up',
      question: 'Where is the queue drained?',
      answer: 'In the worker loop.',
      notFound: false,
      model: 'claude-sonnet-5-5',
      answeredAt: 1_700_000_000_000,
    });
  });

  it('clips the question to 4000 and the answer to 20000 characters', async () => {
    const { d, fetch } = deps();
    await sendFeedback(logged({ question: 'q'.repeat(5000), answer: 'a'.repeat(30000) }), 'down', d);
    const { body } = sent(fetch);
    expect((body.question as string).length).toBe(QUESTION_MAX);
    expect((body.answer as string).length).toBe(ANSWER_MAX);
    expect([QUESTION_MAX, ANSWER_MAX]).toEqual([4000, 20000]);
  });

  it('never cuts a character in half at the clip', async () => {
    const { d, fetch } = deps();
    await sendFeedback(logged({ question: 'q'.repeat(QUESTION_MAX - 1) + '\u{1F600}' }), 'up', d);
    expect(sent(fetch).body.question).toBe('q'.repeat(QUESTION_MAX - 1));
  });

  it('sends an empty answer (a not-found answer has no text)', async () => {
    const { d, fetch } = deps();
    await sendFeedback(logged({ answer: '', notFound: true }), 'down', d);
    expect(sent(fetch).body).toMatchObject({ answer: '', notFound: true });
  });

  it('sends nothing when the question is empty', async () => {
    const { d, fetch } = deps();
    await expect(sendFeedback(logged({ question: '  ' }), 'up', d)).rejects.toBeInstanceOf(FeedbackError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends nothing without an account token for this server', async () => {
    const { d, fetch } = deps(204, null);
    await expect(sendFeedback(logged(), 'up', d)).rejects.toBeInstanceOf(FeedbackError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([400, 401, 402, 403, 429, 500])('rejects with a fixed error on %i, never the reply', async (status) => {
    const { d } = deps(status);
    await expect(sendFeedback(logged(), 'up', d)).rejects.toThrow(/^Could not send the rating\.$/);
  });

  it('rejects with the same fixed error when the server cannot be reached', async () => {
    const d: FeedbackDeps = {
      origin: () => ORIGIN,
      credential: () => 'tok-1',
      fetch: (async () => {
        throw new Error('ECONNREFUSED secret detail');
      }) as never,
      timeoutMs: 1000,
    };
    await expect(sendFeedback(logged(), 'up', d)).rejects.toThrow(/^Could not send the rating\.$/);
  });
});
