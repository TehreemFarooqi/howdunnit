// Classifies an error thrown by the AI SDK (or anything under it) into a category the UI can show.
// It reads status, code and name, and tests the error's texts against fixed patterns.
// Nothing from a message, response body or header is returned, so a provider error cannot carry a key or user text
// into logs or the UI.

import { accountReasonOf, type AccountReason } from '../../../shared/account-reasons';
import { howdunnitSpec } from '../../../shared/provider-specs/howdunnit';

/** A refusal by the Howdunnit account server, with its reason code. Only `account:rate_limited` is temporary (temporary.ts); the others are never retried. */
export type AccountCategory = `account:${AccountReason}`;

export type AgentErrorCategory =
  | AccountCategory
  | 'auth'
  | 'no credit'
  | 'spend limit'
  | 'model'
  | 'too large'
  | 'no memory'
  | 'request refused'
  | 'declined'
  | 'rate limit'
  | 'overloaded'
  | 'network'
  | 'timeout'
  | 'aborted'
  | 'no-tools'
  | 'provider error'
  /** This computer's disk is full: the reply could not be saved. */
  | 'disk full'
  /** A fault of this app's own code: no provider was part of it. */
  | 'app error';

const NETWORK_CODES =
  /^(ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)$/;
const NO_TOOLS = /does not support tools|tools? (are|is) not supported|tool use is not supported/i;
const MAX_LINKS = 6;
/** A provider that is up but cannot take the call now: internal error, bad gateway, unavailable, Anthropic's overloaded. 504 is a timeout. */
const OVERLOADED_STATUS = new Set([500, 502, 503, 529]);

/** What tells one kind of failure: codes, compared whole, and the opening words of the provider's own sentence. */
interface Sign {
  code?: RegExp;
  message?: RegExp;
}

/** The provider's safety rules: OpenAI's codes, `content_filter` from compatible servers, and Claude's notice for a reply it blocked. */
const DECLINED: Sign = {
  code: /^(content_policy_violation|invalid_prompt|content_filter|misalignment_policy_violation)$/,
  message: /^Output blocked by content filtering policy/,
};
/** A key Google does not know: it answers 400, not 401. */
const BAD_KEY: Sign = { code: /^API_KEY_INVALID$/ };
/**
 * A key with no credit left: OpenAI's insufficient_quota and credit_balance_exhausted, Anthropic's credit balance message (a 400) or
 * billing_error, and Google's FAILED_PRECONDITION (no billing, or a country it does not serve). Waiting minutes does not help with any.
 */
