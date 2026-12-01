import type Anthropic from '@anthropic-ai/sdk';
import { UNTRUSTED_NOTE } from '../../../shared/evidence';
import { anthropicSpec } from '../../../shared/provider-specs/anthropic';
import type { LlmEvent, LlmRequest, ModelInfo, SourceDocument, StreamEnd, VerifyResult } from '../../../shared/types';
import { HOSTS, apiUrl } from './hosts';
import { totalInputTokens } from './prices';
import {
  ConnectionClosedError,
  STREAM_ENDED_EARLY,
  staticModels,
  type LlmProvider,
  type ProviderContext,
} from './provider';
import { logListFailure, logListStatus, verifyByGet } from './verify-http';

const STATIC_MODELS: ModelInfo[] = staticModels('anthropic', [
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (fastest)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (default)' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (deepest, slowest)' },
]);

/**
 * The host is fixed: ANTHROPIC_BASE_URL in the environment must not redirect the key. Logging is off, whatever ANTHROPIC_LOG says:
 * the SDK's stream parser logs the raw event data of a malformed event, which is answer text.
 * The SDK is loaded here, on first use, so the app does not pay for it at startup.
 */
export async function createAnthropicClient(apiKey: string, opts?: { maxRetries?: number }): Promise<Anthropic> {
  const { default: Sdk } = await import('@anthropic-ai/sdk');
  return new Sdk({
    apiKey,
    baseURL: HOSTS.anthropic,
    logLevel: 'off',
    ...(opts?.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
  });
}

/** Live answers need speed: turn thinking off where the model allows it. */
export function thinkingFor(model: string): { type: 'disabled' } | { type: 'between_tools' } | undefined {
  if (model.startsWith('claude-haiku-5')) return { type: 'disabled' };
  // Sonnet 5.5 rejects 'disabled'; 'between_tools' means no thinking when there are no tools.
  if (model.startsWith('claude-sonnet-5-5')) return { type: 'between_tools' };
  // Opus 5.5 cannot turn thinking off; older models only think when asked.
  return undefined;
}

/** The cache mark of a block: the default lifetime, or the one the request asks for. */
function cacheControl(ttl?: '1h'): { type: 'ephemeral'; ttl?: '1h' } {
  return ttl ? { type: 'ephemeral', ttl } : { type: 'ephemeral' };
}

/** One citation-enabled document per source document, with one content block per evidence block. */
export function toDocumentBlock(d: SourceDocument, ttl?: '1h'): Anthropic.DocumentBlockParam {
  return {
    type: 'document',
    title: d.title,
    context: UNTRUSTED_NOTE,
    citations: { enabled: true },
    ...(d.cacheable ? { cache_control: cacheControl(ttl) } : {}),
    source: { type: 'content', content: d.blocks.map((b) => ({ type: 'text' as const, text: b.text })) },
  };
}

/** The documents go into the last user message, before its text (the question). */
export function toMessages(req: LlmRequest): Anthropic.MessageParam[] {
  const docs = req.documents ?? [];
  if (docs.length === 0) return req.messages;
  let last = -1;
  req.messages.forEach((m, i) => {
    if (m.role === 'user') last = i;
  });
  if (last < 0) throw new Error('Source documents were given but there is no user message to attach them to.');
  return req.messages.map((m, i): Anthropic.MessageParam =>
    i === last
      ? {
          role: 'user',
          content: [...docs.map((d) => toDocumentBlock(d, req.cacheTtl)), { type: 'text', text: m.content }],
        }
      : m,
  );
}

interface ContentBlockCitation {
  type: string;
  document_index?: number;
  start_block_index?: number;
  end_block_index?: number;
}

/** Block ids a `content_block_location` citation points at (end index is exclusive). Anything else, or out of range, is nothing. */
export function citationBlockIds(docs: SourceDocument[], c: ContentBlockCitation): string[] {
  if (c.type !== 'content_block_location') return [];
  if (c.document_index === undefined || c.start_block_index === undefined || c.end_block_index === undefined) return [];
  const doc = docs[c.document_index];
  if (!doc) return [];
  return doc.blocks
    .slice(Math.max(0, c.start_block_index), Math.min(doc.blocks.length, c.end_block_index))
    .map((b) => b.id);
}

/** Models that take `output_config.effort`; Haiku is left out because thinking is already off there. */
const supportsEffort = (model: string): boolean =>
  model.startsWith('claude-sonnet-5') || model.startsWith('claude-opus-5');

/** Pure request mapping. Claude 5.x rejects non-default temperature, so it is never sent. */
export function toAnthropicParams(req: LlmRequest) {
  const thinking = thinkingFor(req.model);
  return {
    model: req.model,
    max_tokens: req.maxTokens,
    ...(thinking ? { thinking } : {}),
    ...(req.effort && supportsEffort(req.model) ? { output_config: { effort: req.effort } } : {}),
    system: req.system.map((b) => ({
      type: 'text' as const,
      text: b.text,
      ...(b.cacheable ? { cache_control: cacheControl(req.cacheTtl) } : {}),
    })),
    messages: toMessages(req),
    stream: true as const,
  };
}

/**
 * How an Anthropic answer ended, from the `stop_reason` of its final message delta. A normal end is `end_turn` or `stop_sequence`; the
 * token limits (`max_tokens`, `model_context_window_exceeded`) are `length`; `refusal` is `refused`. Anything else, or a missing reason,
 * is not a normal end of a plain text answer (`tool_use` and `pause_turn` cannot happen without tools), so it is `length`: kept, marked cut short.
 */
export function anthropicEnd(stopReason: string | null | undefined): StreamEnd {
  if (stopReason === 'end_turn' || stopReason === 'stop_sequence') return 'complete';
  if (stopReason === 'refusal') return 'refused';
  return 'length';
}

export const anthropicProvider: LlmProvider<typeof anthropicSpec.id> = {
  id: anthropicSpec.id,
  displayName: anthropicSpec.displayName,
  needsApiKey: true,
  capabilities: {
    nativeCitations: true,
    promptCaching: true,
    streaming: true,
    toolUse: true,
    strictTools: true,
    cachedAgentSteps: true,
    storeOptOut: false,
  },

  async listModels(ctx) {
    if (!ctx.apiKey) return STATIC_MODELS;
    try {
      const res = await fetch(apiUrl('anthropic', '/models?limit=50'), {
        headers: { 'x-api-key': ctx.apiKey, 'anthropic-version': '2023-06-01' },
      });
      if (!res.ok) {
        logListStatus(anthropicSpec.id, res.status);
        return STATIC_MODELS;
      }
      const body = (await res.json()) as { data: { id: string; display_name?: string }[] };
      return body.data.map((m) => ({ id: m.id, label: m.display_name }));
    } catch (err) {
      logListFailure(anthropicSpec.id, err);
      return STATIC_MODELS;
    }
  },

  async verify(ctx): Promise<VerifyResult> {
    return verifyByGet({
      url: apiUrl('anthropic', '/models?limit=1'),
      headers: { 'x-api-key': ctx.apiKey ?? '', 'anthropic-version': '2023-06-01' },
      hasKey: !!ctx.apiKey,
    });
  },

  async *stream(req: LlmRequest, ctx: ProviderContext): AsyncIterable<LlmEvent> {
    const client = await createAnthropicClient(ctx.apiKey ?? '', { maxRetries: ctx.maxRetries });
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let finished = false;
    let stopReason: string | null | undefined;

    const stream = await client.messages.create(toAnthropicParams(req), { signal: ctx.signal });

    for await (const event of stream) {
      if (event.type === 'message_start') {
        const u = event.message.usage;
        cacheReadTokens = u.cache_read_input_tokens ?? 0;
        cacheWriteTokens = u.cache_creation_input_tokens ?? 0;
        // Anthropic reports uncached input separately; estimateCost expects the total prompt size.
        inputTokens = totalInputTokens(u.input_tokens, cacheReadTokens, cacheWriteTokens);
      } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        yield { type: 'delta', text: event.delta.text };
      } else if (event.type === 'content_block_delta' && event.delta.type === 'citations_delta') {
        const blockIds = citationBlockIds(req.documents ?? [], event.delta.citation);
        if (blockIds.length > 0) yield { type: 'citation', blockIds };
      } else if (event.type === 'message_delta') {
        outputTokens = event.usage.output_tokens;
        stopReason = event.delta?.stop_reason ?? stopReason;
      } else if (event.type === 'message_stop') {
        finished = true;
      }
    }
    // The SDK ends iteration normally when the connection drops, so only the end event shows the answer is whole.
    if (!finished) throw new ConnectionClosedError(STREAM_ENDED_EARLY);
    yield { type: 'usage', inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens };
    yield { type: 'done', end: anthropicEnd(stopReason) };
  },
};
