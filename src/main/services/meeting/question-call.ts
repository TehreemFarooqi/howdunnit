import type { AccountRun } from '../account/run-log';
import { questionModelFor } from '../../../shared/models';
import type { LlmRequest, Settings } from '../../../shared/types';
import {
  QUESTION_CALL_MAX_TOKENS,
  buildAnswerKeyCall,
  buildTurnCall,
  parseQuestionCall,
  parseTurnCall,
  type QuestionCallInput,
  type QuestionCallResult,
} from '../../brain/meeting/question-call';
import { classifyError, problemOf, type Problem } from '../ask/answer-runner';
import type { LlmProvider, ProviderContext } from '../llm/provider';
import { getLlmProvider } from '../llm/registry';
import { providerContext } from '../config/provider-context';
import { settings } from '../config/settings';

// The question call, made in main through the same provider layer and key handling an answer uses. One attempt, to the answers provider:
// no retry. What it is given (turns of speech, earlier questions) and what it returns are held in memory by the
// caller and are never stored or logged here, errors included: a failure is a reason code and nothing else.

/** The reply was never read: `no-model` (nothing to call), `aborted` (a newer turn, a time limit or the end of the meeting) or `failed` (the provider or its key). */
export type QuestionCallFailure = 'no-model' | 'aborted' | 'failed';
export type QuestionCallOutcome =
  | { ok: true; result: QuestionCallResult }
  /** `problem` only for a failure the person has to act on. */
  | { ok: false; reason: QuestionCallFailure; problem?: Problem };

export interface QuestionCallDeps {
  /** The provider and model the call goes to, or null when there is none. */
  target(): { providerId: string; model: string } | null;
  getProvider(id: string): LlmProvider;
  contextFor(id: string): Omit<ProviderContext, 'signal'>;
  /** The account refused the call: its category, for the report of the meeting. */
  onRefused?(category: string): void;
}

/** The answers provider, on its fast model (fixed per provider in the code, else its answer model). */
export function questionCallTarget(s: {
  llm: Pick<Settings['llm'], 'provider' | 'model'>;
}): { providerId: string; model: string } | null {
  const model = questionModelFor(s.llm.provider, s.llm.model);
  return model === null ? null : { providerId: s.llm.provider, model };
}

export function defaultQuestionCallDeps(account?: AccountRun | null): QuestionCallDeps {
  return {
    target: () => questionCallTarget(settings().get()),
    getProvider: getLlmProvider,
    contextFor: (id) => ({ ...providerContext(id, settings().get()), ...(account ? { run: account.tag } : {}) }),
    onRefused: (category) => account?.refused(category),
  };
}

/** A reply is one line; this is far more than any reply that can count, so a model that runs on cannot grow a string without bound. */
const MAX_REPLY_READ = 2_000;

export async function askQuestionCall(
  deps: QuestionCallDeps,
  input: QuestionCallInput,
  signal: AbortSignal,
): Promise<QuestionCallOutcome> {
  if (signal.aborted) return { ok: false, reason: 'aborted' };
  let providerId = '';
  try {
    const target = deps.target();
    if (!target) return { ok: false, reason: 'no-model' };
    providerId = target.providerId;
    const provider = deps.getProvider(providerId);
    const { system, user } = input.kind === 'turn' ? buildTurnCall(input) : buildAnswerKeyCall(input);
    const req: LlmRequest = {
      system: [{ text: system }],
      messages: [{ role: 'user', content: user }],
      model: target.model,
      maxTokens: QUESTION_CALL_MAX_TOKENS,
      purpose: 'question-call',
    };
    // maxRetries 0: the SDK would otherwise try again on its own, and this call is one attempt.
    const ctx: ProviderContext = { ...deps.contextFor(target.providerId), maxRetries: 0, signal };
    let reply = '';
    for await (const event of provider.stream(req, ctx)) {
      if (signal.aborted) return { ok: false, reason: 'aborted' };
      if (event.type === 'delta' && reply.length < MAX_REPLY_READ) reply += event.text;
    }
    if (signal.aborted) return { ok: false, reason: 'aborted' };
    return { ok: true, result: input.kind === 'turn' ? parseTurnCall(reply) : parseQuestionCall(reply) };
  } catch (err) {
    // Nothing of the error is kept: its text can hold the request. An abort is told apart from a failure by the signal alone.
    if (signal.aborted) return { ok: false, reason: 'aborted' };
    const classified = classifyError(err, providerId);
    if (classified.category === 'account') deps.onRefused?.(`account:${classified.reason}`);
    const problem = problemOf(classified, providerId, true);
    return { ok: false, reason: 'failed', ...(problem ? { problem } : {}) };
  }
}
