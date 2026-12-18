import { ACCOUNT_SENTENCES } from '../../../shared/account-reasons';
import type { AccountResult, AccountStatus, AccountUnavailable, AccountUseResult } from '../../../shared/types';
import { cleanIpcError } from '../../common/format';
import { cycleIndex } from '../home/prepare-flow';

// The account panel's decisions, with no screen in them: which sentence a refused code gets, what the account line says, and the
// confirmation's flow. The panel draws what these return. Behaviour is chosen by the reason codes main sends, never by comparing a sentence.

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

/** What the signed-in line says about the account's state, and whether answers may be switched to it now. */
export function accountState(status: Extract<AccountStatus, { email: string }>['status']): {
  line: string;
  canUse: boolean;
  /** Why the switch is greyed out; null when it is not. */
  reason: string | null;
} {
  switch (status) {
    case 'active':
      return { line: 'Active', canUse: true, reason: null };
    // A new account (pending) is used like an active one: the plan comes when a project is connected, or from Choose a plan.
    case 'pending':
      return { line: 'No plan yet', canUse: true, reason: null };
    case 'stopped':
      return {
        line: 'Stopped',
        canUse: false,
        reason: 'Your account has been stopped, so answers cannot use it.',
      };
  }
}

/** The plan step stays open only while somebody is signed in: a sign-out closes it, so a new sign-in never finds it open. */
export function planStepOpen(open: boolean, status: AccountStatus | null): boolean {
  return open && status !== null && status.signedIn;
}

export interface HostedProject {
  id: string;
  name: string;
}

/** The confirmation: the list of prepared projects the person is asked about, and what is in the way. */
export type ConfirmState =
  | { step: 'closed' }
  | { step: 'open'; projects: HostedProject[]; notice: string | null; error: string | null }
  | { step: 'submitting'; projects: HostedProject[] };

export const CLOSED: ConfirmState = { step: 'closed' };

export const PROJECTS_CHANGED = 'The list of prepared projects changed. Check the list again before you confirm.';
export const SIGNED_OUT = 'You are signed out. Sign in again to use your account.';

/** The calls the confirmation makes (a slice of the preload). */
export interface ConfirmApi {
  accountHostedProjects(): Promise<HostedProject[]>;
  accountUse(confirmedProjectIds: string[]): Promise<AccountUseResult>;
}

/** Asks main for the projects whose notes would go through the server, and opens the confirmation with them. A refusal is returned as a sentence. */
export async function openConfirm(api: ConfirmApi): Promise<{ state: ConfirmState } | { error: string }> {
  try {
    return { state: { step: 'open', projects: await api.accountHostedProjects(), notice: null, error: null } };
  } catch (err) {
    return { error: cleanIpcError(err) };
  }
}

export type ConfirmOutcome =
  /** Answers now use the account. */
  | { kind: 'used' }
  /** The person is signed out: the confirmation closes and the panel asks for the state again. */
  | { kind: 'signed-out' }
  /** The confirmation stays or reopens with this state (a changed list shown again, or an error). */
  | { kind: 'stay'; state: ConfirmState };

/**
 * Sends exactly the ids that were shown. If the list changed meanwhile, main refuses; the list is read again and shown again with a line
 * saying so, and nothing is switched until the person confirms the new list.
 */
export async function confirmUse(api: ConfirmApi, shown: HostedProject[]): Promise<ConfirmOutcome> {
  try {
    const result = await api.accountUse(shown.map((p) => p.id));
    if (result.ok) return { kind: 'used' };
    if (result.reason === 'not-signed-in') return { kind: 'signed-out' };
    const fresh = await api.accountHostedProjects();
    return { kind: 'stay', state: { step: 'open', projects: fresh, notice: PROJECTS_CHANGED, error: null } };
  } catch (err) {
    return { kind: 'stay', state: { step: 'open', projects: shown, notice: null, error: cleanIpcError(err) } };
  }
}

/**
 * First-run setup uses the account without a dialog when no project is prepared, since nothing would be sent through it. A prepared
 * project is left to the confirmation, and nothing is switched.
 */
export async function useAccountAtOnce(api: ConfirmApi): Promise<ConfirmOutcome | { kind: 'needs-confirmation' }> {
  const projects = await api.accountHostedProjects();
  if (projects.length > 0) return { kind: 'needs-confirmation' };
  return confirmUse(api, []);
}

/** What a key press does inside the open confirmation. */
export type ModalKey = { type: 'cancel' } | { type: 'focus'; index: number } | null;

/** Escape cancels unless a request is on its way; Tab and Shift+Tab move through the `count` controls inside and never leave. */
export function modalKey(i: {
  key: string;
  shift: boolean;
  count: number;
  current: number;
  submitting: boolean;
}): ModalKey {
  if (i.key === 'Escape') return i.submitting ? null : { type: 'cancel' };
  if (i.key !== 'Tab' || i.count === 0) return null;
  return { type: 'focus', index: cycleIndex(i.count, i.current, i.shift) };
}

/** Where focus goes when the confirmation closes: the control that opened it, unless that control no longer exists. */
export function afterConfirmClose(why: 'cancelled' | 'used' | 'signed-out'): 'opener' | 'sign-out' | 'sign-in' {
  if (why === 'used') return 'sign-out';
  return why === 'signed-out' ? 'sign-in' : 'opener';
}

/** A request to focus a control once it is drawn; `since` is how many status reads had settled when it was made. */
export interface FocusRequest {
  target: 'sign-out' | 'sign-in';
  since: number;
}

/**
 * What the panel does with a focus request, which lives for one status read: focus goes to the control once it is drawn, and the request
 * is dropped when the next read settled (success or failure) whether or not the control exists, so it can never steal focus later.
 */
export function focusRequest(
  pending: FocusRequest | null,
  present: { signOut: boolean; signIn: boolean },
  settled: number,
): { focus: 'sign-out' | 'sign-in' | null; keep: boolean } {
  if (pending === null) return { focus: null, keep: false };
  const there = pending.target === 'sign-out' ? present.signOut : present.signIn;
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

/**
 * Counts the times the dialog's heading should take focus: when it opens, and when it comes back from a request (its buttons were
 * disabled, so focus was lost) or shows a new notice. The dialog's effect is keyed on this count.
 */
export function confirmOpenCount(count: number, prev: ConfirmState, next: ConfirmState): number {
  if (next.step !== 'open') return count;
  if (prev.step !== 'open') return count + 1;
  return next.notice !== null && next.notice !== prev.notice ? count + 1 : count;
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
