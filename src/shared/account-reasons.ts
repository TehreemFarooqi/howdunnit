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

/** The reason code in a refusal body the server sent (`{ type: 'error', error: { type } }`), or null. Only a code from the list counts. */
export function accountReasonOfBody(body: unknown): AccountReason | null {
  const t = typeAt(body);
  return isReason(t) ? t : null;
}

/** The reason code in a refused response, or null: the body is read as JSON and nothing else of it is kept. */
export async function accountReasonOfResponse(res: Response): Promise<AccountReason | null> {
  try {
    return accountReasonOfBody(await res.json());
  } catch {
    return null;
  }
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
 * A refusal the app itself makes for the account server, before any request, in the shape of the server's own: the code sits where the
 * AI SDK keeps the parsed body (`data`), the place `accountReasonOf` reads, so the notes build, the answer and every classifier see one
 * kind of refusal whichever side made it. The message is a constant and says nothing the code does not.
 */
export class AccountRefusal extends Error {
  readonly data: { type: 'error'; error: { type: AccountReason } };
  constructor(reason: AccountReason) {
    super(`Howdunnit account: ${reason}`);
    this.name = 'AccountRefusal';
    this.data = { type: 'error', error: { type: reason } };
  }
}

/**
 * One sentence per reason, for the notes build and the answer. Each names only controls that exist in the app today (Settings);
 * which one is shown is decided by the code, never by comparing a sentence.
 */
export const ACCOUNT_SENTENCES: Record<AccountReason, string> = {
  // Says only what is true wherever it appears (an answer, a notes build, the prepare sheet); the banner next to it has the Sign in button.
  not_signed_in: "You're signed out of Howdunnit.",
  // Until billing exists a pending account is told what a pause is told: nothing it can fix, and nothing about being "not open yet".
  account_pending: "Howdunnit couldn't answer just now. Try again in a moment.",
  account_stopped: 'Your Howdunnit account has been stopped.',
  hosted_paused: 'Answers through the Howdunnit account are paused for now. Try again later.',
  allowance_used: 'The allowance of your Howdunnit account for this month is used up. It starts again next month.',
  rate_limited: 'Too many requests in one minute through your Howdunnit account. Wait a moment, then try again.',
  model_not_allowed: 'The Howdunnit account does not serve the model this request asked for.',
  request_not_allowed: 'The Howdunnit server did not accept this request.',
};

/** What an answer says when the account server cannot be reached at all (no refusal, no code): decided by the error's kind, not its text. */
export const ACCOUNT_UNREACHABLE_SENTENCE = "Howdunnit can't be reached. Check your connection, then ask again.";
