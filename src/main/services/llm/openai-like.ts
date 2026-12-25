import type OpenAI from 'openai';
import { openaiSpec } from '../../../shared/provider-specs/openai';
import { openaiCompatibleSpec } from '../../../shared/provider-specs/openai-compatible';
import type { CloudProviderId } from '../../../shared/providers';
import type { LlmEvent, LlmRequest, ModelInfo, StreamEnd, VerifyResult } from '../../../shared/types';
import { EmptyAnswerError } from './errors';
import { PROVIDER_HOSTS } from './hosts';
import { failOnLongWait } from './long-wait';
import {
  ConnectionClosedError,
  joinSystem,
  messagesWithEvidence,
  STREAM_ENDED_EARLY,
  staticModels,
  type LlmProvider,
  type ProviderContext,
} from './provider';
import { classifyVerifyError, logListFailure, verifyByGet } from './verify-http';

// Factory shared by the real OpenAI provider and the generic
// "openai-compatible" provider (LM Studio, Groq, OpenRouter, vLLM, ...).

/**
 * A hosted style calls the fixed host of its provider (OPENAI_BASE_URL in the environment is ignored).
 * A compatible provider must be given a base URL; it never falls back to a default.
 */
export async function createOpenAiClient(
  style: OpenAiStyle,
  ctx: { apiKey: string | null; baseURL?: string; maxRetries?: number },
): Promise<OpenAI> {
  // Logging is off, whatever OPENAI_LOG says: at the debug level the SDK prints each request, body included, which is the prompt.
  const common = {
    apiKey: ctx.apiKey ?? 'not-needed',
    logLevel: 'off' as const,
    fetch: failOnLongWait((input, init) => fetch(input, init)),
    ...(ctx.maxRetries !== undefined ? { maxRetries: ctx.maxRetries } : {}),
  };
  // A compatible provider with no address is refused before the SDK is loaded.
  if (!style.hosted && !ctx.baseURL) throw new Error('No base URL set for this endpoint.');
  // The SDK is loaded here, on first use, so the app does not pay for it at startup.
  const { default: Sdk } = await import('openai');
  if (style.hosted) return new Sdk({ ...common, baseURL: PROVIDER_HOSTS[style.hosted] });
  return new Sdk({ ...common, baseURL: ctx.baseURL });
}

/**
 * How an OpenAI-style provider differs from another. Real OpenAI rejects max_tokens on newer models; compatibles often
 * don't know max_completion_tokens or stream_options yet, and each runs its own models.
 */
export interface OpenAiStyle {
  tokenParam: 'max_completion_tokens' | 'max_tokens';
  /** The reasoning effort to ask for a model, or undefined to send no setting. */
  reasoning: (model: string) => 'none' | 'minimal' | 'low' | undefined;
  /** Ask for token counts in the stream. */
  usageInStream: boolean;
  toolUse: boolean | 'per-model';
  /** The hosted provider whose fixed host is called, so a key only ever goes to its own provider. Null: the user types the address, and without one no call is made. */
  hosted: CloudProviderId | null;
  /** The provider keeps requests unless told not to; notes builds ask it not to. */
  storeOptOut: boolean;
  /** A stream with no text is an error, not an empty answer. */
  emptyIsError: boolean;
  /** How many characters of project text one preparation request may carry. */
  promptChars: number;
}

/*
 * Reasoning at answer time: answers and the question call reason as little as each model allows, on every
 * provider, so a live answer is as fast and cheap as it can be and the experience is the same whichever provider is chosen. Claude
 * answers have always run with thinking off (anthropic.ts thinkingFor), and every answer measurement was made that way.
 * Builds of the notes are not touched: they use each model's default.
 *
 * OpenAI (models pages): gpt-6.1-terra (answers) and gpt-6-luna (question call) list none, low, medium, high,
 * xhigh, max, so they get none. gpt-6.2-sol and gpt-6.1-sol do not list none and GPT-6 Astra rejects it, so other gpt-5.x and
 * gpt-6 models and the o-series get low, which every OpenAI reasoning model accepts. gpt-5, gpt-5-mini and gpt-5-nano take minimal.
 * Other models get no parameter.
 *   https://developers.openai.com/api/docs/models/gpt-6.1-terra
 *   https://developers.openai.com/api/docs/models/gpt-6-luna
 *   https://developers.openai.com/api/docs/models
 */
export function openAiReasoningEffort(model: string): 'none' | 'minimal' | 'low' | undefined {
  if (/^gpt-5(-(mini|nano))?(-\d{4}-\d{2}-\d{2})?$/.test(model)) return 'minimal';
  if (/^gpt-6\.1-terra/.test(model) || /^gpt-6-luna/.test(model)) return 'none';
  if (/^gpt-5\.\d/.test(model) || /^gpt-6/.test(model) || /^o\d/.test(model)) return 'low';
  return undefined;
}

/** Real OpenAI, at its fixed host. */
export const OPENAI_STYLE: OpenAiStyle = {
  tokenParam: 'max_completion_tokens',
  reasoning: openAiReasoningEffort,
  usageInStream: true,
  toolUse: true,
  hosted: openaiSpec.id,
  storeOptOut: true,
  emptyIsError: true,
  // Its input price doubles above 272,000 tokens.
  promptChars: 750_000,
};

