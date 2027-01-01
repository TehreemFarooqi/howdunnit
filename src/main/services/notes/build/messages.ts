import {
  ACCOUNT_REASONS,
  ACCOUNT_SENTENCES,
  accountReasonOfCategory,
  accountSentence,
} from '../../../../shared/account-reasons';
import { knownResetsAt } from '../../account/reset-day';
import { NO_MEMORY_SENTENCE } from '../../llm/memory-sentence';
import { PREPARE_FIRST } from '../../project/consent-text';
import { TEMPORARY_GIVE_UP_TEXT } from '../../temporary';
import { isAccountProviderId, specOf } from '../../../../shared/providers';
import { extractModelFor } from '../../../../shared/models';
import type { HistoryStop } from '../../../../shared/types';
import type { StopReason } from './types';

/** A fault of the app itself, as a build that it ended before ready says it. */
const APP_FAULT_TEXT =
  'Something went wrong in Howdunnit itself, not at the AI provider. Press Continue preparing to try again.';

/** A signed-out account, told what to press. */
const SIGNED_OUT = "You're signed out of Howdunnit. Press Sign in, then press Read the rest.";

// Why history is left unread in a project that is ready, one sentence per reason code. The button they name is Read the rest.
const HISTORY_STOP_TEXT: Record<string, string> = {
  meeting: 'A meeting is on. Howdunnit goes on when it ends.',
  consent: 'This project has no agreement to send it to the AI provider.',
  provider: 'The AI provider changed. Press Read the rest to go on with the new one.',
  key: 'The API key changed or is missing. Check it in Settings, then press Read the rest.',
  pieces: 'Some pieces could not be read. Press Read the rest to try them again.',
  'disk full': 'The disk is full. Free some space, then press Read the rest.',
  'sign-in': SIGNED_OUT,
  indexing: 'The project was being read again. Press Read the rest to go on.',
  cancelled: 'You stopped it. Press Read the rest to go on.',
  'not-indexed': `${PREPARE_FIRST} Then press Read the rest.`,
  'no-model': 'No model is chosen. Choose one in Settings, then press Read the rest.',
  'no-tools': "This model can't use tools. Choose another model in Settings, then press Read the rest.",
  auth: 'The AI provider refused the key. Check it in Settings and, in your account with the provider, what it may do. Then press Read the rest.',
  'no credit':
    "The AI provider has no credit or billing for this key, or the day's quota is used. Check billing with the provider, then press Read the rest.",
  'spend limit':
    'The spending limit set with the AI provider is reached. Raise it there or wait for the reset, then press Read the rest.',
  'too large':
    'One piece is too long for this model. Choose another model or provider in Settings, then press Read the rest.',
  'no memory': `${NO_MEMORY_SENTENCE}, then press Read the rest.`,
  'request refused':
    'The AI provider did not accept the request. Look for a notice in your account with the provider, then press Read the rest.',
  declined:
    'The AI provider declined some of it under its safety rules. Press Read the rest to try again, or choose another model in Settings.',
  unreadable: 'The model’s replies could not be used. Choose another model in Settings, then press Read the rest.',
  'rate limit': `The AI provider kept rate limiting for ${TEMPORARY_GIVE_UP_TEXT}. Press Read the rest when it allows more.`,
  overloaded: `The AI provider stayed busy for ${TEMPORARY_GIVE_UP_TEXT}. Press Read the rest to go on.`,
  network: 'The AI provider could not be reached. Check the connection, then press Read the rest.',
  timeout: 'The AI provider took too long three times. Press Read the rest to try again.',
  'provider error': 'The AI provider returned an error. Press Read the rest to try again.',
  'app error': 'Something went wrong in Howdunnit itself, not at the AI provider. Press Read the rest to try again.',
  // The account server's own sentences, unchanged: a few name a control of their own.
  ...Object.fromEntries(ACCOUNT_REASONS.map((r) => [`account:${r}`, ACCOUNT_SENTENCES[r]])),
  'account:not_signed_in': SIGNED_OUT,
  'account:rate_limited': `Your Howdunnit account kept hitting its per-minute limit for ${TEMPORARY_GIVE_UP_TEXT}. Press Read the rest to go on.`,
  // The shared sentence speaks of answers.
  'account:hosted_paused': 'The Howdunnit account is paused for now. Press Read the rest later.',
};

/** The Howdunnit account has a sign-in where the others have a key, and no model or billing to check. */
const ACCOUNT_HISTORY_STOP_TEXT: Record<string, string> = {
  key: 'Your Howdunnit sign-in changed. Press Read the rest to go on.',
  'too large': 'One piece is too long for Howdunnit to take in one request.',
  declined: 'The AI provider declined some of it under its safety rules. Press Read the rest to try again.',
  unreadable: 'The model’s replies could not be used. Press Read the rest to try again.',
  'request refused': `${ACCOUNT_SENTENCES.request_not_allowed} Press Read the rest to try again.`,
};

