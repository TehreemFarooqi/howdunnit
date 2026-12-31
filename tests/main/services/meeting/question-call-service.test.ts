import { describe, expect, it, vi } from 'vitest';
import { NEW_TURN_OPEN, TRANSCRIPT_OPEN } from '../../../../src/shared/evidence';
import type { LlmEvent, LlmRequest } from '../../../../src/shared/types';
import type { LlmProvider, ProviderContext } from '../../../../src/main/services/llm/provider';
import { QUESTION_CALL_MAX_TOKENS, type QuestionCallInput } from '../../../../src/main/brain/meeting/question-call';
import {
  askQuestionCall,
  questionCallTarget,
  type QuestionCallDeps,
} from '../../../../src/main/services/meeting/question-call';

const input: QuestionCallInput = {
  kind: 'turn',
  projectName: 'Orders',
  before: [],
  turn: 'SECRET-SPEECH For which one?',
};
const answerKey: QuestionCallInput = {
  kind: 'answer-key',
  projectName: 'Orders',
  turns: [{ speaker: 'others', text: 'SECRET-SPEECH For which one?' }],
  answered: [],
};

interface Seen {
  req?: LlmRequest;
  ctx?: ProviderContext;
}

function provider(
  events: (req: LlmRequest, ctx: ProviderContext) => AsyncIterable<LlmEvent>,
  seen: Seen = {},
): LlmProvider {
  return {
    id: 'p',
    displayName: 'P',
    needsApiKey: true,
    capabilities: {
      nativeCitations: false,
      promptCaching: false,
      streaming: true,
      toolUse: false,
      strictTools: false,
      cachedAgentSteps: false,
      storeOptOut: false,
    },
    listModels: async () => [],
    verify: async () => ({ ok: true }),
    stream(req, ctx) {
      seen.req = req;
      seen.ctx = ctx;
      return events(req, ctx);
    },
  };
}

const say = (...texts: string[]) =>
  async function* (): AsyncIterable<LlmEvent> {
    for (const t of texts) yield { type: 'delta', text: t };
    yield { type: 'usage', inputTokens: 1, outputTokens: 1 };
    yield { type: 'done', end: 'complete' };
  };

function deps(p: LlmProvider, over: Partial<QuestionCallDeps> = {}): QuestionCallDeps {
  return {
    target: () => ({ providerId: 'p', model: 'fast-model' }),
    getProvider: () => p,
    contextFor: () => ({ apiKey: 'k' }),
    ...over,
  };
}

