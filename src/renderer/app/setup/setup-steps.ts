import { DEFAULT_SETTINGS } from '../../../shared/constants';
import { DEFAULT_PROVIDER, isAccountProviderId } from '../../../shared/providers';
import type { SetupAccountStatus } from '../settings/account-flow';

/** 0 is the welcome step, shown first only when the account is listed (Store build). */
export type SetupStep = 0 | 1 | 2;

/** Whether setup answers through the Howdunnit account or through the person's own keys. */
export type SetupMode = 'account' | 'keys';

/** The step setup opens on. */
export function firstStep(accountListed: boolean): SetupStep {
  return accountListed ? 0 : 1;
}

/** The labels of the two numbered steps. */
export function stepLabels(mode: SetupMode): [string, string] {
  return [mode === 'account' ? 'Account' : 'Answers', 'Transcription'];
}

/** Where Back on step 1 goes, or null when there is no Back (no account listed, so no welcome step). */
export function backFromStep1(accountListed: boolean): SetupStep | null {
  return accountListed ? 0 : null;
}

/** The settings change that leaves the account for own keys: the default pair when the account is stored, else none. */
export function keysModePatch(storedProvider: string): { llm: { provider: string; model: string } } | null {
  return isAccountProviderId(storedProvider)
    ? { llm: { provider: DEFAULT_PROVIDER, model: DEFAULT_SETTINGS.llm.model } }
    : null;
}

/** Whether setup should use the account for answers now: active, not in use yet, and not tried since arriving at active. */
export function autoUseNow(s: { status: SetupAccountStatus; inUse: boolean; tried: boolean }): boolean {
  return s.status === 'active' && !s.inUse && !s.tried;
}

interface AdvanceState {
  /** The last connection test of this step's provider passed. */
  verifyOk: boolean;
  /** A non-empty model is stored in the settings (a provider's default counts). Typing one and clearing it again leaves this false. */
  modelStored: boolean;
  /** Set while the Howdunnit account is the provider shown: there is no test or model to wait for, only an active account that answers use. */
  account?: { status: SetupAccountStatus; inUse: boolean } | null;
}

/**
 * Whether the step's button (Next, then Finish) is enabled. Step 1 cannot be skipped: it needs a good test of the
 * answers provider and a stored model. Step 2's Finish needs a good test of the transcription key; without a key, "Skip for now" finishes
 * instead (`canSkip`).
 */
export function canAdvance(step: SetupStep, s: AdvanceState): boolean {
  if (step === 2) return s.verifyOk;
  if (s.account) return s.account.status === 'active' && s.account.inUse;
  return s.verifyOk && s.modelStored;
}

/**
 * Whether "Skip for now" is offered and enabled: on the transcription step, always. It finishes setup with no transcription key; a key
 * that was typed and not tested is not stored by it (the text in the field is only saved by the field's own Save button).
 */
export function canSkip(step: SetupStep): boolean {
  return step === 2;
}

/** Why Next waits when the account is the provider: each names only controls on the screen. */
const ACCOUNT_HINTS = {
  'signed-out': 'Sign in to continue.',
  pending: 'Your account is not open yet.',
  stopped: 'Your account has been stopped.',
  active: 'Choose Use Howdunnit account for answers to continue.',
  unavailable: 'Your account cannot be used right now. Try again later.',
  unreadable: 'The account could not be read. Press Try again to continue.',
} as const satisfies Record<SetupAccountStatus, string>;

/** Why Next is disabled on step 1, or null when it is enabled. */
export function nextHint(s: AdvanceState): string | null {
  if (canAdvance(1, s)) return null;
  if (s.account) return ACCOUNT_HINTS[s.account.status];
  return s.verifyOk ? 'Choose a model for this provider to continue.' : 'Test the connection to continue.';
}

/** Why Finish is disabled on step 2, or null when it is enabled. */
export function finishHint(s: AdvanceState): string | null {
  return canAdvance(2, s) ? null : 'Test the connection to finish.';
}

/** The step the Back button returns to. */
export function previousStep(step: SetupStep): SetupStep {
  return step === 2 ? 1 : step;
}
