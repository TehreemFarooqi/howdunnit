// Why the Howdunnit account server refused a request. The server answers in Anthropic's error shape with its own `type`
// (the code below) and a status. Code decides what the app does; the sentences are only what the person reads.

export const ACCOUNT_REASONS = [
  'not_signed_in',
  'account_pending',
  'account_stopped',
  'hosted_paused',
  'allowance_used',
  'answers_used',
  'typed_used',
  'project_work_used',
  'history_waits',
  'projects_used',
  'meeting_elsewhere',
  'rate_limited',
  'model_not_allowed',
  'request_not_allowed',
] as const;

export type AccountReason = (typeof ACCOUNT_REASONS)[number];

/** What a person reads when the account failed in a way the server gave no code for, or the account has nothing more to say: nothing they can fix, so only to try again. */
export const ACCOUNT_TRY_AGAIN_SENTENCE = "Howdunnit couldn't answer just now. Try again in a moment.";

const isReason = (v: unknown): v is AccountReason =>
  typeof v === 'string' && (ACCOUNT_REASONS as readonly string[]).includes(v);

/** The code in a refusal body (`{ type: 'error', error: { type } }`) when it is one of `codes`, or null. One reader for every list of codes. */
function codeOfBody<T extends string>(body: unknown, codes: readonly T[]): T | null {
  const t = typeAt(body);
  return typeof t === 'string' && (codes as readonly string[]).includes(t) ? (t as T) : null;
}

/** `x.error.type` of a value that may be anything, or undefined. Reads one fixed path and nothing else. */
function typeAt(v: unknown): unknown {
  if (typeof v !== 'object' || v === null) return undefined;
  const inner = (v as { error?: unknown }).error;
  if (typeof inner !== 'object' || inner === null) return undefined;
  return (inner as { type?: unknown }).type;
}

/** The reason code in a refusal body the server sent (`{ type: 'error', error: { type } }`), or null. Only a code from the list counts. */
export function accountReasonOfBody(body: unknown): AccountReason | null {
  return codeOfBody(body, ACCOUNT_REASONS);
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

/** The sentence for what of the month is used up; `day` is when the next month starts, or null when that is not known. */
const usedUpSentence = (
  what: 'hours' | 'answers' | 'typed questions',
  day: string | null,
  listening: boolean,
): string =>
  `The ${what} of your Howdunnit account are used up${day === null ? '' : ` until your next month starts on ${day}`}${
    listening ? ", so Howdunnit can't listen" : ''
  }; see your account page at howdunnit.com.`;

/** The account has one live meeting: a newer one ends the older, in these words wherever it is told. */
const ELSEWHERE_SENTENCE = 'Another meeting was started with your Howdunnit account, so this one has ended.';

/**
 * One sentence per reason, for the notes build and the answer. Each names only controls that exist in the app today (Settings);
 * which one is shown is decided by the code, never by comparing a sentence.
 */
export const ACCOUNT_SENTENCES: Record<AccountReason, string> = {
  // Says only what is true wherever it appears (an answer, a notes build, the prepare sheet); the banner next to it has the Sign in button.
  not_signed_in: "You're signed out of Howdunnit.",
  // Until billing exists a pending account is told what a pause is told: nothing it can fix, and nothing about being "not open yet".
  account_pending: ACCOUNT_TRY_AGAIN_SENTENCE,
  account_stopped: 'Your Howdunnit account has been stopped.',
  hosted_paused: 'Answers are paused for now. Try again later.',
  allowance_used: usedUpSentence('hours', null, false),
  answers_used: usedUpSentence('answers', null, false),
  typed_used: usedUpSentence('typed questions', null, false),
  project_work_used:
    'Your Howdunnit account has no project preparation left for now; see your account page at howdunnit.com, and press Continue preparing once there is some.',
  history_waits: 'Your Howdunnit account reads no more history for now; press Catch up on changes later.',
  // For a new project with every place taken, and for an older one's place: the account can hold more projects than places.
  projects_used:
    'Your Howdunnit account has no project place for this project, because the projects prepared first keep the places. To make room, open the Project menu on one of their cards and choose Remove project, or free a place on your account page at howdunnit.com.',
  meeting_elsewhere: ELSEWHERE_SENTENCE,
  rate_limited: 'Too many requests. Wait a minute, then try again.',
  model_not_allowed: 'The Howdunnit account does not serve the model this request asked for.',
  request_not_allowed: 'Howdunnit did not accept this request.',
};

/** The reason of an error category `account:<code>`, or null for any other category. */
export function accountReasonOfCategory(category: string | null | undefined): AccountReason | null {
  const code = category?.startsWith('account:') ? category.slice('account:'.length) : undefined;
  return ACCOUNT_REASONS.find((r) => r === code) ?? null;
}

/** The day a date falls on in UTC, as the server states it, such as "1 March". */
export const dayOf = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });

/** The sentences that name the day the account starts again, for the reasons that pass on that day. */
const DATED_SENTENCES: Partial<Record<AccountReason, (day: string) => string>> = {
  allowance_used: (day) => usedUpSentence('hours', day, false),
  answers_used: (day) => usedUpSentence('answers', day, false),
  typed_used: (day) => usedUpSentence('typed questions', day, false),
  project_work_used: (day) =>
    `Your Howdunnit account has no project preparation left until your next month starts on ${day}; press Continue preparing once it has started.`,
  history_waits: (day) =>
    `Your Howdunnit account reads no more history until your next month starts on ${day}; once it has started, press Catch up on changes.`,
};

/** The sentence for a reason; `resetsAt` is when the account starts again, or null when that is not known. */
export const accountSentence = (reason: AccountReason, resetsAt: string | null): string =>
  (resetsAt !== null ? DATED_SENTENCES[reason]?.(dayOf(resetsAt)) : undefined) ?? ACCOUNT_SENTENCES[reason];

/** What an answer says when the account server cannot be reached at all (no refusal, no code): decided by the error's kind, not its text. */
export const ACCOUNT_UNREACHABLE_SENTENCE = "Howdunnit can't be reached. Check your connection, then ask again.";

// Listening through the account. /listen/token and /listen/minute refuse with these codes, in the same error shape. A meeting that is refused
// ends with the sentence for its code; the code decides, never the text.

const GATEWAY_ONLY = [
  'model_not_allowed',
  'typed_used',
  'project_work_used',
  'history_waits',
  'projects_used',
] as const;
type GatewayOnly = (typeof GATEWAY_ONLY)[number];
const isGatewayOnly = (r: AccountReason): r is GatewayOnly => (GATEWAY_ONLY as readonly string[]).includes(r);

export type ListenReason = Exclude<AccountReason, GatewayOnly> | 'listening_paused';

/** The codes the server sends for /listen/*: the account codes that apply to listening, plus `listening_paused`, which follows `hosted_paused`. */
export const LISTEN_REASONS: readonly ListenReason[] = ACCOUNT_REASONS.flatMap((r): ListenReason[] =>
  isGatewayOnly(r) ? [] : r === 'hosted_paused' ? [r, 'listening_paused'] : [r],
);

/** The listening code in a refusal body, or null. Only a code from the list counts. */
export const listenReasonOfBody = (body: unknown): ListenReason | null => codeOfBody(body, LISTEN_REASONS);

/** The account server refused to let a meeting listen. Carries the code only. */
export class ListenRefusal extends Error {
  constructor(readonly reason: ListenReason) {
    super(`listening refused: ${reason}`);
    this.name = 'ListenRefusal';
  }
}

/**
 * One sentence per code, for a meeting that cannot start listening or has to stop in the middle: each reads right in both cases and names
 * only things that exist in the app.
 */
export const LISTEN_SENTENCES: Record<ListenReason, string> = {
  not_signed_in: "Howdunnit can't listen while you're signed out.",
  account_pending: "Howdunnit couldn't listen just now. Try again in a moment.",
  account_stopped: "Your Howdunnit account has been stopped, so Howdunnit can't listen.",
  hosted_paused: "Howdunnit is paused for now, so it can't listen. Try again later.",
  listening_paused: 'Listening is paused for now. Try again later.',
  allowance_used: usedUpSentence('hours', null, true),
  answers_used: usedUpSentence('answers', null, true),
  meeting_elsewhere: ELSEWHERE_SENTENCE,
  rate_limited: 'Listening was started too often. Wait a while, then start the meeting again.',
  request_not_allowed: "Howdunnit didn't accept the request to listen.",
};

/** The listening form of `accountSentence`: what is used up names the day when it is known. */
export const listenSentence = (reason: ListenReason, resetsAt: string | null): string =>
  resetsAt !== null && (reason === 'allowance_used' || reason === 'answers_used')
    ? usedUpSentence(reason === 'allowance_used' ? 'hours' : 'answers', dayOf(resetsAt), true)
    : LISTEN_SENTENCES[reason];

/** A meeting in account mode whose pass or speech connection could not be had at all (no refusal, no code), at the start or later. */
export const LISTEN_UNREACHABLE_SENTENCE =
  "Howdunnit couldn't reach the speech service. Check your connection, then start the meeting again.";