describe('askQuestionCall', () => {
  it('sends one request on the fast model with 60 output tokens, no temperature, one attempt, and marks it as a question call', async () => {
    const seen: Seen = {};
    const out = await askQuestionCall(
      deps(provider(say('NEW How does billing retry?'), seen)),
      input,
      new AbortController().signal,
    );
    expect(out).toEqual({ ok: true, result: { kind: 'question', text: 'How does billing retry?' } });
    expect(seen.req?.model).toBe('fast-model');
    expect(seen.req?.maxTokens).toBe(QUESTION_CALL_MAX_TOKENS);
    expect(seen.req).not.toHaveProperty('temperature');
    expect(seen.req?.purpose).toBe('question-call');
    expect(seen.req?.documents).toBeUndefined();
    expect(seen.req?.messages).toHaveLength(1);
    expect(seen.req?.messages[0].content).toContain('SECRET-SPEECH');
    expect(seen.ctx?.maxRetries).toBe(0);
    expect(seen.ctx?.apiKey).toBe('k');
  });

  it('reads the reply the same whichever way the stream ended', async () => {
    for (const end of ['complete', 'length', 'refused'] as const) {
      const ended = async function* (): AsyncIterable<LlmEvent> {
        yield { type: 'delta', text: 'NEW How does billing retry?' };
        yield { type: 'done', end };
      };
      expect(await askQuestionCall(deps(provider(ended)), input, new AbortController().signal)).toEqual({
        ok: true,
        result: { kind: 'question', text: 'How does billing retry?' },
      });
    }
  });

  it('joins the pieces of the reply, and reads it as the request asks: a leading word for a turn, a bare line for the Answer key', async () => {
    const ask = async (which: QuestionCallInput, ...texts: string[]) => {
      const out = await askQuestionCall(deps(provider(say(...texts))), which, new AbortController().signal);
      return out.ok ? out.result : out.reason;
    };
    const question = { kind: 'question', text: 'How does billing retry?' };
    expect(await ask(input, 'NE', 'W How does billing retry?')).toEqual(question);
    expect(await ask(input, 'OP', 'EN')).toEqual({ kind: 'open' });
    expect(await ask(input, 'How does billing retry?')).toEqual({ kind: 'skip' });
    expect(await ask(answerKey, 'How does billing retry?')).toEqual(question);
    expect(await ask(answerKey, 'SK', 'IP')).toEqual({ kind: 'skip' });
    expect(await ask(answerKey, 'a?\nb?')).toEqual({ kind: 'skip' });
  });

  it('builds the request by its kind: only the Answer key is told it must not skip', async () => {
    const seen: Seen = {};
    await askQuestionCall(deps(provider(say('SKIP'), seen)), answerKey, new AbortController().signal);
    expect(seen.req?.system[0].text).toMatch(/must not reply SKIP/);
    expect(seen.req?.messages[0].content).toContain(TRANSCRIPT_OPEN);
    await askQuestionCall(deps(provider(say('NONE'), seen)), input, new AbortController().signal);
    expect(seen.req?.system[0].text).not.toMatch(/SKIP/);
    expect(seen.req?.messages[0].content).toContain(NEW_TURN_OPEN);
  });

  it('is a failure with a reason code when the provider throws, and logs nothing of the turns or the reply', async () => {
    const spies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'info'),
    ].map((s) => s.mockImplementation(() => undefined));
    const boom = async function* (): AsyncIterable<LlmEvent> {
      yield { type: 'delta', text: 'REPLY-TEXT' };
      throw Object.assign(new Error('SECRET-SPEECH in a body'), { status: 500 });
    };
    const out = await askQuestionCall(deps(provider(boom)), input, new AbortController().signal);
    expect(out).toEqual({ ok: false, reason: 'failed' });
    for (const s of spies)
      for (const call of s.mock.calls) expect(JSON.stringify(call)).not.toMatch(/SECRET-SPEECH|REPLY-TEXT/);
    vi.restoreAllMocks();
  });

  it('is a failure when the provider cannot be had or there is no target', async () => {
    const p = provider(say('x'));
    expect(await askQuestionCall(deps(p, { target: () => null }), input, new AbortController().signal)).toEqual({
      ok: false,
      reason: 'no-model',
    });
    expect(
      await askQuestionCall(
        deps(p, {
          getProvider: () => {
            throw new Error('Unknown LLM provider');
          },
        }),
        input,
        new AbortController().signal,
      ),
    ).toEqual({ ok: false, reason: 'failed' });
    expect(
      await askQuestionCall(
        deps(p, {
          contextFor: () => {
            throw new Error('no key');
          },
        }),
        input,
        new AbortController().signal,
      ),
    ).toEqual({ ok: false, reason: 'failed' });
  });

  it('does not call the provider when the signal is already aborted', async () => {
    const stream = vi.fn(say('x'));
    const c = new AbortController();
    c.abort();
    expect(await askQuestionCall(deps(provider(stream)), input, c.signal)).toEqual({ ok: false, reason: 'aborted' });
    expect(stream).not.toHaveBeenCalled();
  });

  it('gives no result when it is aborted while the reply streams, even if a question had arrived', async () => {
    const c = new AbortController();
    const slow = async function* (): AsyncIterable<LlmEvent> {
      yield { type: 'delta', text: 'NEW How does billing retry?' };
      c.abort();
      yield { type: 'done', end: 'complete' };
    };
    expect(await askQuestionCall(deps(provider(slow)), input, c.signal)).toEqual({ ok: false, reason: 'aborted' });
  });

  it('passes the signal to the provider, so the request itself is stopped', async () => {
    const seen: Seen = {};
    const c = new AbortController();
    const waits = async function* (_req: LlmRequest, ctx: ProviderContext): AsyncIterable<LlmEvent> {
      await new Promise<void>((_r, reject) => ctx.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      yield { type: 'done', end: 'complete' };
    };
    const pending = askQuestionCall(deps(provider(waits, seen)), input, c.signal);
    await Promise.resolve();
    c.abort();
    expect(await pending).toEqual({ ok: false, reason: 'aborted' });
    expect(seen.ctx?.signal.aborted).toBe(true);
  });

  it('times out when the caller gives it a time signal', async () => {
    const waits = async function* (_req: LlmRequest, ctx: ProviderContext): AsyncIterable<LlmEvent> {
      await new Promise<void>((_r, reject) => ctx.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      yield { type: 'done', end: 'complete' };
    };
    expect(await askQuestionCall(deps(provider(waits)), input, AbortSignal.timeout(20))).toEqual({
      ok: false,
      reason: 'aborted',
    });
  });
});

describe('questionCallTarget', () => {
  const cfg = (over: Record<string, string> = {}) => ({ llm: { provider: 'anthropic', model: 'sonnet-x', ...over } });
  it('is the primary provider with its fast model', () => {
    expect(questionCallTarget(cfg())).toEqual({ providerId: 'anthropic', model: 'claude-haiku-5-5' });
  });
  it('uses its own small model, else the answer model, and none when there is no model at all', () => {
    expect(questionCallTarget(cfg({ provider: 'openai', model: 'gpt-6.1-terra' }))).toEqual({
      providerId: 'openai',
      model: 'gpt-6-luna',
    });
    expect(questionCallTarget(cfg({ provider: 'ollama', model: '' }))).toBeNull();
  });
});

describe('askQuestionCall never rejects', () => {
  it('a target that throws is a failure', async () => {
    const p = provider(say('x'));
    const out = await askQuestionCall(
      deps(p, {
        target: () => {
          throw new Error('settings unreadable');
        },
      }),
      input,
      new AbortController().signal,
    );
    expect(out).toEqual({ ok: false, reason: 'failed' });
  });
});