const NO_CREDIT: Sign = {
  code: /^(insufficient_quota|credit_balance_exhausted|billing_error|FAILED_PRECONDITION)$/,
  message: /^(Your )?credit balance is too low/,
};
/** A Gemini quota for the day (a 429, where a per-minute one is a plain rate limit), told by the id of the quota. */
const DAY_QUOTA = /PerDay/;
/** A spending limit set with the provider, which holds until it is raised or resets: often a 429, so it must not be waited for. */
const SPEND_LIMIT: Sign = {
  code: /^((organization|project|api_key)_spend_limit_exceeded|organization_usage_limit_exceeded|enforced_spend_limit_reached)$/,
  message: /^You have reached your specified (workspace )?API usage limits/,
};
/** A model this key may not use, or that is not there; the sentence is Claude's notice that a setting of the account is in the way. */
const NO_MODEL: Sign = { code: /^model_not_found$/, message: /^In order to access this model.*data retention enabled/ };
/** Ollama: the model, with a context of the size asked for, does not fit in this computer's memory. */
const NO_MEMORY: Sign = { message: /^model requires more system memory/ };
const TOO_LARGE: Sign = {
  code: /^(context_length_exceeded|exceed_context_size_error)$/,
  message:
    /^(prompt is too long|input length and `max_tokens` exceed context limit|This model's maximum context length is|The input token count .*exceeds the maximum)/,
};

type Loose = {
  status?: unknown;
  statusCode?: unknown;
  code?: unknown;
  errcode?: unknown;
  name?: unknown;
  message?: unknown;
  cause?: unknown;
  lastError?: unknown;
  data?: unknown;
  responseBody?: unknown;
  responseHeaders?: unknown;
  headers?: unknown;
};

function validStatus(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= 599 ? v : undefined;
}

/** The error itself, then where an SDK error hides its cause: lastError (RetryError) and cause. Cycle-safe. */
function chain(err: unknown): Loose[] {
  const out: Loose[] = [];
  const seen = new Set<unknown>();
  const queue: unknown[] = [err];
  while (queue.length > 0 && out.length < MAX_LINKS) {
    const e = queue.shift();
    if (typeof e !== 'object' || e === null || seen.has(e)) continue;
    seen.add(e);
    const l = e as Loose;
    out.push(l);
    queue.push(l.lastError, l.cause);
  }
  return out;
}

/** The HTTP status of the first link that has one. */
function statusOf(links: readonly Loose[]): number | undefined {
  for (const e of links) {
    const status = validStatus(e.status) ?? validStatus(e.statusCode);
    if (status !== undefined) return status;
  }
  return undefined;
}

/**
 * Whether the call failed at the network (no connection, a reset or aborted socket, a lookup or connect that timed out), on the error
 * or what it wraps. Words about a network do not count against a status that reports a failure: a refusal may name a setting or a
 * file so. A connection that breaks under a reply keeps that reply's 200.
 */
export function isNetworkFailure(err: unknown): boolean {
  const links = chain(err);
  const refused = (statusOf(links) ?? 0) >= 400;
  return links.some(
    (e) =>
      NETWORK_CODES.test(String(e.code)) ||
      (!refused &&
        typeof e.message === 'string' &&
        /fetch failed|network|^terminated$|socket hang up|cannot connect to api|other side closed/i.test(e.message)),
  );
}

/**
 * The account server's reason code on the error or what it wraps (RetryError, cause), or null. Only the account provider is the account
 * server: another provider's error body that happens to carry one of the codes is that provider's error, so it gives null.
 */
export function accountReasonInChain(err: unknown, providerId: string): AccountReason | null {
  if (providerId !== howdunnitSpec.id) return null;
  for (const e of chain(err)) {
    const r = accountReasonOf(e);
    if (r) return r;
  }
  return null;
}

/** What a provider's replies say of themselves, in the fields that hold it. Only tested, never returned. */
interface Said {
  codes: string[];
  quotaIds: string[];
  messages: string[];
}

type Body = Record<string, unknown>;

const isBody = (v: unknown): v is Body => typeof v === 'object' && v !== null;

/** The JSON a text holds, alone or after a status (`400 {...}`, as the official clients write it); undefined for any other text. */
function parsed(text: unknown): unknown {
  if (typeof text !== 'string') return undefined;
  const opening = /^\s*(\d{3}\s+)?(?=[[{])/.exec(text);
  if (!opening) return undefined;
  try {
    return JSON.parse(text.slice(opening[0].length));
  } catch {
    return undefined;
  }
}

/**
 * Reads one body, the error inside it, and the reply a gateway passes on in `metadata.raw`. No body is searched as a whole: a server
 * may send back part of the request, and a project's own code can hold any of these words.
 */
function readBody(said: Said, value: unknown, passedOn = false): void {
  const body: unknown = Array.isArray(value) ? value[0] : value;
  if (!isBody(body)) return;
  const response = isBody(body.response) ? body.response : undefined;
  // Some compatible servers give the sentence itself as `error` or `detail`.
  for (const v of [body.error, body.detail]) if (typeof v === 'string') said.messages.push(v);
  for (const part of [body, body.error, response?.error]) {
    if (!isBody(part)) continue;
    const { code, type, status, message, details, metadata } = part;
    for (const v of [code, type, status, (details as Body | undefined)?.error_code])
      if (typeof v === 'string') said.codes.push(v);
    if (typeof message === 'string') said.messages.push(message);
    for (const d of Array.isArray(details) ? (details as unknown[]) : []) {
      if (!isBody(d)) continue;
      if (typeof d.reason === 'string') said.codes.push(d.reason);
      for (const v of Array.isArray(d.violations) ? (d.violations as unknown[]) : [])
        if (isBody(v) && typeof v.quotaId === 'string') said.quotaIds.push(v.quotaId);
    }
    if (!passedOn && isBody(metadata)) readBody(said, parsed(metadata.raw), true);
  }
}

function saidBy(links: readonly Loose[]): Said {
  const said: Said = { codes: [], quotaIds: [], messages: [] };
  for (const e of links) {
    const { data, responseBody, message, error } = e as Loose & { error?: unknown };
    for (const body of [e, data, error, parsed(responseBody), parsed(message)]) readBody(said, body);
  }
  return said;
}

const shows = (said: Said, sign: Sign): boolean =>
  said.codes.some((c) => sign.code?.test(c)) || said.messages.some((m) => sign.message?.test(m));

/** How long the provider asked us to wait (retry-after-ms, or retry-after in seconds or as a date), from the error or what it wraps. Milliseconds only; no header text. */
export function retryAfterMs(err: unknown): number | undefined {
  for (const e of chain(err)) {
    // The AI SDK's APICallError keeps a plain object in responseHeaders; the official client's APIError keeps a Headers in headers.
    const h = e.responseHeaders ?? e.headers;
    if (typeof h !== 'object' || h === null) continue;
    const get = (name: string): string | undefined => {
      const v =
        typeof (h as Headers).get === 'function' ? (h as Headers).get(name) : (h as Record<string, unknown>)[name];
      return typeof v === 'string' || typeof v === 'number' ? String(v).trim() : undefined;
    };
    const ms = get('retry-after-ms');
    if (ms !== undefined && /^\d+(\.\d+)?$/.test(ms)) return Math.round(Number(ms));
    const after = get('retry-after');
    if (after === undefined) continue;
    if (/^\d+(\.\d+)?$/.test(after)) return Math.round(Number(after) * 1000);
    const at = Date.parse(after);
    if (!Number.isNaN(at)) return Math.max(0, at - Date.now());
  }
  return undefined;
}

/** Whether the server said this computer has too little memory for the request. */
export const isOutOfMemory = (err: unknown): boolean => shows(saidBy(chain(err)), NO_MEMORY);

/** A request that could not be built because the key holds a character no header may hold. */
const BAD_HEADER = /invalid header value|to a ByteString/;

/** What JavaScript itself throws for a mistake in a program. */
const PROGRAM_ERRORS = new Set(['TypeError', 'RangeError', 'ReferenceError']);

/**
 * Whether an error is this app's own: a program error or one of the local database, with nothing on it that a provider's
 * call leaves (a status, a reply, an error class of the AI SDK). Asked last, after every reading of a provider's failure:
 * fetch throws a TypeError for a lost connection.
 */
function isOwnFault(links: readonly Loose[]): boolean {
  const fromACall = links.some(
    (e) =>
      String(e.name).startsWith('AI_') ||
      [e.data, e.responseBody, e.responseHeaders, e.headers].some((v) => v !== undefined),
  );
  if (fromACall) return false;
  return PROGRAM_ERRORS.has(String(links[0]?.name)) || links.some((e) => e.code === 'ERR_SQLITE_ERROR');
}

/** `providerId` is the provider the failed call went to: an account refusal is read only from the account provider. */
export function classifyAgentError(
  err: unknown,
  providerId: string,
): { category: AgentErrorCategory; status?: number } {
  const links = chain(err);
  if (links.some((e) => e.name === 'AbortError')) return { category: 'aborted' };
  const status = statusOf(links);
  const said = saidBy(links);
  const withStatus = (category: AgentErrorCategory) => (status === undefined ? { category } : { category, status });
  // Before the 401/403 check: a refusal by the account server must not tell the user to check a key they do not have.
  const reason = accountReasonInChain(err, providerId);
  if (reason) return withStatus(`account:${reason}`);
  // Before the 401/403 check too: one of the safety codes comes as a 403.
  if (links.some((e) => e.name === 'AnswerRefusedError') || shows(said, DECLINED)) return withStatus('declined');
  // Before the status checks: Ollama answers 500 for it.
  if (shows(said, NO_MEMORY)) return withStatus('no memory');
  // The account has no key, no credit of its own and no model the person chose: a refusal of its sign-in is a lost sign-in, and the
  // readings below that blame a key, money or a model are for the other providers only.
  const account = providerId === howdunnitSpec.id;
  // Also before 401/403: OpenAI refuses a model the project may not use with a 403.
  if (!account && shows(said, NO_MODEL)) return withStatus('model');
  if (status === 401 || status === 403) return withStatus(account ? 'account:not_signed_in' : 'auth');
  if (!account) {
    if (shows(said, BAD_KEY)) return withStatus('auth');
    if (status === 402 || shows(said, NO_CREDIT) || said.quotaIds.some((id) => DAY_QUOTA.test(id)))
      return withStatus('no credit');
    if (shows(said, SPEND_LIMIT)) return withStatus('spend limit');
  }
  if (status === 429) return withStatus('rate limit');
  // Claude names an outage inside a stream by type alone: `api_error` is its internal error, which has a status everywhere else.
  if (
    (status !== undefined && OVERLOADED_STATUS.has(status)) ||
    said.codes.includes('overloaded_error') ||
    (status === undefined && said.codes.includes('api_error'))
  )
    return withStatus('overloaded');
  if (status === 408 || status === 504 || links.some((e) => e.name === 'TimeoutError')) return withStatus('timeout');
  // Nothing was sent: the key is what a header may not hold. Before the network check, since the sentence quotes the key.
  if (status === undefined && links.some((e) => typeof e.message === 'string' && BAD_HEADER.test(e.message)))
    return withStatus(account ? 'account:not_signed_in' : 'auth');
  // ENOSPC, or SQLite's SQLITE_FULL (13) from the store the reply is saved in.
  if (links.some((l) => l.code === 'ENOSPC' || (typeof l.errcode === 'number' && (l.errcode & 0xff) === 13)))
    return withStatus('disk full');
  if (isNetworkFailure(err)) return withStatus('network');
  // After the status checks, and never for a 5xx: a rate limit or outage that mentions tools is not a model without tools.
  if (
    !account &&
    (status === undefined || status < 500) &&
    links.some((e) => typeof e.message === 'string' && NO_TOOLS.test(e.message))
  ) {
    return withStatus('no-tools');
  }
  if (!account && status === 404) return withStatus('model');
  if (status === 413 || shows(said, TOO_LARGE)) return withStatus('too large');
  if (status !== undefined && status >= 400 && status < 500) return withStatus('request refused');
  return withStatus(status === undefined && isOwnFault(links) ? 'app error' : 'provider error');
}

/** A stream that ended with no text. The answer runner tells it from other failures with `instanceof`. */
export class EmptyAnswerError extends Error {
  override name = 'EmptyAnswerError';
}