/** Any endpoint that speaks the OpenAI API, at an address the user gives. */
export const COMPATIBLE_STYLE: OpenAiStyle = {
  tokenParam: 'max_tokens',
  reasoning: () => undefined,
  usageInStream: false,
  toolUse: 'per-model',
  hosted: null,
  storeOptOut: false,
  emptyIsError: false,
  // The most code the page writer hands over, for a model nothing is known about.
  promptChars: 200_000,
};

/**
 * How an OpenAI-style answer ended, from the last `finish_reason`: `stop` is normal, `length` the token limit, `content_filter` a refusal.
 * Some compatible servers end normally with `eos`, `eos_token`, `end_turn` or `stop_sequence`: those count as `stop`.
 * Anything else (`tool_calls` or `function_call` in a text answer, a value only some server sends) is not a clear normal end, so it is `length`.
 */
export const NORMAL_ENDS: ReadonlySet<string> = new Set(['stop', 'eos', 'eos_token', 'end_turn', 'stop_sequence']);

export function openAiEnd(finishReason: string): StreamEnd {
  if (NORMAL_ENDS.has(finishReason)) return 'complete';
  if (finishReason === 'content_filter') return 'refused';
  return 'length';
}

export function makeOpenAiLike<Id extends string>(opts: {
  id: Id;
  displayName: string;
  needsApiKey: boolean;
  style: OpenAiStyle;
  staticModels?: ModelInfo[];
}): LlmProvider<Id> {
  const client = (ctx: { apiKey: string | null; baseURL?: string; maxRetries?: number }): Promise<OpenAI> =>
    createOpenAiClient(opts.style, ctx);

  return {
    id: opts.id,
    displayName: opts.displayName,
    needsApiKey: opts.needsApiKey,
    capabilities: {
      nativeCitations: false,
      promptCaching: false,
      streaming: true,
      toolUse: opts.style.toolUse,
      strictTools: false,
      cachedAgentSteps: false,
      storeOptOut: opts.style.storeOptOut,
      promptChars: opts.style.promptChars,
    },

    async listModels(ctx): Promise<ModelInfo[]> {
      const c = await client(ctx); // throws if a compatible provider has no base URL
      try {
        const models = await c.models.list();
        const ids = models.data.map((m) => ({ id: m.id }));
        return ids.length ? ids : (opts.staticModels ?? []);
      } catch (err) {
        logListFailure(opts.id, err);
        return opts.staticModels ?? [];
      }
    },

    async verify(ctx): Promise<VerifyResult> {
      if (opts.needsApiKey && !ctx.apiKey) return { ok: false, message: 'No API key set.' };
      if (!opts.style.hosted && !ctx.baseURL) {
        return { ok: false, message: 'No base URL configured.' };
      }
      return verifyByGet({
        url: `${(await client(ctx)).baseURL.replace(/\/+$/, '')}/models`,
        headers: { Authorization: `Bearer ${ctx.apiKey ?? 'not-needed'}` },
        hasKey: true,
        statusMessage: (status) => classifyVerifyError({ status }),
        networkMessage: classifyVerifyError,
      });
    },

    async *stream(req: LlmRequest, ctx: ProviderContext): AsyncIterable<LlmEvent> {
      const tokenParam = { [opts.style.tokenParam]: req.maxTokens };
      const effort = opts.style.reasoning(req.model);
      const stream = await (
        await client(ctx)
      ).chat.completions.create(
        {
          model: req.model,
          stream: true,
          ...(opts.style.usageInStream ? { stream_options: { include_usage: true } } : {}),
          ...tokenParam,
          ...(effort ? { reasoning_effort: effort } : {}),
          messages: [{ role: 'system' as const, content: joinSystem(req) }, ...messagesWithEvidence(req)],
        },
        { signal: ctx.signal },
      );

      let inputTokens = 0;
      let outputTokens = 0;
      let gotText = false;
      let finishReason: string | null = null;
      for await (const chunk of stream) {
        finishReason = chunk.choices[0]?.finish_reason || finishReason;
        const delta = chunk.choices[0]?.delta?.content;
        if (delta) {
          gotText = true;
          yield { type: 'delta', text: delta };
        }
        if (chunk.usage) {
          inputTokens = chunk.usage.prompt_tokens ?? 0;
          outputTokens = chunk.usage.completion_tokens ?? 0;
        }
      }
      // The SDK ends iteration normally when the connection drops, so only a finish reason shows the answer is whole.
      if (finishReason === null) throw new ConnectionClosedError(STREAM_ENDED_EARLY);
      if (!gotText && opts.style.emptyIsError) {
        throw new EmptyAnswerError(
          'The model returned no text, for example because its output budget went to reasoning. Try a non-reasoning model or a larger answer length.',
        );
      }
      yield { type: 'usage', inputTokens, outputTokens };
      yield { type: 'done', end: openAiEnd(finishReason) };
    },
  };
}

export const openaiProvider = makeOpenAiLike({
  id: openaiSpec.id,
  displayName: openaiSpec.displayName,
  needsApiKey: true,
  style: OPENAI_STYLE,
  staticModels: staticModels('openai', [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna (fast/cheap)' },
  ]),
});

export const openaiCompatibleProvider = makeOpenAiLike({
  id: openaiCompatibleSpec.id,
  displayName: openaiCompatibleSpec.displayName,
  needsApiKey: false,
  style: COMPATIBLE_STYLE,
});
