import { createHash } from 'node:crypto';
import { MEASURED_ON_PROVIDER, rangeText, TYPICAL_PREPARE_MINUTES } from '../../../shared/estimate';
import type { NotesStatus, PrepareDisclosure, Settings } from '../../../shared/types';
import type { Pricing } from '../llm/prices';
import { effectiveAddress, endpointOf, usesCustomAddress } from '../../../shared/provider-endpoints';
import { clean } from '../../brain/model/text';
import { accountAvailable } from '../../../shared/flavour';
import { computerWord } from '../../../shared/platform';
import { isAccountProviderId } from '../../../shared/providers';
import { anthropicSpec } from '../../../shared/provider-specs/anthropic';

// The words of the prepare sheet. They are written here, in the main process, and reach the window through one IPC channel:
// the renderer never supplies the text of what a person agrees to. Keep it in step with docs/privacy-and-consent.md.
// Pure: no Electron, no I/O.

/** The address the user typed for the configured provider (local and compatible providers only), or '' when it has none. The one source for the sheet's fingerprint and the consent record. */
export function configuredEndpoint(s: Settings): string {
  return endpointOf(s, s.llm.provider) ?? '';
}

/** Providers whose destination is an address the user types. */
export const isAddressProvider = usesCustomAddress;

/**
 * Where an address points, for what the sheet may say about it. `thisPc` only for http(s) at localhost, 127.0.0.1 or ::1;
 * anything that does not parse is not this PC. `host` is the host and port only: never a path, a query, a user name or a password.
 */
export function addressTarget(address: string): { thisPc: boolean; host: string | null } {
  try {
    const u = new URL(address.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { thisPc: false, host: null };
    const name = u.hostname.toLowerCase();
    return {
      thisPc: name === 'localhost' || name === '127.0.0.1' || name === '[::1]' || name === '::1',
      host: u.host || null,
    };
  } catch {
    return { thisPc: false, host: null };
  }
}

/** What the sheet's agreement is bound to: the provider, the model that writes the project notes and the endpoint (local and compatible providers). A short hash; no key goes in. */
export function providerFingerprint(i: { providerId: string; model: string; baseURL?: string }): string {
  return createHash('sha256')
    .update(JSON.stringify([i.providerId, i.model, i.baseURL ?? '']))
    .digest('hex')
    .slice(0, 16);
}

/** The words the sheets insert for the Howdunnit account: who is billed, and who receives the data. */
export const ACCOUNT_BILLER = 'Howdunnit';
export const ACCOUNT_DESTINATION = `${anthropicSpec.displayName}, through ${ACCOUNT_BILLER}`;

/** True when the Howdunnit account is the provider: the data goes through Howdunnit's server and no per-call cost is shown to the person. Decided by the provider id, never by a sentence. */
export const billedByOf = (providerId: string): boolean => isAccountProviderId(providerId);

/** A project name safe to show on one line: control characters become spaces, at most 80 characters. */
export const cleanProjectName = (s: string): string => clean(s, 80) || 'this project';

export interface DisclosureInfo {
  providerId: string;
  /** The provider's display name. */
  providerName: string;
  pricing: Pricing;
  /** The address typed for the provider (local and compatible providers); empty or absent means the default. Decides whether "on this PC" may be said. */
  endpoint?: string;
  /** macOS says Mac. Absent keeps the Windows word, which is what the existing sheets say. */
  platform?: string;
}

/** Is the provider's model said to run on this PC? Only a locally priced (free) provider whose effective address is this PC. */
function runsHere(i: DisclosureInfo): boolean {
  return (
    i.pricing === 'free' &&
    (!isAddressProvider(i.providerId) || addressTarget(effectiveAddress(i.providerId, i.endpoint ?? '')).thisPc)
  );
}

/**
 * The host to name when a provider called at an address the user typed points at a machine that is not this PC, or null for a hosted
 * provider and for an address on this PC. The one rule behind both sheets: the prepare sheet (for a locally priced provider) and the meeting sheet.
 */
export function remoteHost(providerId: string, endpoint: string): string | null {
  if (!isAddressProvider(providerId)) return null;
  const target = addressTarget(effectiveAddress(providerId, endpoint));
  return target.thisPc ? null : (target.host ?? 'the address you set');
}

/** True when a provider called at an address the user typed (or its default) points at this PC. A hosted provider is never here. */
export function addressIsThisPc(providerId: string, endpoint: string): boolean {
  return isAddressProvider(providerId) && addressTarget(effectiveAddress(providerId, endpoint)).thisPc;
}

/** The address to name when a locally priced provider points at another machine, or null when it is this PC or not such a provider. */
function otherMachine(i: DisclosureInfo): string | null {
  if (i.pricing !== 'free' || runsHere(i)) return null;
  return remoteHost(i.providerId, i.endpoint ?? '') ?? 'the address you set';
}

export interface Disclosure {
  /** Four sentences, in order: read, sent or used, kept, secrets. The layer shown first; `lines` is the full list. */
  summary: string[];
  /** What is read and where it goes, in the order the sheet shows it. No leading dash. */
  lines: string[];
  /** What a project costs and how long it takes, for the sheet: a lead-in, a short list and a quieter note. */
  estimate: Estimate;
}

/** The estimate as the sheet draws it: a lead-in line, a list of items and one note under the list. */
export interface Estimate {
  lead: string;
  items: string[];
  note: string;
}

/** "Anthropic (Claude)" is shown as "Anthropic" where the sentence names who bills. */
function apiName(providerName: string): string {
  return providerName.replace(/\s*\([^)]*\)\s*$/, '');
}

