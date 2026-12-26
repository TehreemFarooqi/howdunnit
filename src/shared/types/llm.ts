// The language-model request and its events, and the lists of providers.

export interface SystemBlock {
  text: string;
  /** Maps to Anthropic prompt caching; ignored by providers without it. */
  cacheable?: boolean;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** One citable piece of evidence: a line range of a file, or one snippet of a Claude Code session. */
export interface SourceBlock {
  /** `S1`, `S2`, ... unique within one request. The only handle a reference can be looked up by. */
  id: string;
  text: string;
}

/** A file (kind 'code'), a Claude Code session (kind 'history') or a project note (kind 'note'), split into blocks. */
export interface SourceDocument {
  id: string;
  kind: 'code' | 'history' | 'note';
  title: string;
  blocks: SourceBlock[];
  /** Providers with prompt caching mark the request up to and including this document as a cache breakpoint. */
  cacheable?: boolean;
}

export interface LlmRequest {
  system: SystemBlock[];
  messages: ChatMessage[];
  /** Evidence for the last user message. Providers with native citations send it as documents; the others render it as fenced, labelled text. */
  documents?: SourceDocument[];
  model: string;
  maxTokens: number;
  /** How long a provider with prompt caching keeps the cached part. Set on meeting answers and on the request that loads the cache at meeting start, so both mark the same lifetime. Absent means the provider's default. */
  cacheTtl?: '1h';
  /** Set on answers made from a meeting (heard questions): ask the provider for the low effort level, so the first word is not held back by reasoning. Anthropic models that support it send it; other providers ignore it. Typed questions leave it unset. */
  effort?: 'low';
  /**
   * What the call is for, when it is not an answer. The fake provider of the end-to-end tests tells the meeting question call by it;
   * Ollama keeps the context size of preparing apart from the size of questions.
   */
  purpose?: 'question-call' | 'preparation';
}

/**
 * How a response stream ended, the same for every provider. `complete` is a normal end. `length` is an answer cut short: the token limit,
 * or any end that is not clearly a normal one (the text is kept, marked as cut short). `refused` is the provider declining or filtering
 * the answer: the text so far is not an answer.
 */
export type StreamEnd = 'complete' | 'length' | 'refused';

export type LlmEvent =
  | { type: 'delta'; text: string }
  /** Block ids (from `LlmRequest.documents`) the model cited for the text just streamed. Native-citation providers only. */
  | { type: 'citation'; blockIds: string[] }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }
  /** The last event of a stream that ended on the provider's end event, with how it ended. */
  | { type: 'done'; end: StreamEnd };

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** Estimated USD for this call; null when the model isn't in the price table. */
  estimatedCost: number | null;
}

export interface ModelInfo {
  id: string;
  label?: string;
}

export interface ProviderInfo {
  id: string;
  displayName: string;
  needsApiKey: boolean;
}

/** A speech provider in the list; `name` is how a sentence names the vendor. */
export interface SttProviderInfo extends ProviderInfo {
  name: string;
}

export interface VerifyResult {
  ok: boolean;
  message?: string;
}
