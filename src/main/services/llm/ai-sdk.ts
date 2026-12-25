// The only file that imports the AI SDK (enforced by ESLint).
// Rules: an explicit provider instance with the key passed in by main, an explicit base URL (so the provider never
// reads ANTHROPIC_* from the environment), telemetry off, a model object and never a bare model-id string,
// and no temperature.
import type {
  asSchema as AsSchema,
  jsonSchema as JsonSchema,
  LanguageModel,
  ModelMessage,
  StepResult,
  streamText as StreamText,
  ToolSet,
} from 'ai';
import type { z } from 'zod';
import { AccountRefusal } from '../../../shared/account-reasons';
import type { StreamEnd, Usage } from '../../../shared/types';
import { ollamaUrls } from '../../../shared/provider-endpoints';
import { howdunnitSpec } from '../../../shared/provider-specs/howdunnit';
import { isAccountProviderId, type ProviderId } from '../../../shared/providers';
import { GEMINI_REFUSED } from './gemini';
import { PROVIDER_HOSTS } from './hosts';
import { noRedirectFetch } from './no-redirect-fetch';
import { ollamaProvider } from './ollama';
import { NORMAL_ENDS } from './openai-like';
import { AnswerRefusedError, ConnectionClosedError, STREAM_ENDED_EARLY, type ProviderCapabilities } from './provider';
import { makeUsage } from './prices';
import { strictJsonSchema } from './strict-schema';

// The AI SDK and its provider packages are loaded when a run first needs them (`runAgent`) or when `preloadAgentLibraries` is called
// after the main window has shown, never at startup: only preparation uses them, and loading them costs a few hundred milliseconds.

// Documented switch (ai/docs error-handling): no SDK warnings on stderr, for example for model ids not in its table.
globalThis.AI_SDK_LOG_WARNINGS = false;

export type AgentProvider = ProviderId;

// The hosted providers' endpoints come from hosts.ts and are always passed explicitly, so no provider reads its base URL from the environment.

/** An app-defined tool. The model's input is validated against `inputSchema` before `execute` runs. */
export interface AgentTool<I = unknown> {
  description: string;
  inputSchema: z.ZodType<I>;
  /**
   * Declared strict to Anthropic, so the provider guarantees the structure of the input. The schema it is given holds no size or range
   * keywords (strict-schema.ts); the zod schema still checks every call. Other providers ignore it.
   */
  strict?: boolean;
  execute: (input: I, ctx: { signal: AbortSignal | undefined }) => unknown | Promise<unknown>;
}

/**
 * A tool of any input type, for the lists that hold tools of different inputs. A tool's own input type is checked where the tool is
 * made, and the loop validates every call against the tool's schema before `execute` runs.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- execute takes its input contravariantly, so no narrower type holds every tool
export type AnyAgentTool = AgentTool<any>;
/** The tools of one agent run, by name. */
export type AgentTools = Record<string, AnyAgentTool>;

export interface AgentMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentStep {
  stepNumber: number;
  text: string;
  toolCalls: Array<{ toolName: string; input: unknown }>;
  usage: Usage;
}

export interface AgentToolCall {
  toolName: string;
  input: unknown;
  output: unknown;
}

export interface RunAgentOptions {
  provider: AgentProvider;
  /** What the provider supports; the loop reads these flags and never the provider's id. */
  capabilities: ProviderCapabilities;
  /** Model id for the provider, for example `claude-sonnet-5-5`. */
  model: string;
  /** Read by main per call, never from the environment. An empty key is refused, except for ollama and openai-compatible, which may run keyless. */
  apiKey: string | null;
  /** Required for ollama and openai-compatible. Ignored for the hosted providers, which always use `PROVIDER_HOSTS`, so their keys go nowhere else. */
  baseURL?: string;
  instructions: string;
  messages: AgentMessage[];
  tools: AgentTools;
  /** Upper bound on model calls (each tool round adds one). */
  maxSteps: number;
  signal?: AbortSignal;
  onStep?: (step: AgentStep) => void;
  /** Provider retries on 429/5xx/network errors. Default 2. */
  maxRetries?: number;
  /** Upper bound on the tokens one model call may produce (sent as max_tokens). The SDK picks the model's maximum when absent. */
  maxOutputTokens?: number;
  /**
   * Anthropic prompt caching (default on): every step marks the instructions and the last message as cache breakpoints,
   * so the growing conversation is read from the cache. Two breakpoints per request, the limit is 4.
   */
  cache?: boolean;
  /**
   * Read the reply as it arrives: only for a single call without tools. Node gives up on a reply that has not started after five
   * minutes, and a long one may take longer to write. The result and a provider's error come out as from an unstreamed call.
   */
  stream?: boolean;
  /** Called when the reply of a streamed call begins: the server has taken the request. */
  onReply?: () => void;
  /** Extra request headers for every call of the run. Sent only to the account provider; any other provider ignores them. */
  headers?: Record<string, string>;
}

