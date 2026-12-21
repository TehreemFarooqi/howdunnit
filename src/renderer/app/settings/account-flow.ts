import { ACCOUNT_SENTENCES } from '../../../shared/account-reasons';
import type { AccountResult, AccountStatus, AccountUnavailable } from '../../../shared/types';

// The account panel's decisions, with no screen in them: which sentence a refused code gets, what the account line says, and the
// panel's focus and sign-in progress. The panel draws what these return. Behaviour is chosen by the reason codes main sends, never by comparing a sentence.

type Refused = Extract<AccountResult, { ok: false }>['reason'];

/**
 * What a refused code says. A sentence that ends the sign-in names the button that starts it again, so it carries `{again}` and
 * `{Again}` ("sign in again", "Sign in again"; "create account again" for a sign-up) and `codeErrorSentence` fills them in with the
 * label the button has.
 */
export const CODE_ERRORS: Record<Refused, string> = {
  'bad-code': 'That code was not accepted. Copy it again from the browser page and paste it here.',
  'code-refused': "That code didn't work. {Again} to get a new one.",
  'no-sign-in': 'That sign-in is no longer open. {Again}.',
  expired: 'That sign-in timed out. {Again}.',
  server: "Howdunnit couldn't be reached. Check your connection, then {again}.",
  'meeting-running': 'A meeting is running. Finish it before you sign in.',
  superseded: 'A newer sign-in replaced this one. {Again}.',
};

export const CODE_ERROR_FALLBACK = 'The code could not be used. Try again.';

/** The reasons after which the sign-in is over: the code was spent or the sign-in is gone, so only a new sign-in can work. */
const ENDING_REASONS: ReadonlySet<string> = new Set(['code-refused', 'no-sign-in', 'expired', 'server', 'superseded']);

export function endsSignIn(reason: string): boolean {
  return ENDING_REASONS.has(reason);
}

/** The label of the button that starts a sign-in: Create account when the person asked to create one, else Sign in. */
export const SIGN_IN_LABEL = 'Sign in';
export const CREATE_ACCOUNT_LABEL = 'Create account';
export function signInLabel(intent: 'sign-up' | 'sign-in' | undefined): string {
  return intent === 'sign-up' ? CREATE_ACCOUNT_LABEL : SIGN_IN_LABEL;
}

/** The sentence for a refused code. A reason this version does not know still gets a plain sentence, never an empty line. */
export function codeErrorSentence(reason: string, label: string = SIGN_IN_LABEL): string {
  const again = `${label.charAt(0).toLowerCase()}${label.slice(1)} again`;
  const template = (CODE_ERRORS as Record<string, string>)[reason] ?? CODE_ERROR_FALLBACK;
  return template.replace('{Again}', `${label} again`).replace('{again}', again);
}

/** The sentence for a stored session whose state could not be read: the server's own for a code it sent, and one for any other failure. */
export const UNREADABLE_SENTENCE =
  'The state of your account could not be read. Check your connection, then press Try again.';

export function unavailableSentence(why: AccountUnavailable): string {
  return why === 'unreadable' ? UNREADABLE_SENTENCE : ACCOUNT_SENTENCES[why];
}

/** What first-run setup knows of the account, for what Next waits on. A state still loading counts as signed out. */
export type SetupAccountStatus = 'signed-out' | 'pending' | 'stopped' | 'active' | 'unavailable' | 'unreadable';

export function setupAccountStatus(s: AccountStatus | null): SetupAccountStatus {
  if (!s || !s.signedIn) return 'signed-out';
  switch (s.unavailable) {
    case undefined:
      return s.status;
    case 'unreadable':
      return 'unreadable';
    case 'account_pending':
      return 'pending';
    case 'account_stopped':
      return 'stopped';
    case 'not_signed_in':
      return 'signed-out'; // the server says there is no session: the same state every other screen shows
    default:
      return 'unavailable';
  }
}

/** What the signed-in line says about the account's state. */
export function accountLine(status: Extract<AccountStatus, { email: string }>['status']): string {
  switch (status) {
    case 'active':
      return 'Active';
    // A new account has no plan yet: the plan comes when a project is connected, or from Choose a plan.
    case 'pending':
      return 'No plan yet';
    case 'stopped':
      return 'Stopped';
  }
}

