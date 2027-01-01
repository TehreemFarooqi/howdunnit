import { FLAVOUR } from '../../../shared/flavour';
import { renderDocumentsAsText } from '../../../shared/evidence';
import type { ChatMessage, LlmEvent, LlmRequest, ModelInfo, VerifyResult } from '../../../shared/types';
import { hostedSpec, type CloudProviderId } from '../../../shared/providers';

/**
 * A response stream that stopped before its provider finished it: the connection closed early or the read of it failed. The message is
 * written by the adapter and carries no upstream text. The answer runner classifies it as a network failure.
 */
export class ConnectionClosedError extends Error {
  override name = 'ConnectionClosedError';
}

/**
 * The message of a ConnectionClosedError for a response that ended without its provider's end event (Anthropic `message_stop`, an
 * OpenAI-style `finish_reason`, Ollama's `done` record). The SDKs end iteration normally on EOF, so without this check half an answer
 * would pass as a whole one.
 */
export const STREAM_ENDED_EARLY = 'The provider ended the answer before its final event';

/**
 * The provider ended an answer by declining or filtering it (`StreamEnd` `refused`). The answer runner classifies it as a refusal, not a
 * network failure, and never keeps the text that came before it. The message carries no upstream text.
 */
export class AnswerRefusedError extends Error {
  override name = 'AnswerRefusedError';
}

/** Per-call context a provider needs beyond the request itself. */
export interface ProviderContext {
  apiKey: string | null;
  /** Base endpoint for self-hosted providers (ollama, openai-compatible). */
  baseURL?: string;
  /** Eval tools set 0 so each guarded call bills at most once; unset keeps the SDK default. */
  maxRetries?: number;
  signal: AbortSignal;
  /** Called when the reply begins. Only Ollama's client calls it: the other providers' preparation calls go through the AI SDK. */
  onReply?: () => void;
  /** The account run the call belongs to. Only the account provider sends it. */
  run?: RunTag;
}

export type RunKind = 'preparation' | 'catch_up' | 'meeting' | 'typed';

/** Names a run to the account server: its kind, its number and the project's number with the account. */
export interface RunTag {
  kind: RunKind;
  id: string;
  project: string;
}

/** The header that names a run to the account server. The GitHub build has no account, so its bundle does not carry the name. */
export const runHeaders = (run: RunTag): Record<string, string> =>
  FLAVOUR === 'store' ? { 'x-howdunnit-run': `${run.kind}:${run.id}:${run.project}` } : {};

/** What a provider can do. The answer pipeline adapts to these flags; no provider fakes a feature. */
export interface ProviderCapabilities {
  /** The API returns citation blocks that map to the supplied source documents. */
  nativeCitations: boolean;
  /** Prompt caching of `cacheable` system blocks. */
  promptCaching: boolean;
  streaming: boolean;
  /**
   * The provider can run the agent loop with tools. 'per-model' when it depends on the model (ollama, compatible endpoints).
   * Informational today: nothing gates on it, and preparing a project uses no tool calls.
   */
  toolUse: boolean | 'per-model';
  /** The agent loop may declare strict tool schemas. */
  strictTools: boolean;
  /**
   * The agent loop marks its steps for prompt caching. Only the Anthropic SDK reads those marks; true on another vendor has no effect.
   */
  cachedAgentSteps: boolean;
  /**
   * The provider keeps requests unless told not to; notes builds ask it not to. Only OpenAI's `store` option is affected; true on
   * another vendor has no effect.
   */
  storeOptOut: boolean;
  /** How many characters of project text one preparation request may carry. Unstated is read as the least of the providers'. */
  promptChars?: number;
}

/** A vendor. `Id` is its provider id, so the registry can require one vendor under each id. */
export interface LlmProvider<Id extends string = string> {
  readonly id: Id;
  readonly displayName: string;
  readonly needsApiKey: boolean;
  readonly capabilities: ProviderCapabilities;
  /** Models for the settings dropdown. May hit the network; callers cache. */
  listModels(ctx: Omit<ProviderContext, 'signal'>): Promise<ModelInfo[]>;
  /** Cheap key/connectivity check for the settings "Test" button. */
  verify(ctx: Omit<ProviderContext, 'signal'>): Promise<VerifyResult>;
  stream(req: LlmRequest, ctx: ProviderContext): AsyncIterable<LlmEvent>;
}

export function joinSystem(req: LlmRequest): string {
  return req.system.map((b) => b.text).join('\n\n');
}

/**
 * For providers without native citations: the evidence goes into the last user message as fenced text with
 * `[S#]` labels, ahead of the question. The app reads the labels back and keeps only the ones it supplied.
 */
export function messagesWithEvidence(req: LlmRequest): ChatMessage[] {
  const evidence = renderDocumentsAsText(req.documents ?? []);
  if (!evidence) return req.messages;
  const last = req.messages.length - 1;
  if (last < 0 || req.messages[last].role !== 'user') {
    throw new Error('Source documents were given but there is no user message to attach them to.');
  }
  return req.messages.map((m, i) =>
    i === last
      ? {
          ...m,
          content: `${evidence}

${m.content}`,
        }
      : m,
  );
}

/**
 * The model list shown before a provider can be asked for its own: the labelled models in display order, then any
 * model the spec names for a role that has no label, so the pinned models are always on it.
 */
export function staticModels(id: CloudProviderId, labelled: ModelInfo[]): ModelInfo[] {
  const have = new Set(labelled.map((m) => m.id));
  const unlabelled = [...new Set(Object.values(hostedSpec(id).models))]
    .filter((m) => !have.has(m))
    .map((m) => ({ id: m }));
  return [...labelled, ...unlabelled];
}