export interface RunAgentResult {
  /** Text of the final step. Empty when the run stopped at the step limit in the middle of tool use. */
  text: string;
  toolCalls: AgentToolCall[];
  /** Summed over all steps. `inputTokens` includes cache reads and writes, as prices.ts expects. */
  usage: Usage;
  stoppedAtStepLimit: boolean;
  /** Set when the provider did not say the reply ended normally (the output limit, or an ending it did not name), so its end may be missing. */
  cutShort?: true;
}

interface SdkUsage {
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  inputTokenDetails: { cacheReadTokens: number | undefined; cacheWriteTokens: number | undefined };
}

function toUsage(provider: string, model: string, u: SdkUsage): Usage {
  return makeUsage(provider, model, {
    inputTokens: u.inputTokens ?? 0,
    outputTokens: u.outputTokens ?? 0,
    cacheReadTokens: u.inputTokenDetails.cacheReadTokens ?? 0,
    cacheWriteTokens: u.inputTokenDetails.cacheWriteTokens ?? 0,
  });
}

const MAX_ERROR_CHARS = 200;

/** What the model is told when its step ended at the output limit: the tool call in it may be cut, so it was not run. */
export const HAND_IN_CUT_OFF = 'Your hand-in was cut off by the output limit and was not used. Hand in a shorter one.';
/** What the model is told when a tool failed on our side: the error itself is not sent to the provider. */
export const TOOL_FAILED = 'The tool failed. Continue without it.';

const EPHEMERAL = { anthropic: { cacheControl: { type: 'ephemeral' as const } } };

/** The messages with every earlier cache mark removed and one mark on the last, so the marks never pile up past the limit. */
function markLastMessage(messages: ModelMessage[]): ModelMessage[] {
  return messages.map((m, i) => {
    const { providerOptions, ...rest } = m as ModelMessage & {
      providerOptions?: Record<string, Record<string, unknown>>;
    };
    const other = { ...providerOptions };
    if (other.anthropic) {
      const { cacheControl: _drop, ...keep } = other.anthropic;
      void _drop;
      if (Object.keys(keep).length) other.anthropic = keep as never;
      else delete other.anthropic;
    }
    const merged = i === messages.length - 1 ? { ...other, ...EPHEMERAL } : other;
    return (Object.keys(merged).length ? { ...rest, providerOptions: merged } : rest) as ModelMessage;
  });
}

/** A short, single-line message for the model and the log: no stack, no key, capped. */
function safeErrorMessage(err: unknown, apiKey: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : 'tool failed';
  const first = raw.split(/\r?\n/)[0] ?? '';
  const oneLine = (apiKey ? first.split(apiKey).join('[redacted]') : first).trim();
  return (oneLine || 'tool failed').slice(0, MAX_ERROR_CHARS);
}

function needKey(o: RunAgentOptions): string {
  // The account's token is a sign-in, not a key the person types: its absence is the server's own `not_signed_in`.
  if (!o.apiKey && isAccountProviderId(o.provider)) throw new AccountRefusal('not_signed_in');
  if (!o.apiKey) throw new Error(`An API key is required for ${o.provider}.`);
  return o.apiKey;
}

function needUrl(o: RunAgentOptions): string {
  if (!o.baseURL) throw new Error(`A base URL is required for ${o.provider}.`);
  return o.baseURL;
}

/**
 * One model factory per provider: an explicit instance with the key and URL passed in, no environment fallback. A refusal for a missing
 * key or address comes before the provider's package is loaded.
 */
