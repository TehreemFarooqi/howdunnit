import { createHash } from 'node:crypto';
import { MEASURED_ON_PROVIDER, TYPICAL_PREPARE_MINUTES } from '../../../shared/estimate';
import type { NotesStatus, PrepareDisclosure, Settings } from '../../../shared/types';
import type { Pricing } from '../llm/prices';
import { effectiveAddress, endpointOf, usesCustomAddress } from '../../../shared/provider-endpoints';
import { clean } from '../../brain/model/text';
import { accountAvailable } from '../../../shared/flavour';
import { isAccountProviderId } from '../../../shared/providers';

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

/** The words the sheets insert for the Howdunnit account: who is billed, the server the data goes through, and who receives it from there. */
export const ACCOUNT_BILLER = 'Howdunnit';
export const ACCOUNT_UPSTREAM = 'Anthropic';
export const ACCOUNT_SERVER = "Howdunnit's server";

/** True when the Howdunnit account is the provider: the data goes through Howdunnit's server and Howdunnit is billed. Decided by the provider id, never by a sentence. */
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

/** The added line about decision records. Reading history can run on a later build. */
function decisionsLine(): string {
  return 'Decisions are also looked for in that history, and a short record of each decision found is stored on this PC. Reading history can run again on a later build when new history exists.';
}

/** The project notes are a map of the functionalities of the project. They send no new kind of data; their size, and so their cost, grows with the project. */
function mapLine(i: DisclosureInfo): string {
  const size =
    i.pricing === 'known'
      ? 'Their size, and so their cost, grows with the project.'
      : 'Their size grows with the project.';
  return `The project notes are a map of the functionalities of this project, with a page for each, a page on its settings and a page on how the whole system works. ${size} They send no new kind of data: the same redacted files and history, read in more steps.`;
}

/** "Anthropic (Claude)" is shown as "Anthropic" where the sentence names who bills. */
function apiName(providerName: string): string {
  return providerName.replace(/\s*\([^)]*\)\s*$/, '');
}

/**
 * No dollar figure is given before a build. What a build costs follows the number of features the map finds (about $0.15 to $0.45 a feature on
 * the five measured Claude builds, and about $0.44 a feature on one OpenAI build of 41 features), and that number is not known until the map is made.
 * The card shows the spend as the build runs, from the tokens each call used (`prices.ts`).
 */
function costItem(i: DisclosureInfo): string {
  if (billedByOf(i.providerId))
    return `Cost: billed by ${ACCOUNT_BILLER}, against your plan. It grows with the number of features in the project, and the card shows the spend as the build runs`;
  const other = otherMachine(i);
  if (other) return `Cost: none tracked, the model runs at ${other}, which is not this PC`;
  if (i.pricing === 'free') return 'Cost: none, the model runs on this PC';
  if (i.pricing === 'unknown') return "Cost: this endpoint's prices are unknown, so no spend is shown";
  return `Cost: billed by ${apiName(i.providerName)} for what the build uses. It grows with the number of features in the project, and the card shows the spend as the build runs`;
}

/** The measured time, with the feature counts it was measured on; the card's time left follows the features once the map has them (`estimate.ts`). */
function timeItem(i: DisclosureInfo): string {
  const { min, max, featuresMin, featuresMax } = TYPICAL_PREPARE_MINUTES;
  const base = `Time to be ready for answering: ${min} to ${max} minutes for the projects we measured, which had ${featuresMin} to ${featuresMax} features; more features take longer, and the card shows the time left once they are known`;
  if (i.providerId === MEASURED_ON_PROVIDER && i.pricing === 'known') return base;
  return i.pricing === 'free'
    ? `${base} (measured on Claude); a local model can take longer`
    : `${base} (measured on Claude)`;
}

function estimate(i: DisclosureInfo): Estimate {
  if (billedByOf(i.providerId))
    return {
      lead: 'What preparing takes:',
      items: [costItem(i), timeItem(i)],
      note: `A build runs until it is done or you press Stop. ${ACCOUNT_BILLER} counts what it uses against your plan.`,
    };
  return {
    lead: 'What preparing takes:',
    items: [costItem(i), timeItem(i)],
    note: "A build runs until it is done or you press Stop. Your provider's bill is the real figure.",
  };
}

/**
 * The agreement names no provider, so a change in Settings is followed without asking again. The one exception is the Howdunnit account,
 * which exists in the Store build only: choosing it asks first, so only that build says so.
 */
function changeOfProviderLine(): string {
  const base =
    'If you change the AI provider in Settings, the new one is used from then on, for builds and for answers, without asking again.';
  return accountAvailable()
    ? `${base} Choosing the Howdunnit account is the exception: it asks you to confirm first.`
    : base;
}

/** What the person agrees to when they press "Prepare project". */
export function disclosure(i: DisclosureInfo): Disclosure {
  const account = billedByOf(i.providerId);
  // The account has no provider name to show: the data goes through Howdunnit's server to Anthropic.
  const provider = account ? `${ACCOUNT_SERVER}, which passes it on to ${ACCOUNT_UPSTREAM}` : i.providerName;
  const local = runsHere(i);
  const other = otherMachine(i);
  return {
    summary: [
      'Read on this PC: the code, the git history and the Claude Code and Cursor history of this folder.',
      account
        ? `Sent through ${ACCOUNT_SERVER} to ${ACCOUNT_UPSTREAM}: redacted code and that history, to write the project notes.`
        : other
          ? `Sent to your AI provider, now ${provider} at ${other}: redacted code and that history, to write the project notes.`
          : local
            ? `Used by your AI provider, now ${provider}, on this PC: redacted code and that history, to write the project notes.`
            : `Sent to your AI provider, now ${provider}: redacted code and that history, to write the project notes.`,
      `Kept on this PC: the project notes and the index. Questions you ask later ${account ? `send redacted excerpts the same way, through ${ACCOUNT_SERVER} to ${ACCOUNT_UPSTREAM}` : other ? 'send redacted excerpts to that address' : local ? 'use the same local model' : 'send redacted excerpts to your provider'}.`,
      'Secrets are removed in common key and password formats.',
    ],
    lines: [
      'This folder is read on this PC: its code, its git history and the Claude Code and Cursor history for this folder.',
      `Its redacted code and its Claude Code and Cursor history are sent to ${provider} to write the project notes: how it is built, run and deployed, and how each feature works.`,
      `Copies of this project's files, with secrets removed, go to ${provider} while the project notes are written.`,
      `This folder's Claude Code and Cursor history (conversations and commit messages) is also sent to ${provider}, so the project notes can say why things were built a certain way.`,
      decisionsLine(),
      mapLine(i),
      'The project notes are kept on this PC, in the project index. Nothing else is sent while they are written.',
      `Once written, the project notes go with each question to ${provider}, together with redacted history excerpts: a few with any question, more with a question about why something was built. Code goes only where a decision record rests on a comment in the code: the redacted lines of that comment.`,
      changeOfProviderLine(),
      'Secret removal covers common key and password formats. It can miss others.',
      'Remove project, on the project card, deletes the project notes together with the project index.',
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
  'The AI provider changed while this project was read, so nothing was sent. Press Prepare project to see where it would go.';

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
}): PrepareDisclosure {
  const d = disclosure({
    providerId: i.providerId,
    providerName: i.providerName,
    pricing: i.pricing,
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
