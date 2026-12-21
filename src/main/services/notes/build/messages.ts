import { ACCOUNT_REASONS, ACCOUNT_SENTENCES } from '../../../../shared/account-reasons';
import { PREPARE_FIRST } from '../../project/consent-text';
import { TEMPORARY_GIVE_UP_TEXT } from '../../temporary';
import { isAccountProviderId } from '../../../../shared/providers';
import type { StopReason } from './types';

/** The `history-busy` stop: the provider gave no answer for TEMPORARY_GIVE_UP_MS while the history was read. */
export const HISTORY_BUSY =
  'The AI provider was busy or out of reach while the history was read. Continue preparing reads it.';

/** The stop sentences. The card's label already says "Stopped", so these give only the reason. */
export const STOP_MESSAGES: Record<Exclude<StopReason, 'finished' | 'error' | 'plan-pages'>, string> = {
  'nothing-to-do': 'All notes are already written.',
  consent: 'This project has no agreement to send it to the AI provider.',
  provider: 'The AI provider changed. Continue preparing to carry on with the new one.',
  key: 'The API key changed or is missing.',
  indexing: 'The project was being read.',
  // A build that never started because a meeting is running says MEETING_RUNNING (see the preconditions); one stopped by a meeting says this.
  meeting: 'A meeting started. Continue preparing when it ends.',
  cancelled: 'Stopped.',
  'not-indexed': PREPARE_FIRST,
  'no-tools': "This model can't use tools, so it can't write the project notes. Choose another model in Settings.",
  'no-model': 'Choose a model for this provider first.',
  // Continue preparing starts again from the pieces of history not yet read.
  'history-busy': HISTORY_BUSY,
};

/** The `key` stop through the Howdunnit account: its token is what changed or went, and the account has no key to name. */
export const ACCOUNT_SIGN_IN_CHANGED = 'Your Howdunnit sign-in changed. Continue preparing to carry on.';

type StoppedReason = Exclude<StopReason, 'finished' | 'error' | 'plan-pages'>;

/** The stop sentence for a reason, in the words of the provider the build ran on: the account has a sign-in where the others have a key. */
export function stopMessage(reason: StoppedReason, providerId: string): string {
  return reason === 'key' && isAccountProviderId(providerId) ? ACCOUNT_SIGN_IN_CHANGED : STOP_MESSAGES[reason];
}

/** The `plan-pages` stop: pages the plan had no room for this month wait for Continue preparing. */
export const planPagesMessage = (waiting: number): string =>
  `${waiting} ${waiting === 1 ? 'page is' : 'pages are'} waiting because your plan has no room for ${waiting === 1 ? 'it' : 'them'} this month. Continue preparing writes ${waiting === 1 ? 'it' : 'them'} when there is room.`;

export const ERROR_TEXT: Record<string, string> = {
  auth: 'The AI provider refused the key. Check the API key.',
  'no credit':
    'The AI provider says this key is out of credit, or has used its quota for the day. Add credit or wait for the quota to reset, then press Continue preparing.',
  'rate limit': `The AI provider kept rate limiting for ${TEMPORARY_GIVE_UP_TEXT}. Continue preparing to carry on when it allows more.`,
  overloaded: `The AI provider stayed busy for ${TEMPORARY_GIVE_UP_TEXT}. Continue preparing to carry on.`,
  network: 'The AI provider could not be reached. Check the connection.',
  timeout: 'The AI provider took too long. Try again.',
  'provider error': 'The AI provider returned an error. Try again.',
  // A refusal by the Howdunnit account server: one sentence per reason code, keyed `account:<code>` as classifyAgentError names it.
  ...Object.fromEntries(ACCOUNT_REASONS.map((r) => [`account:${r}`, ACCOUNT_SENTENCES[r]])),
  // The build waits out the account's per-minute limit, so it ends on this one only after TEMPORARY_GIVE_UP_MS of it.
  'account:rate_limited': `Your Howdunnit account kept hitting its per-minute limit for ${TEMPORARY_GIVE_UP_TEXT}. Continue preparing to carry on.`,
};

export const MAP_FAILED = 'The map of the project could not be made. Try again.';

export const PAGE_REWRITTEN = 'Wrote the page.';
export const PAGE_NOT_REWRITTEN = 'The page could not be written.';
export const SETTINGS_REWRITTEN = 'Wrote the settings page.';
export const SETTINGS_NOT_WRITTEN = 'The settings page could not be written.';
export const SYSTEM_NOT_WRITTEN = 'The page on how the system works could not be written.';

/** A stop in the middle of a build says how far the notes got. */
export const withPages = (base: string, pages: { written: number; planned: number }): string =>
  `${base.replace(/\.$/, '')}. ${pages.written} of ${pages.planned} topics have a page.`;

/** The sentence of a finished build. */
export function finishedMessage(o: {
  pagesThisBuild: number;
  pages: { written: number; planned: number };
  failed: number;
  systemFailed: boolean;
  settingsFailed: boolean;
}): string {
  const lines = [
    `Wrote ${o.pagesThisBuild} ${o.pagesThisBuild === 1 ? 'page' : 'pages'}. ${o.pages.written} of ${o.pages.planned} topics have a page.`,
  ];
  if (o.failed > 0) lines.push(`${o.failed} could not be written.`);
  if (o.systemFailed) lines.push(SYSTEM_NOT_WRITTEN);
  if (o.settingsFailed) lines.push(SETTINGS_NOT_WRITTEN);
  return lines.join(' ');
}

// The fixed replies a tool gives a model. They are model-facing text; tests/main/services/notes/build/build-requests.test.ts checks what a tool answers to a repeated or late hand-in.
export const TOOL_STOPPED = 'Stopped: the build was stopped.';
export const STORE_STOPPED = 'Stopped: the build was stopped; nothing more can be stored.';
export const PAGE_ALREADY_STORED = 'The page is already stored.';
export const MAP_ALREADY_HANDED_IN = 'The map was already handed in; it cannot be handed in again.';