/**
 * No dollar figure is given before a build. What a build costs follows the amount of code (one preparation measured so far:
 * 444 files, 2.46 dollars), which is not known on the sheet.
 */
function costItem(i: DisclosureInfo): string {
  if (billedByOf(i.providerId)) return `Cost: included in your ${ACCOUNT_BILLER} account`;
  const other = otherMachine(i);
  if (other) return `Cost: none tracked, the model runs at ${other}`;
  if (i.pricing === 'free') return `Cost: none, the model runs on this ${computerWord(i.platform ?? 'win32')}`;
  if (i.pricing === 'unknown') return 'Cost: unknown, no price list for this provider';
  return `Cost: billed by ${apiName(i.providerName)}. More code costs more`;
}

/** The measured time, with the files it was measured on; the card's time left follows the project's own (`estimate.ts`). */
function timeItem(i: DisclosureInfo): string {
  const { min, max, filesMin, filesMax } = TYPICAL_PREPARE_MINUTES;
  const base = `Time: about ${rangeText(min, max)} minutes for ${rangeText(filesMin, filesMax)} files`;
  if (billedByOf(i.providerId) || (i.providerId === MEASURED_ON_PROVIDER && i.pricing === 'known')) return base;
  return i.pricing === 'free'
    ? `${base} (measured on Claude); a local model can take longer`
    : `${base} (measured on Claude)`;
}

function estimate(i: DisclosureInfo): Estimate {
  return {
    lead: 'What preparing takes:',
    items: [costItem(i), timeItem(i)],
    note: 'You can press Stop at any time.',
  };
}

/**
 * The agreement names no provider, so a change in Settings is followed without asking again. Only a build with a choice of providers says
 * so: the Store build offers the Howdunnit account alone.
 */
function changeOfProviderLines(): string[] {
  return accountAvailable()
    ? []
    : ['If you change the AI provider in Settings, the new one is used without asking again.'];
}

/** What the person agrees to when they press "Prepare project". */
export function disclosure(i: DisclosureInfo): Disclosure {
  const account = billedByOf(i.providerId);
  const local = runsHere(i);
  const other = otherMachine(i);
  const word = computerWord(i.platform ?? 'win32');
  // Who receives the data: for the account the service underneath and Howdunnit, else the provider, with its host on another machine.
  const to = account ? ACCOUNT_DESTINATION : other ? `${i.providerName} at ${other}` : i.providerName;
  return {
    summary: [
      `Read on this ${word}: this folder's code, Git history, and Claude Code and Cursor chats.`,
      local
        ? `Used by ${to} on this ${word}: the code and that history, to write the project notes. Each question uses the parts it needs.`
        : `Sent to ${to}: the code and that history, to write the project notes. Each question sends the parts it needs.`,
      `Kept on this ${word}: the project notes and the index.`,
      `Common key and password formats are taken out of the code and history first. Unusual ones can be missed. Questions ${local ? 'are used' : 'go'} as you type them.`,
    ],
    lines: [
      `To write the notes, ${to} gets this project's code, settings, commit messages, and Claude Code and Cursor chats.`,
      `With each question, ${to} gets the question, matching lines of code and settings, and parts of the notes and history.`,
      local
        ? 'Catching up on changes uses the changed files, files related to them, and new history. After large changes it uses all the code and settings again.'
        : 'Catching up on changes sends the changed files, files related to them, and new history. After large changes it sends all the code and settings again.',
      `Short records of decisions found in the history are kept on this ${word} with the notes.`,
      ...changeOfProviderLines(),
      'Remove project deletes the notes and the index.',
    ],
    estimate: estimate(i),
  };
}

/** Shown when there is no finished index (or no consent) yet. The one reason "Prepare project" is not blocked: preparing reads first. Compare with this constant, never with the sentence. */
export const PREPARE_FIRST = 'Prepare the project first.';

/** Shown wherever work is refused or stopped because a meeting is running. One sentence, one constant. */
export const MEETING_RUNNING = 'A meeting is running. Try again when it ends.';

/** Shown on the prepare sheet when the AI provider changed after the sheet was opened. */
export const PROVIDER_CHANGED_ON_SHEET = 'The AI provider changed. Cancel, then prepare the project again.';
/** The provider, model or address changed in Settings while the folder was read, so nothing was agreed or sent. */
export const PROVIDER_CHANGED_WHILE_READING =
  'The AI provider changed, so nothing was sent. Press Prepare project again.';

/**
 * Everything the sheet shows, from what main knows: the project, the configured provider, the pricing and the project's notes status.
 */
export function prepareDisclosure(i: {
  projectName: string;
  providerId: string;
  providerName: string;
  pricing: Pricing;
  fingerprint: string;
  endpoint?: string;
  notes: Pick<NotesStatus, 'consent' | 'blocked'>;
  platform?: string;
}): PrepareDisclosure {
  const d = disclosure({
    providerId: i.providerId,
    providerName: i.providerName,
    pricing: i.pricing,
    platform: i.platform ?? process.platform,
    ...(i.endpoint ? { endpoint: i.endpoint } : {}),
  });
  return {
    projectName: cleanProjectName(i.projectName),
    providerId: i.providerId,
    providerName: i.providerName,
    summary: d.summary,
    lines: d.lines,
    estimate: d.estimate,
    fingerprint: i.fingerprint,
    pricing: i.pricing,
    hasConsent: i.notes.consent?.on === true,
    blocked: i.notes.blocked === PREPARE_FIRST ? null : i.notes.blocked,
  };
}