/** An own address may have no account and no billing behind it. */
const ADDRESS_HISTORY_STOP_TEXT: Record<string, string> = {
  auth: 'The server refused the key. Check the key and the address in Settings, then press Read the rest.',
  'no credit':
    'The server says no credit or quota is left for this key. Check the key and the address in Settings, then press Read the rest.',
  'request refused':
    'The server did not accept the request. Check the address and the model in Settings, then press Read the rest.',
  network:
    'The server could not be reached. Check that it is running and the address in Settings, then press Read the rest.',
};

/** The meeting's sentence once nothing will go on by itself: the app was closed since, or the person stopped it. */
export const MEETING_STOPPED_IT = 'A meeting stopped it. Press Read the rest to go on.';

/** The account's codes that pass on a day: their sentence names it when it is known. */
function datedAccountText(category: string): string | undefined {
  const reason = accountReasonOfCategory(category);
  const day = knownResetsAt();
  if (day === null || reason === null) return undefined;
  const sentence = accountSentence(reason, day);
  return sentence === ACCOUNT_SENTENCES[reason] ? undefined : sentence;
}

/** Why history is left unread, with the sentence for that code. `model` is the one the history is read with. */
export function historyStopFor(code: string, provider: string, model: string): HistoryStop {
  if (code === 'model') {
    const message =
      specOf(provider)?.kind === 'address'
        ? `The model ${model} was not found, or the address is wrong. Check both in Settings, then press Read the rest.`
        : `This key may not use the model the history is read with (${model}). Check what it may use in your account with the provider, then press Read the rest.`;
    return { code, message };
  }
  const own = isAccountProviderId(provider)
    ? ACCOUNT_HISTORY_STOP_TEXT[code]
    : specOf(provider)?.kind === 'address'
      ? ADDRESS_HISTORY_STOP_TEXT[code]
      : undefined;
  return {
    code,
    message: own ?? datedAccountText(code) ?? HISTORY_STOP_TEXT[code] ?? HISTORY_STOP_TEXT['provider error'],
  };
}

/** The stop sentences. The card's label already says "Stopped", so these give only the reason. */
export const STOP_MESSAGES: Record<Exclude<StopReason, 'finished' | 'error'>, string> = {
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
};

/** The `key` stop through the Howdunnit account: its token is what changed or went, and the account has no key to name. */
export const ACCOUNT_SIGN_IN_CHANGED = 'Your Howdunnit sign-in changed. Continue preparing to carry on.';

type StoppedReason = Exclude<StopReason, 'finished' | 'error'>;

/** The stop sentence for a reason, in the words of the provider the build ran on: the account has a sign-in where the others have a key. */
export function stopMessage(reason: StoppedReason, providerId: string): string {
  return reason === 'key' && isAccountProviderId(providerId) ? ACCOUNT_SIGN_IN_CHANGED : STOP_MESSAGES[reason];
}

export const NOTES_DISK_FULL =
  'The project notes could not be saved, because the disk is full. Free some space, then press Continue preparing.';

export const ERROR_TEXT: Record<string, string> = {
  auth: 'The AI provider refused the key. Check it in Settings and, in your account with the provider, what it may do.',
  'no credit':
    "The AI provider has no credit or billing for this key, or the day's quota is used. Check billing with the provider, then press Continue preparing.",
  'spend limit':
    'The spending limit set with the AI provider is reached. Raise it there or wait for the reset, then press Continue preparing.',
  'too large':
    'The model takes too little text for this project, even in the smallest requests. Choose another model or provider in Settings.',
  'no memory': `${NO_MEMORY_SENTENCE}, then press Continue preparing.`,
  'request refused':
    'The AI provider did not accept the request. Look for a notice in your account with the provider, then press Continue preparing.',
  // Only a declined overview ends a preparation: every other declined piece has its text or its line.
  declined:
    'The AI provider declined to write the overview of this project under its safety rules. Press Continue preparing to try again, or choose another model in Settings.',
  unreadable: 'The model’s replies could not be used. Choose another model in Settings, then press Continue preparing.',
  'rate limit': `The AI provider kept rate limiting for ${TEMPORARY_GIVE_UP_TEXT}. Continue preparing to carry on when it allows more.`,
  overloaded: `The AI provider stayed busy for ${TEMPORARY_GIVE_UP_TEXT}. Continue preparing to carry on.`,
  network: 'The AI provider could not be reached. Check the connection, then press Continue preparing.',
  timeout: 'The AI provider took too long three times. Press Continue preparing to try again.',
  'provider error': 'The AI provider returned an error. Press Continue preparing to try again.',
  'app error': APP_FAULT_TEXT,
  'disk full': NOTES_DISK_FULL,
  // A refusal by the Howdunnit account server: one sentence per reason code, keyed `account:<code>` as classifyAgentError names it.
  ...Object.fromEntries(ACCOUNT_REASONS.map((r) => [`account:${r}`, ACCOUNT_SENTENCES[r]])),
  // The build waits out the account's per-minute limit, so it ends on this one only after TEMPORARY_GIVE_UP_MS of it.
  'account:rate_limited': `Your Howdunnit account kept hitting its per-minute limit for ${TEMPORARY_GIVE_UP_TEXT}. Continue preparing to carry on.`,
};

