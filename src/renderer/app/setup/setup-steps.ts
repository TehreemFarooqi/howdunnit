import { accountAvailable } from '../../../shared/flavour';
import { computerWord } from '../../../shared/platform';
import type { SetupAccountStatus } from '../settings/account-flow';

/** 0 is the welcome page, the Store build's whole setup. 1 and 2 are the own-key steps, the GitHub build's setup. */
export type SetupStep = 0 | 1 | 2;

/** The step setup opens on. */
export function firstStep(accountListed: boolean): SetupStep {
  return accountListed ? 0 : 1;
}

/** What closing the welcome page's sign-in panel leaves: no panel, and nothing remembered of the account it read. */
export const PANEL_CLOSED = { intent: undefined, account: 'signed-out' } as const;

/** The one-sentence lead under the first screen's heading. macOS says this Mac. */
export function welcomeLead(platform: string, account: boolean = accountAvailable()): string {
  const to = account ? 'your Howdunnit account' : 'the AI provider you choose';
  return `Answers about your project, in your meetings. Your code is read on this ${computerWord(platform)} and sent to ${to}, with keys and passwords removed where they are recognised.`;
}

/** The first screen of both builds: the heading, and the one-sentence lead under it. */
export const WELCOME = {
  heading: 'You dunnit. Now for the how.',
  lead: welcomeLead('win32'),
} as const;

/** Whether the account is signed in and not stopped: active, pending (a new account), or paused or unreachable, which is the service's state and not the person's. */
const usable = (s: SetupAccountStatus): boolean =>
  s === 'active' || s === 'pending' || s === 'unavailable' || s === 'unreadable';

/**
 * Whether the account on the welcome page ends setup: a signed-in account that is not stopped. A paused or
 * unreachable service does not keep a signed-in person out: Home says it. A stopped or signed-out account stays on the page.
 */
export function finishesSetup(status: SetupAccountStatus): boolean {
  return usable(status);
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