const MODEL_FACTORIES: Record<ProviderId, (o: RunAgentOptions) => Promise<LanguageModel>> = {
  // The account provider's agent loop goes through our gateway at the address the context names; there is no default host, and a
  // redirect fails the request rather than carrying the session token on.
  howdunnit: async (o) => {
    const apiKey = needKey(o);
    const baseURL = needUrl(o) + howdunnitSpec.apiPath;
    return (await import('@ai-sdk/anthropic')).createAnthropic({ apiKey, baseURL, fetch: noRedirectFetch })(o.model);
  },
  anthropic: async (o) => {
    const apiKey = needKey(o);
    return (await import('@ai-sdk/anthropic')).createAnthropic({ apiKey, baseURL: PROVIDER_HOSTS.anthropic })(o.model);
  },
  openai: async (o) => {
    const apiKey = needKey(o);
    return (await import('@ai-sdk/openai')).createOpenAI({ apiKey, baseURL: PROVIDER_HOSTS.openai })(o.model);
  },
  gemini: async (o) => {
    const apiKey = needKey(o);
    return (await import('@ai-sdk/google')).createGoogleGenerativeAI({ apiKey, baseURL: PROVIDER_HOSTS.gemini })(
      o.model,
    );
  },
  ollama: async (o) => {
    const baseURL = ollamaUrls(needUrl(o)).openAi;
    return (await import('@ai-sdk/openai-compatible')).createOpenAICompatible({
      name: 'ollama',
      baseURL,
      apiKey: o.apiKey ?? undefined,
    })(o.model);
  },
  'openai-compatible': async (o) => {
    const baseURL = needUrl(o);
    return (await import('@ai-sdk/openai-compatible')).createOpenAICompatible({
      name: 'openai-compatible',
      baseURL,
      apiKey: o.apiKey ?? undefined,
    })(o.model);
  },
};

/**
 * Loads the packages a preparation run uses, so the first run does not wait for them. A local module load: no network, no model call.
 * The caller starts it after the window has shown and ignores a failure: the run that needs the packages reports it.
 */
export async function preloadAgentLibraries(): Promise<void> {
  await Promise.all([
    import('ai'),
    import('@ai-sdk/anthropic'),
    import('@ai-sdk/google'),
    import('@ai-sdk/openai'),
    import('@ai-sdk/openai-compatible'),
  ]);
}

/** The schema a strict tool is declared with: the zod schema's JSON schema without size keywords, and the zod schema as the check. */
function strictInputSchema(
  zodType: z.ZodType<unknown>,
  { asSchema, jsonSchema }: { asSchema: typeof AsSchema; jsonSchema: typeof JsonSchema },
) {
  const base = asSchema(zodType);
  return jsonSchema(async () => strictJsonSchema(await base.jsonSchema) as never, {
    validate: async (value) => (await base.validate?.(value)) ?? { success: true, value },
  });
}