/** The plan step stays open only while somebody is signed in: a sign-out closes it, so a new sign-in never finds it open. */
export function planStepOpen(open: boolean, status: AccountStatus | null): boolean {
  return open && status !== null && status.signedIn;
}

/** A request to focus a control once it is drawn; `since` is how many status reads had settled when it was made. */
export interface FocusRequest {
  /** `plan` is the plan control that stands in place of the one that opened the plan step: Choose a plan, or Manage account once paid. */
  target: 'sign-out' | 'sign-in' | 'plan';
  since: number;
}

/**
 * What the panel does with a focus request, which lives for one status read: focus goes to the control once it is drawn, and the request
 * is dropped when the next read settled (success or failure) whether or not the control exists, so it can never steal focus later.
 */
export function focusRequest(
  pending: FocusRequest | null,
  present: { signOut: boolean; signIn: boolean; plan?: boolean },
  settled: number,
): { focus: 'sign-out' | 'sign-in' | 'plan' | null; keep: boolean } {
  if (pending === null) return { focus: null, keep: false };
  // A plan control is drawn from the account state a read is still fetching: until that read has settled, what is on screen is the old
  // state, whose button is about to go. Wait for the settle, then take the control that is there.
  if (pending.target === 'plan' && settled <= pending.since) return { focus: null, keep: true };
  const there =
    pending.target === 'sign-out' ? present.signOut : pending.target === 'sign-in' ? present.signIn : !!present.plan;
  if (there) return { focus: pending.target, keep: false };
  return { focus: null, keep: settled <= pending.since };
}

/**
 * The request to hold after a draw has dealt with `seen`, the request that draw saw. A draw that settles after a newer request was made
 * (the settings change arrives between the request and its own draw) saw none, and must leave the newer one for the draw that sees it.
 */
export function settleFocusRequest(
  current: FocusRequest | null,
  seen: FocusRequest | null,
  keep: boolean,
): FocusRequest | null {
  return keep || current !== seen ? current : null;
}

/** The pasted text as it is sent: without the blanks around it. */
export function codeToSend(text: string): string {
  return text.trim();
}

/** The longest code the channel takes (src/shared/ipc-contract.ts). */
export const CODE_MAX_LENGTH = 200;

/**
 * Where a sign-in stands in the panel. `waiting` shows the moving indicator and the code field; `ended` means the code was refused or
 * the sign-in ran out (the panel says why and offers a new sign-in); `done` means a read already showed the account signed in,
 * so a late answer from the sign-in call (the hand-back can arrive first) must not bring the waiting line back.
 */
export type SignInProgress = 'idle' | 'waiting' | 'ended' | 'done';
export type SignInEvent =
  'started' | 'start-failed' | 'read-signed-in' | 'read-signed-out' | 'signed-out' | 'expired' | 'code-spent';

export function nextSignInProgress(prev: SignInProgress, event: SignInEvent): SignInProgress {
  switch (event) {
    case 'started':
      return prev === 'done' ? 'done' : 'waiting';
    case 'start-failed':
      return prev === 'waiting' || prev === 'ended' ? 'idle' : prev;
    case 'read-signed-in':
      return 'done';
    case 'read-signed-out':
      return prev === 'done' ? 'idle' : prev;
    case 'signed-out':
      return 'idle';
    case 'expired':
    case 'code-spent':
      return prev === 'waiting' ? 'ended' : prev;
  }
}

/**
 * Calls `onExpire` once main's window for the sign-in has passed (main said how long it has left). Returns what cancels it. Main is the
 * authority on the deadline: the page only counts down the time main reported.
 */
export function watchSignInExpiry(
  expiresInMs: number,
  onExpire: () => void,
  timers: { set(fn: () => void, ms: number): unknown; clear(t: unknown): void } = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  },
): () => void {
  const t = timers.set(onExpire, Math.max(0, expiresInMs));
  return () => timers.clear(t);
}
