// Why the Howdunnit account server refused a request. The server answers in Anthropic's error shape with its own `type`
// (the code below) and a status the SDKs do not retry. Code decides what the app does; the sentences are only what the person reads.

export const ACCOUNT_REASONS = [
  'not_signed_in',
  'account_pending',
  'account_stopped',
  'hosted_paused',
  'allowance_used',
  'rate_limited',
  'model_not_allowed',
  'request_not_allowed',
] as const;

export type AccountReason = (typeof ACCOUNT_REASONS)[number];

const isReason = (v: unknown): v is AccountReason =>
  typeof v === 'string' && (ACCOUNT_REASONS as readonly string[]).includes(v);

/** `x.error.type` of a value that may be anything, or undefined. Reads one fixed path and nothing else. */
function typeAt(v: unknown): unknown {
  if (typeof v !== 'object' || v === null) return undefined;
  const inner = (v as { error?: unknown }).error;
  if (typeof inner !== 'object' || inner === null) return undefined;
  return (inner as { type?: unknown }).type;
}

/**
 * The server's reason code on an error, or null. Each SDK keeps the parsed response body in its own place: the Anthropic SDK's
 * `APIError.error` is the body, so the code is at `error.error.type`; the AI SDK's `APICallError` has the parsed body in `data` and the
 * text in `responseBody`. Only a code from the list counts (Anthropic's own `overloaded_error` and the like give null), and nothing
 * else of the error is read, so provider text never travels with the result.
 */
export function accountReasonOf(err: unknown): AccountReason | null {
  if (typeof err !== 'object' || err === null) return null;
  const e = err as { error?: unknown; data?: unknown; responseBody?: unknown };
  // The native SDK keeps the body in `error` ({ type: 'error', error: { type } }): the code is one level further down.
  const native = typeAt(e.error);
  if (isReason(native)) return native;
  const parsed = typeAt(e.data);
  if (isReason(parsed)) return parsed;
  if (typeof e.responseBody === 'string') {
    try {
      const fromText = typeAt(JSON.parse(e.responseBody));
      if (isReason(fromText)) return fromText;
    } catch {
      // A body that is not JSON carries no code.
    }
  }
  return null;
}

/**
 * One sentence per reason, for the notes build and the answer. Each names only controls that exist in the app today (Settings);
 * which one is shown is decided by the code, never by comparing a sentence.
 */
export const ACCOUNT_SENTENCES: Record<AccountReason, string> = {
  not_signed_in: 'You are not signed in to your Howdunnit account. Sign in again in Settings.',
  account_pending: 'Your Howdunnit account is not active yet.',
  account_stopped: 'Your Howdunnit account has been stopped.',
  hosted_paused: 'Answers through the Howdunnit account are paused for now. Try again later.',
  allowance_used: 'The allowance of your Howdunnit account for this month is used up. It starts again next month.',
  rate_limited: 'Too many requests in one minute through your Howdunnit account. Wait a moment, then try again.',
  model_not_allowed: 'The Howdunnit account does not serve the chosen model. Choose another model in Settings.',
  request_not_allowed: 'The Howdunnit server did not accept this request.',
};