export async function runAgent(opts: RunAgentOptions): Promise<RunAgentResult> {
  if (!Number.isInteger(opts.maxSteps) || opts.maxSteps < 1)
    throw new RangeError('maxSteps must be a positive integer.');
  if (opts.stream && (opts.maxSteps !== 1 || Object.keys(opts.tools).length > 0))
    throw new RangeError('Only a single call without tools is streamed.');
  if (opts.signal?.aborted) throw new DOMException('The agent run was aborted.', 'AbortError');
  // Ollama's OpenAI-style address takes no context size, and Ollama then cuts off the beginning of a long request without saying so.
  // Preparing a project uses no tools, so its calls go through the app's own client. A run with tools still goes through the SDK.
  if (opts.provider === 'ollama' && Object.keys(opts.tools).length === 0) return runOllama(opts);

  const baseModel = await MODEL_FACTORIES[opts.provider](opts);
  const ai = await import('ai');
  const { generateText, isStepCount, tool, wrapLanguageModel } = ai;
  // Whether the model call whose tools run now ended at the output limit. The SDK never runs the tool calls of such a step and
  // ends the run there, so a model that handed in too much could not try again. The wrapper sees the finish reason the same way
  // for every provider; it lets the step go on as a tool round, and `execute` below refuses the cut calls and tells the model.
  let stepCutOff = false;
  const model = wrapLanguageModel({
    model: baseModel as Parameters<typeof wrapLanguageModel>[0]['model'],
    middleware: {
      wrapGenerate: async ({ doGenerate }) => {
        stepCutOff = false;
        const result = await doGenerate();
        if (result.finishReason.unified !== 'length' || !result.content.some((p) => p.type === 'tool-call'))
          return result;
        stepCutOff = true;
        return { ...result, finishReason: { ...result.finishReason, unified: 'tool-calls' as const } };
      },
    },
  });
  const secret = opts.apiKey ?? '';

  const tools: ToolSet = {};
  for (const [name, def] of Object.entries(opts.tools)) {
    const strict = def.strict === true && opts.capabilities.strictTools;
    tools[name] = tool({
      description: def.description,
      inputSchema: strict ? strictInputSchema(def.inputSchema, ai) : def.inputSchema,
      ...(strict ? { strict: true } : {}),
      execute: async (input: unknown, options: { abortSignal?: AbortSignal }) => {
        if (stepCutOff) return { error: HAND_IN_CUT_OFF };
        try {
          return await def.execute(input, { signal: options.abortSignal });
        } catch (err) {
          // What a tool threw can hold paths and user names (a module that failed to load), and the model's next request would carry it to the provider.
          console.error(`[agent] tool failed: ${err instanceof Error ? err.name : typeof err}`);
          return { error: TOOL_FAILED };
        }
      },
    });
  }

  const messages: ModelMessage[] = opts.messages.map((m) => ({ role: m.role, content: m.content }));

  const cachedStep = ({ messages: current }: { messages: ModelMessage[] }) => ({
    instructions: { role: 'system' as const, content: opts.instructions, providerOptions: EPHEMERAL },
    messages: markLastMessage(current),
  });

  const request = {
    model,
    instructions: opts.instructions,
    messages,
    tools,
    stopWhen: isStepCount(opts.maxSteps),
    abortSignal: opts.signal,
    maxRetries: opts.maxRetries,
    maxOutputTokens: opts.maxOutputTokens,
    ...(opts.headers && isAccountProviderId(opts.provider) ? { headers: opts.headers } : {}),
    ...(!opts.capabilities.cachedAgentSteps || opts.cache === false ? {} : { prepareStep: cachedStep }),
    // The Responses API stores requests by default; notes builds send project files, so ask OpenAI not to keep them.
    ...(opts.capabilities.storeOptOut ? { providerOptions: { openai: { store: false } } } : {}),
    telemetry: { isEnabled: false },
    onStepEnd: (step: StepResult<ToolSet>) => {
      opts.onStep?.({
        stepNumber: step.stepNumber,
        text: step.text,
        toolCalls: step.toolCalls.map((c) => ({ toolName: c.toolName, input: c.input })),
        usage: toUsage(opts.provider, opts.model, step.usage),
      });
    },
  };
  if (opts.stream) return readStreamed(ai.streamText, request, opts);
  const result = await generateText(request);
  if (isDeclined(result.finishReason, result.rawFinishReason)) throw declined();

  const toolCalls: AgentToolCall[] = [];
  for (const step of result.steps) {
    for (const call of step.toolCalls) {
      const found = step.toolResults.find((r) => r.toolCallId === call.toolCallId);
      if (found) {
        toolCalls.push({ toolName: call.toolName, input: call.input, output: found.output });
        continue;
      }
      // A tool that threw, an unknown tool and invalid input all arrive as tool-error parts, not results.
      const failed = step.content.find((p) => p.type === 'tool-error' && p.toolCallId === call.toolCallId);
      const reason = failed && failed.type === 'tool-error' ? failed.error : call.invalid ? call.error : undefined;
      toolCalls.push({
        toolName: call.toolName,
        input: call.input,
        output: { error: safeErrorMessage(reason, secret) },
      });
    }
  }

  return {
    text: result.text,
    toolCalls,
    usage: toUsage(opts.provider, opts.model, result.totalUsage),
    stoppedAtStepLimit: result.finishReason === 'tool-calls' && result.steps.length >= opts.maxSteps,
    // A run that ends on a tool call stopped at its step limit, which is said above.
    ...(isWhole(result.finishReason, result.rawFinishReason) || result.finishReason === 'tool-calls'
      ? {}
      : { cutShort: true as const }),
  };
}

