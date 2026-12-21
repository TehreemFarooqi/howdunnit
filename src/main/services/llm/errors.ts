// Classifies an error thrown by the AI SDK (or anything under it) into a category the UI can show.
// It reads status, code and name, and tests a message against fixed patterns (network, no tool support).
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
/**
 * A key with no credit left, or a quota used up for the day: OpenAI's insufficient_quota (a 429), Anthropic's credit balance message
 * (a 400) or billing_error, and a Gemini quota whose id is per day (also a 429, where a per-minute one is a plain rate limit).
 * Waiting minutes does not help with any of them.
 */
const NO_CREDIT = /insufficient_quota|credit balance is too low|billing_error|PerDay/;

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

/** True when any link of the error says the key is out of credit or a daily quota is used up. Only tested, never returned. */
export function noCredit(err: unknown): boolean {
  return chain(err).some((e) => {
    if (validStatus(e.status) === 402 || validStatus(e.statusCode) === 402) return true;
    const t = e as Loose & { type?: unknown; error?: unknown };
    const texts = [t.code, t.type, t.message, t.responseBody];
    for (const v of [t.data, t.error]) if (typeof v === 'object' && v !== null) texts.push(JSON.stringify(v));
    return texts.some((v) => typeof v === 'string' && NO_CREDIT.test(v));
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
  // The account has no key, no credit of its own and no model the person chose: a refusal of its sign-in is a lost sign-in, and the
  // readings below that blame a key or a model are for the other providers only.
  const account = providerId === howdunnitSpec.id;
  if (status === 401 || status === 403) return withStatus(account ? 'account:not_signed_in' : 'auth');
  if (!account && noCredit(err)) return withStatus('no credit');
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
  return withStatus('provider error');
}

/** A stream that ended with no text. The answer runner tells it from other failures with `instanceof`. */
export class EmptyAnswerError extends Error {
  override name = 'EmptyAnswerError';
}
