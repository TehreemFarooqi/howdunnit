import { DEFAULT_SETTINGS } from '../../../shared/constants';
import { DEFAULT_PROVIDER, isAccountProviderId } from '../../../shared/providers';
import type { SetupAccountStatus } from '../settings/account-flow';

/** 0 is the welcome page, shown first only when the account is listed (Store build). 1 and 2 are the own-key steps. */
export type SetupStep = 0 | 1 | 2;

/** The step setup opens on. */
export function firstStep(accountListed: boolean): SetupStep {
  return accountListed ? 0 : 1;
}

/** Where Back on step 1 goes, or null when there is no Back (no account listed, so no welcome page). */
export function backFromStep1(accountListed: boolean): SetupStep | null {
  return accountListed ? 0 : null;
}

/** The settings change that leaves the account for own keys: the default pair when the account is stored, else none. */
export function keysModePatch(storedProvider: string): { llm: { provider: string; model: string } } | null {
  return isAccountProviderId(storedProvider)
    ? { llm: { provider: DEFAULT_PROVIDER, model: DEFAULT_SETTINGS.llm.model } }
    : null;
}

/** What closing the welcome page's sign-in panel leaves: no panel, and nothing remembered of the account it read. */
export const PANEL_CLOSED = { intent: undefined, account: 'signed-out' } as const;

/** The first screen of both builds: the heading, and the one-sentence lead under it. */
export const WELCOME = {
  heading: 'You dunnit. Now for the how.',
  lead: 'Answers about your project, in your meetings. Your code is read on this PC; only redacted parts are sent.',
} as const;

/** The heading and lead of the own-key steps. */
export const KEYS_INTRO = {
  heading: "One key and you're in.",
  lead: 'Your code is read on this PC. Redacted parts go to the AI provider you choose, when you prepare a project and with each question.',
} as const;

/** Whether the account is signed in and not stopped: active, pending (a new account), or paused or unreachable, which is the service's state and not the person's. */
const usable = (s: SetupAccountStatus): boolean =>
  s === 'active' || s === 'pending' || s === 'unavailable' || s === 'unreadable';

/** Whether setup should use the account for answers now: signed in and not stopped, not in use yet, and not tried since arriving at that state. */
export function autoUseNow(s: { status: SetupAccountStatus; inUse: boolean; tried: boolean }): boolean {
  return usable(s.status) && !s.inUse && !s.tried;
}

/**
 * Whether the account on the welcome page ends setup: a signed-in account that is not stopped, once answers use it. A paused or
 * unreachable service does not keep a signed-in person out: Home says it. A stopped or signed-out account stays on the page.
 */
export function finishesSetup(s: { status: SetupAccountStatus; inUse: boolean }): boolean {
  return usable(s.status) && s.inUse;
}

interface AdvanceState {
  /** The last connection test of this step's provider passed. */
  verifyOk: boolean;
  /** A non-empty model is stored in the settings (a provider's default counts). Typing one and clearing it again leaves this false. */
  modelStored: boolean;
}

/**
 * Whether the step's button (Next, then Finish) is enabled. Step 1 cannot be skipped: it needs a good test of the
 * answers provider and a stored model. Step 2's Finish needs a good test of the transcription key; without a key, "Skip for now" finishes
 * instead (`canSkip`).
 */
export function canAdvance(step: SetupStep, s: AdvanceState): boolean {
  if (step === 2) return s.verifyOk;
  return s.verifyOk && s.modelStored;
}

/**
 * Whether "Skip for now" is offered and enabled: on the transcription step, always. It finishes setup with no transcription key; a key
 * that was typed and not tested is not stored by it (the text in the field is only saved by the field's own Save button).
 */
export function canSkip(step: SetupStep): boolean {
  return step === 2;
}

/** Why Next is disabled on step 1, or null when it is enabled. */
export function nextHint(s: AdvanceState): string | null {
  if (canAdvance(1, s)) return null;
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
