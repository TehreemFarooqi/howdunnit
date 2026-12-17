import { isAccountProviderId } from '../../../shared/providers';
import { ACCOUNT_SENTENCES } from '../../../shared/account-reasons';
import type { AccountStatus } from '../../../shared/types';

/** Why an account user cannot use their projects right now, one value per state Home and the Ask view say something about. */
export type AccountBlock = 'signed-out' | 'stopped' | 'paused' | 'unreachable';

/** `off`: no account in play (GitHub build, or answers use own keys). `loading`: the first read has not come back. `ok`: nothing to say. */
export type AccountView = 'off' | 'loading' | 'ok' | AccountBlock;

/**
 * The one account state every screen reacts to, from what main's `account:status` said. Decided by the codes main sends, never by a
 * sentence. A session whose state could not be read (`unavailable`) is stopped or paused only when the server said so; any other
 * failure to read is "unreachable", which a retry can clear.
 */
export function accountView(i: { available: boolean; provider: string; status: AccountStatus | null }): AccountView {
  if (!i.available || !isAccountProviderId(i.provider)) return 'off';
  const s = i.status;
  if (s === null) return 'loading';
  if (!s.signedIn) return 'signed-out';
  switch (s.unavailable) {
    case undefined:
      return s.status === 'stopped' ? 'stopped' : 'ok';
    case 'not_signed_in':
      return 'signed-out';
    case 'account_pending':
      return 'ok';
    case 'account_stopped':
      return 'stopped';
    case 'hosted_paused':
      return 'paused';
    default:
      return 'unreachable';
  }
}

/** Counts reads of the account state so a slow earlier one cannot bring back a state a newer read has replaced. */
export function latestOnly(): { next(): number; isLatest(n: number): boolean } {
  let n = 0;
  return { next: () => ++n, isLatest: (i) => i === n };
}

/** What Home draws: the welcome page (signed out and no project to show), the empty home, or the list. Never nothing. */
export type HomeBodyKind = 'welcome' | 'empty' | 'list';

export function homeBody(projectCount: number, view: AccountView): HomeBodyKind {
  if (projectCount > 0) return 'list';
  return view === 'signed-out' ? 'welcome' : 'empty';
}

export type BannerAction = 'sign-in' | 'own-keys' | 'sign-out' | 'retry';

/**
 * The Home and Ask banner for each state: its sentence and the buttons it offers, in order. The sentences are the ones an answer, the
 * notes build and Settings use for the same state, so no screen words it differently.
 */
export const ACCOUNT_BANNERS: Record<AccountBlock, { text: string; actions: readonly BannerAction[] }> = {
  'signed-out': { text: ACCOUNT_SENTENCES.not_signed_in, actions: ['sign-in', 'own-keys'] },
  stopped: { text: ACCOUNT_SENTENCES.account_stopped, actions: ['own-keys', 'sign-out'] },
  paused: { text: ACCOUNT_SENTENCES.hosted_paused, actions: ['retry'] },
  unreachable: { text: "Howdunnit can't be reached. Check your connection.", actions: ['retry'] },
};

/**
 * Whether a state is a failure (red, with the cross) or only where things stand (muted): being signed out, a stopped account or a pause is
 * not something that went wrong on this PC; a service that cannot be reached is.
 */
export const isAccountFailure = (b: AccountBlock): boolean => b === 'unreachable';

/** The short line on a card whose actions are greyed by the state, as "Needs an API key." is for a missing key. */
export const ACCOUNT_CARD_LINES: Record<AccountBlock, string> = {
  'signed-out': 'Needs a sign-in.',
  stopped: 'Account stopped.',
  paused: 'Answers paused.',
  unreachable: "Can't reach Howdunnit.",
};

/** The display name the card uses for the provider that cannot be used. */
export const ACCOUNT_PROVIDER_NAME = 'Howdunnit account';

/** Whether the state keeps a person from using their projects now (everything but ok, off and loading). */
export const isBlocked = (v: AccountView): v is AccountBlock =>
  v === 'signed-out' || v === 'stopped' || v === 'paused' || v === 'unreachable';
