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
  | 'request refused'
  | 'declined'
  | 'rate limit'
  | 'overloaded'
  | 'network'
  | 'timeout'
  | 'aborted'
  | 'no-tools'
  | 'provider error';

const NETWORK_CODES =
  /^(ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)$/;
const NO_TOOLS = /does not support tools|tools? (are|is) not supported|tool use is not supported/i;
const MAX_LINKS = 6;
/** A provider that is up but cannot take the call now: internal error, bad gateway, unavailable, Anthropic's overloaded. 504 is a timeout. */
const OVERLOADED_STATUS = new Set([500, 502, 503, 529]);
const OVERLOADED_TYPE = /overloaded_error/;
/** The provider's safety rules, by the codes that name them: OpenAI's, and `content_filter` from compatible servers. */
const DECLINED = /content_policy_violation|invalid_prompt|content_filter|misalignment_policy_violation/;
/** A key Google does not know: it answers 400, not 401. */
const BAD_KEY = /API_KEY_INVALID/;
/**
 * A key with no credit left, or a quota used up for the day: OpenAI's insufficient_quota and credit_balance_exhausted, Anthropic's
 * credit balance message (a 400) or billing_error, a Gemini quota whose id is per day (a 429, where a per-minute one is a plain rate
 * limit), and Google's FAILED_PRECONDITION (no billing, or a country it does not serve). Waiting minutes does not help with any.
 */
const NO_CREDIT =
  /insufficient_quota|credit_balance_exhausted|credit balance is too low|billing_error|PerDay|FAILED_PRECONDITION/;
/** A spending limit set with the provider, which holds until it is raised or resets: often a 429, so it must not be waited for. */
const SPEND_LIMIT =
  /(organization|project|api_key)_spend_limit_exceeded|organization_usage_limit_exceeded|enforced_spend_limit_reached|reached your specified API usage limits/;
/** A model this key may not use, or that is not there; the last is Claude's notice that a setting of the account is in the way. */
const NO_MODEL = /model_not_found|data retention enabled/;
const TOO_LARGE = /context_length_exceeded|prompt is too long/;

type Loose = {
  status?: unknown;
  statusCode?: unknown;
  code?: unknown;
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

/** Whether the call failed at the network (no connection, a reset or aborted socket, a lookup or connect that timed out), on the error or what it wraps. */
export function isNetworkFailure(err: unknown): boolean {
  return chain(err).some(
    (e) =>
      NETWORK_CODES.test(String(e.code)) ||
      (typeof e.message === 'string' &&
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

/** True when the error carries Anthropic's overloaded_error type (parsed body or raw body). Only tested, never returned. */
function overloadedType(e: Loose): boolean {
  const data = e.data as { type?: unknown; error?: { type?: unknown } } | null | undefined;
  if (
    typeof data === 'object' &&
    data !== null &&
    (data.type === 'overloaded_error' || data.error?.type === 'overloaded_error')
  )
    return true;
  return typeof e.responseBody === 'string' && OVERLOADED_TYPE.test(e.responseBody);
}

/** True when a code, type, message or body on any link matches. Only tested, never returned. */
function says(links: readonly Loose[], pattern: RegExp): boolean {
  return links.some((e) => {
    const t = e as Loose & { type?: unknown; error?: unknown };
    const texts = [t.code, t.type, t.message, t.responseBody];
    for (const v of [t.data, t.error]) if (typeof v === 'object' && v !== null) texts.push(JSON.stringify(v));
    return texts.some((v) => typeof v === 'string' && pattern.test(v));
  });
}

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

/** `providerId` is the provider the failed call went to: an account refusal is read only from the account provider. */
export function classifyAgentError(
  err: unknown,
  providerId: string,
): { category: AgentErrorCategory; status?: number } {
  const links = chain(err);
  if (links.some((e) => e.name === 'AbortError')) return { category: 'aborted' };
  let status: number | undefined;
  for (const e of links) {
    status = validStatus(e.status) ?? validStatus(e.statusCode);
    if (status !== undefined) break;
  }
  const withStatus = (category: AgentErrorCategory) => (status === undefined ? { category } : { category, status });
  // Before the 401/403 check: a refusal by the account server must not tell the user to check a key they do not have.
  const reason = accountReasonInChain(err, providerId);
  if (reason) return withStatus(`account:${reason}`);
  // Before the 401/403 check too: one of the safety codes comes as a 403.
  if (links.some((e) => e.name === 'AnswerRefusedError') || says(links, DECLINED)) return withStatus('declined');
  // The account has no key, no credit of its own and no model the person chose: a refusal of its sign-in is a lost sign-in, and the
  // readings below that blame a key, money or a model are for the other providers only.
  const account = providerId === howdunnitSpec.id;
  if (status === 401 || status === 403) return withStatus(account ? 'account:not_signed_in' : 'auth');
  if (!account) {
    if (says(links, BAD_KEY)) return withStatus('auth');
    if (status === 402 || says(links, NO_CREDIT)) return withStatus('no credit');
    if (says(links, SPEND_LIMIT)) return withStatus('spend limit');
  }
  if (status === 429) return withStatus('rate limit');
  if ((status !== undefined && OVERLOADED_STATUS.has(status)) || links.some(overloadedType))
    return withStatus('overloaded');
  if (status === 408 || status === 504 || links.some((e) => e.name === 'TimeoutError')) return withStatus('timeout');
  if (isNetworkFailure(err)) return withStatus('network');
  // After the status checks, and never for a 5xx: a rate limit or outage that mentions tools is not a model without tools.
  if (
    !account &&
    (status === undefined || status < 500) &&
    links.some((e) => typeof e.message === 'string' && NO_TOOLS.test(e.message))
  ) {
    return withStatus('no-tools');
  }
  if (!account && (status === 404 || says(links, NO_MODEL))) return withStatus('model');
  if (status === 413 || says(links, TOO_LARGE)) return withStatus('too large');
  if (status !== undefined && status >= 400 && status < 500) return withStatus('request refused');
  return withStatus('provider error');
}

/** A stream that ended with no text. The answer runner tells it from other failures with `instanceof`. */
export class EmptyAnswerError extends Error {
  override name = 'EmptyAnswerError';
}
