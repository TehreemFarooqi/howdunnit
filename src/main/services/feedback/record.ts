import type { AnswerDone } from '../../../shared/types';
import { accountAvailable } from '../../../shared/flavour';
import { isAccountProviderId } from '../../../shared/providers';
import { settings } from '../config/settings';
import { answerLog } from './answer-log';

/** The model names the server accepts. */
const MODEL_NAME = /^[A-Za-z0-9._:-]{1,100}$/;

/**
 * Keeps a finished answer so the window can rate it, and returns its id; null when it cannot be rated: outside the Store build,
 * with a provider that is not the Howdunnit account, for an empty question, or for a model name the server would refuse.
 */
export function recordAnswer(question: string, done: AnswerDone): string | null {
  if (!accountAvailable() || question.trim() === '') return null;
  const { provider, model } = settings().get().llm;
  if (!isAccountProviderId(provider) || !MODEL_NAME.test(model)) return null;
  return answerLog.record({
    question,
    answer: done.text,
    notFound: done.notFound !== null,
    model,
    answeredAt: Date.now(),
  });
}
