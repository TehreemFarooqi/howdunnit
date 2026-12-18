import type { FeedbackRating } from '../../../shared/types';
import { accountHost } from '../config/account-host';
import { noRedirectFetch } from '../llm/no-redirect-fetch';
import { readAccountToken } from './account-token';
import type { LoggedAnswer } from '../feedback/answer-log';

// One rating of one answer, sent to the Howdunnit server. Main only. The request goes through noRedirectFetch, so a refusal as signed out,
// stopped or paused has the account state read again, and a redirect never carries the token elsewhere. Nothing here logs, and no error
// carries a reply or any of the text it sent.

export const FEEDBACK_TIMEOUT_MS = 8_000;
/** The server's limits, in the characters JavaScript counts. */
export const QUESTION_MAX = 4_000;
export const ANSWER_MAX = 20_000;

/** The one error a failed rating rejects with. */
export class FeedbackError extends Error {
  constructor() {
    super('Could not send the rating.');
  }
}

export interface FeedbackDeps {
  origin(): string;
  credential(origin: string): string | null;
  fetch: typeof fetch;
  timeoutMs: number;
}

const real = (): FeedbackDeps => ({
  origin: () => accountHost(),
  credential: readAccountToken,
  fetch: noRedirectFetch,
  timeoutMs: FEEDBACK_TIMEOUT_MS,
});

/** The first `max` characters, without half of a surrogate pair at the end. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** Resolves when the server stored the rating (204); rejects with FeedbackError for anything else. */
export async function sendFeedback(
  answer: LoggedAnswer,
  rating: FeedbackRating,
  deps: FeedbackDeps = real(),
): Promise<void> {
  const question = clip(answer.question, QUESTION_MAX);
  if (question.trim() === '') throw new FeedbackError();
  const origin = deps.origin();
  const credential = deps.credential(origin);
  if (!credential) throw new FeedbackError();
  let res: Response;
  try {
    res = await deps.fetch(`${origin}/app/feedback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': credential },
      body: JSON.stringify({
        answerId: answer.id,
        rating,
        question,
        answer: clip(answer.answer, ANSWER_MAX),
        notFound: answer.notFound,
        model: answer.model,
        answeredAt: answer.answeredAt,
      }),
      signal: AbortSignal.timeout(deps.timeoutMs),
    });
  } catch {
    throw new FeedbackError();
  }
  await res.body?.cancel().catch(() => undefined);
  if (res.status !== 204) throw new FeedbackError();
}
