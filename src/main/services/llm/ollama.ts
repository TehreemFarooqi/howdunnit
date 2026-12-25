import type { LlmEvent, LlmRequest, ModelInfo, StreamEnd, VerifyResult } from '../../../shared/types';
import { ollamaUrls } from '../../../shared/provider-endpoints';
import { ollamaSpec } from '../../../shared/provider-specs/ollama';
import { isOutOfMemory } from './errors';
import { logListFailure, logListStatus } from './verify-http';
import {
  ConnectionClosedError,
  joinSystem,
  messagesWithEvidence,
  STREAM_ENDED_EARLY,
  type LlmProvider,
  type ProviderContext,
} from './provider';

export const OLLAMA_ERROR_RECORD = 'Ollama stopped with an error';
export const OLLAMA_BAD_RECORD = 'Ollama sent a record that is not JSON';
export const OLLAMA_READ_FAILED = 'The connection to Ollama closed before the answer was complete';

/**
 * How an Ollama answer ended, from the `done_reason` of its final record: `stop` is normal, `length` the token limit. A server too old to
 * send a reason (the field is absent) ended on its final record and has nothing more to say, so that is normal. Any other value (`load`, `unload`, one added later) is `length`.
 */
export function ollamaEnd(doneReason: unknown): StreamEnd {
  if (doneReason === undefined || doneReason === 'stop') return 'complete';
  return 'length';
}

/** Ollama's own default context size, and the step a larger one is rounded up to. */
const CONTEXT_STEP = 4096;

/**
 * The size last asked for, by server and model, preparing apart from questions so that a meeting does not run at the preparation's size.
 * Ollama loads a model again when the size changes, which takes seconds.
 */
const askedSizes = new Map<string, number>();

const stepUp = (tokens: number): number => Math.max(1, Math.ceil(tokens / CONTEXT_STEP)) * CONTEXT_STEP;

/** The tokens of a request, counted generously at three characters a token. */
const tokensOf = (chars: number): number => Math.ceil(chars / 3);

/**
 * The context Ollama is to load: the request and room for the answer. Without it Ollama
 * keeps its own size and silently cuts off the beginning of a longer request. The room is as long as the request, at least one step and
 * never above the limit: the limit itself would load a large context for every small call.
 */
function contextSize(chars: number, maxTokens: number): number {
  const input = tokensOf(chars);
  const room = Math.max(CONTEXT_STEP, input);
  const answer = maxTokens < 0 ? room : Math.min(room, maxTokens);
  return stepUp(input + answer);
}

// Local Ollama server — no API key, fully offline. Streams NDJSON from /api/chat.

/** The server address for Ollama's own API, without a trailing slash or a /v1 the user may have typed. The context carries the default when none is set. */
const serverUrl = (ctx: { baseURL?: string }): string => ollamaUrls(ctx.baseURL ?? '').native;