/** One call without tools through ollama.ts, with the result `runAgent` gives. No retry of its own: the stages wait and try again. */
async function runOllama(opts: RunAgentOptions): Promise<RunAgentResult> {
  let text = '';
  let end: StreamEnd = 'length';
  let tokens = { inputTokens: 0, outputTokens: 0 };
  const reply = ollamaProvider.stream(
    {
      system: [{ text: opts.instructions }],
      messages: opts.messages,
      model: opts.model,
      maxTokens: opts.maxOutputTokens ?? -1, // Ollama's "no limit"
      purpose: 'preparation',
    },
    {
      apiKey: opts.apiKey,
      baseURL: needUrl(opts),
      signal: opts.signal ?? new AbortController().signal,
      onReply: opts.onReply,
    },
  );
  try {
    for await (const event of reply) {
      if (event.type === 'delta') text += event.text;
      else if (event.type === 'usage') tokens = event;
      else if (event.type === 'done') end = event.end;
    }
  } catch (err) {
    // The code the retry rules read as a dropped connection.
    if (err instanceof ConnectionClosedError) throw Object.assign(err, { code: 'UND_ERR_SOCKET' });
    throw err;
  }
  const usage = makeUsage(opts.provider, opts.model, tokens);
  opts.onStep?.({ stepNumber: 0, text, toolCalls: [], usage });
  return {
    text,
    toolCalls: [],
    usage,
    stoppedAtStepLimit: false,
    ...(end === 'complete' ? {} : { cutShort: true as const }),
  };
}

/** A reply the provider's safety rules broke off: what arrived of it is not the text, so none of it is handed on. */
const declined = (): Error => new AnswerRefusedError('The provider declined the reply');

/** The library's name for a filtered reply, and the Gemini endings it has no name for that answers also take as a refusal. */
const isDeclined = (finish: string, raw: string | undefined): boolean =>
  finish === 'content-filter' || GEMINI_REFUSED.has(raw ?? '');

/** A normal end, by the library's name for it or by a word only compatible servers use, which it calls `other`. */
const isWhole = (finish: string, raw: string | undefined): boolean =>
  finish === 'stop' || (finish === 'other' && NORMAL_ENDS.has(raw ?? ''));

const droppedStream = (): Error =>
  Object.assign(new ConnectionClosedError(STREAM_ENDED_EARLY), { code: 'UND_ERR_SOCKET' });

/**
 * What the adapter for compatible servers reports when a stream closes with no finish reason: invalid data, with no data to
 * show. A record that could not be used comes with that record.
 */
const isStreamWithoutEnd = (err: unknown): boolean =>
  err instanceof Error && err.name === 'AI_InvalidResponseDataError' && (err as { data?: unknown }).data === undefined;

/**
 * The reply of a streamed call, read to its end. A provider's error is thrown as the stream carries it, not as the library's
 * "no output" wrapper, so the retry rules read the same thing as from an unstreamed call. A reply that stops with no end is a
 * dropped connection: the SDK itself would hand over the part that arrived as the whole.
 */
async function readStreamed(
  streamText: typeof StreamText,
  request: Parameters<typeof StreamText>[0],
  opts: RunAgentOptions,
): Promise<RunAgentResult> {
  // The default handler writes the provider's error, request and all, to the log.
  const reply = streamText({ ...request, onError: () => {} });
  for await (const part of reply.stream) {
    if (part.type === 'start-step') opts.onReply?.();
    if (part.type === 'error') throw isStreamWithoutEnd(part.error) ? droppedStream() : part.error;
    if (part.type === 'abort') throw opts.signal?.reason ?? new DOMException('The run was aborted.', 'AbortError');
  }
  const finish: string = await reply.finishReason;
  const raw = await reply.rawFinishReason;
  if (finish === 'interrupted' || (finish === 'other' && raw === undefined)) throw droppedStream();
  if (isDeclined(finish, raw)) throw declined();
  return {
    text: await reply.text,
    toolCalls: [],
    usage: toUsage(opts.provider, opts.model, await reply.totalUsage),
    stoppedAtStepLimit: false,
    ...(isWhole(finish, raw) ? {} : { cutShort: true as const }),
  };
}