/** The Howdunnit account has no key, model or billing to check, so these say what happened in its own words. */
const ACCOUNT_ERROR_TEXT: Record<string, string> = {
  unreadable: 'The model’s replies could not be used. Continue preparing tries again.',
  'too large': 'This project holds more text than Howdunnit can take in one request.',
  declined:
    'The AI provider declined to write the overview of this project under its safety rules. Press Continue preparing to try again.',
  'request refused': `${ACCOUNT_SENTENCES.request_not_allowed} Continue preparing to try again.`,
};

/** An own address may have no account and no billing behind it: these speak of the server and the address instead. */
const ADDRESS_ERROR_TEXT: Record<string, string> = {
  auth: 'The server refused the key. Check the key and the address in Settings, then press Continue preparing.',
  'no credit':
    'The server says no credit or quota is left for this key. Check the key and the address in Settings, then press Continue preparing.',
  'request refused':
    'The server did not accept the request. Check the address and the model in Settings, then press Continue preparing.',
  network:
    'The server could not be reached. Check that it is running and the address in Settings, then press Continue preparing.',
};

/** A model the key may not use, or that is not at the address: the sentence names what the notes are written with. */
function noModelText(provider: string, model: string): string {
  if (specOf(provider)?.kind === 'address')
    return `The model ${model} was not found, or the address is wrong. Check both in Settings, then press Continue preparing.`;
  // The notes are written with two models: the chosen one, and a smaller one for files and history.
  const small = extractModelFor(provider, model);
  const names =
    small && small !== model ? `the models the notes are written with (${model} and ${small})` : `the model ${model}`;
  return `This key may not use ${names}. Check what it may use in your account with the provider, then press Continue preparing.`;
}

/** The sentence of a build that a provider's error stopped, by the error's category. */
export function errorText(category: string, provider: string, model: string): string {
  if (category === 'model') return noModelText(provider, model);
  const own = isAccountProviderId(provider)
    ? ACCOUNT_ERROR_TEXT[category]
    : specOf(provider)?.kind === 'address'
      ? ADDRESS_ERROR_TEXT[category]
      : undefined;
  return own ?? datedAccountText(category) ?? ERROR_TEXT[category] ?? ERROR_TEXT['provider error'];
}

export const SETTINGS_NOT_WRITTEN = 'The settings page could not be written.';
export const SETTINGS_PARTLY_WRITTEN = 'Part of the settings page could not be written.';

/** A stop in the middle of a build says how far the notes got. */
export const withPages = (base: string, pages: { written: number; planned: number }): string =>
  `${base.replace(/\.$/, '')}. ${pages.written} of ${pages.planned} topics have a page.`;

/** The sentence of a finished build. What the card says on a line of its own (pages the provider declined to write again) is not in it. */
export function finishedMessage(o: {
  pagesThisBuild: number;
  pages: { written: number; planned: number };
  failed: number;
  settingsFailed: boolean;
  /** Some of the closing chapters never came. */
  settingsPartly?: boolean;
  /** Files that could not be gone through. */
  filesUnread?: number;
}): string {
  const lines = [
    `Wrote ${o.pagesThisBuild} ${o.pagesThisBuild === 1 ? 'page' : 'pages'}. ${o.pages.written} of ${o.pages.planned} topics have a page.`,
  ];
  if (o.failed > 0) lines.push(`${o.failed} could not be written.`);
  if (o.settingsFailed) lines.push(SETTINGS_NOT_WRITTEN);
  if (o.settingsPartly) lines.push(SETTINGS_PARTLY_WRITTEN);
  if (o.filesUnread)
    lines.push(`${o.filesUnread} ${o.filesUnread === 1 ? 'file' : 'files'} could not be gone through.`);
  return lines.join(' ');
}