export const ollamaProvider: LlmProvider<typeof ollamaSpec.id> = {
  id: ollamaSpec.id,
  displayName: ollamaSpec.displayName,
  needsApiKey: false,
  capabilities: {
    nativeCitations: false,
    promptCaching: false,
    streaming: true,
    toolUse: 'per-model',
    strictTools: false,
    cachedAgentSteps: false,
    storeOptOut: false,
    promptChars: 200_000,
  },

  async listModels(ctx): Promise<ModelInfo[]> {
    try {
      const res = await fetch(`${serverUrl(ctx)}/api/tags`);
      if (!res.ok) {
        logListStatus(ollamaSpec.id, res.status);
        return [];
      }
      const body = (await res.json().catch(() => null)) as { models?: { name: string }[] } | null;
      if (!body) {
        console.warn('[models] ollama list unreadable');
        return [];
      }
      return (body.models ?? []).map((m) => ({ id: m.name }));
    } catch (err) {
      logListFailure(ollamaSpec.id, err);
      return [];
    }
  },

  async verify(ctx): Promise<VerifyResult> {
    const url = serverUrl(ctx);
    try {
      const res = await fetch(`${url}/api/version`);
      if (!res.ok) return { ok: false, message: `Ollama responded HTTP ${res.status}` };
      const body = (await res.json()) as { version?: string };
      return { ok: true, message: `Ollama ${body.version ?? ''} at ${url}` };
    } catch {
      return {
        ok: false,
        message: `Cannot reach Ollama at ${url}. Is it running? Install: https://ollama.com — then \`ollama pull llama3.2\`.`,
      };
    }
  },

  async *stream(req: LlmRequest, ctx: ProviderContext): AsyncIterable<LlmEvent> {
    const url = serverUrl(ctx);
    const messages = [{ role: 'system', content: joinSystem(req) }, ...messagesWithEvidence(req)];
    const chars = messages.reduce((n, m) => n + m.content.length, 0);
    // Never less than before: a meeting alternates a short question check and a long answer on one model.
    const model = `${url}\n${req.model}\n${req.purpose === 'preparation'}`;
    const numCtx = Math.max(askedSizes.get(model) ?? 0, contextSize(chars, req.maxTokens));
    askedSizes.set(model, numCtx);
    // Never more than the context has left: past its end Ollama drops the oldest half, instructions and all, and writes on.
    const left = numCtx - tokensOf(chars);
    const numPredict = req.maxTokens < 0 ? left : Math.min(req.maxTokens, left);
    /** An error with what Ollama said, for errors.ts to read its `error` field. A size there was no memory for is not asked for again. */
    const failure = (message: string, said: unknown, more: { status?: number } = {}): Error => {
      const error = Object.assign(new Error(message), more, { data: said });
      if (isOutOfMemory(error)) askedSizes.delete(model);
      return error;
    };
    const res = await fetch(`${url}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: ctx.signal,
      body: JSON.stringify({
        model: req.model,
        stream: true,
        messages,
        // The same, said to Ollama itself; a version that does not know the field ignores it.
        shift: false,
        options: {
          num_ctx: numCtx,
          num_predict: numPredict,
        },
      }),
    });
    if (!res.ok || !res.body) {
      // The status says what kind of failure this is: 404 for a model that is not pulled.
      const said: unknown = await res.json().catch(() => null);
      throw failure(`Ollama HTTP ${res.status} — is the model pulled? (ollama pull ${req.model})`, said, {
        status: res.status,
      });
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let finished = false;
    let doneReason: unknown;
    let begun = false;

    const read = function* (line: string): Generator<LlmEvent> {
      if (!line.trim()) return;
      type OllamaRecord = {
        message?: { content?: string };
        done?: boolean;
        done_reason?: unknown;
        error?: unknown;
        prompt_eval_count?: number;
        eval_count?: number;
      };
      let j: OllamaRecord;
      try {
        j = JSON.parse(line) as OllamaRecord;
      } catch {
        // The parse error quotes the start of the line; a fixed message keeps upstream text out of every error.
        throw new ConnectionClosedError(OLLAMA_BAD_RECORD);
      }
      // Ollama streams an error record when a generation fails part-way; the text so far is not an answer.
      // As a server error, so it is waited for like one; errors.ts reads too little memory from what was said, before the status.
      if (j.error !== undefined) throw failure(OLLAMA_ERROR_RECORD, j, { status: 500 });
      if (!begun) {
        begun = true;
        ctx.onReply?.();
      }
      if (j.message?.content) yield { type: 'delta', text: j.message.content };
      if (j.done) {
        finished = true;
        doneReason = j.done_reason;
        inputTokens = j.prompt_eval_count ?? 0;
        outputTokens = j.eval_count ?? 0;
      }
    };

    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        // A cancel by the caller stays what it is; any other failed read means the connection dropped (undici says `terminated`).
        if (ctx.signal.aborted) throw err;
        throw new ConnectionClosedError(OLLAMA_READ_FAILED);
      }
      const { done, value } = chunk;
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) yield* read(line);
    }
    buffer += decoder.decode();
    yield* read(buffer);
    // The answer is complete only when Ollama sent its final record; a connection that closed early is a failure, not a short answer.
    if (!finished) throw new ConnectionClosedError(STREAM_ENDED_EARLY);
    // Stopped for the room and not for the caller's limit: the next ask of this kind gets twice the context, at most what the limit needs.
    if (doneReason === 'length' && (req.maxTokens < 0 || outputTokens < req.maxTokens)) {
      const whole = req.maxTokens < 0 ? Infinity : stepUp(tokensOf(chars) + req.maxTokens);
      askedSizes.set(model, Math.max(numCtx, Math.min(numCtx * 2, whole)));
    }
    yield { type: 'usage', inputTokens, outputTokens };
    yield { type: 'done', end: ollamaEnd(doneReason) };
  },
};
