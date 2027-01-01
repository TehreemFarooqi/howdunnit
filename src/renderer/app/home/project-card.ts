import type { CatchUpResult, IndexProgress, NotesNeeds, NotesStatus, ProjectInfo } from '../../../shared/types';
import { plural } from '../../common/format';
import {
  ACCOUNT_CARD_LINES,
  ACCOUNT_PROVIDER_NAME,
  isAccountFailure,
  type AccountBlock,
} from '../account/account-view';
import { backgroundLine, progressView, type ProgressView } from './progress-rows';

export type CardStatus =
  | 'loading'
  | 'ready'
  | 'preparing'
  | 'reading'
  | 'stopped'
  | 'folder-missing'
  | 'out-of-date'
  | 'not-finished'
  | 'history-left'
  | 'not-prepared'
  | 'not-read'
  | 'unavailable';

export type FixKind = 'catch-up' | 'continue' | 'history' | 'prepare' | 'read';

/**
 * What a fix does. The ones that need consent that has not been given open the prepare sheet; the card never writes consent itself.
 * `continue` and `history` only carry on a build under consent that was already given (`history` in a project that is ready), and `catch-up` is the one catch-up action (read again, then rewrite
 * what went out of date under the consent already given).
 */
export const FIX_ACTION: Readonly<Record<FixKind, 'sheet' | 'build' | 'catch-up'>> = {
  prepare: 'sheet',
  read: 'sheet',
  continue: 'build',
  history: 'build',
  'catch-up': 'catch-up',
};

export interface CardMenu {
  whatWasRead: boolean;
  /** Always offered; main refuses with a fixed sentence while the project is being read or prepared. */
  remove: boolean;
}

export interface CardView {
  status: CardStatus;
  statusText: string;
  facts: string | null;
  /** The rows of a read or a build before the project is ready, shown with data-testid="connect-progress". Null when nothing is running. */
  progress: ProgressView | null;
  /** The quiet line for a build still running after the project is ready, or null. */
  background: string | null;
  /** NotesStatus.blocked when it matters for the action shown. */
  blocked: string | null;
  /** The line under the facts says why the fix is greyed, so `blocked` is left out and the button is described by that line. */
  fixSaysWhy?: true;
  /** Why the last prepare did not start (main stored it with reason 'not-started'); shown in a prepare state until the next action. Null otherwise. */
  reason: string | null;
  /** How the last run of a stopped card ended: the sentence main wrote, drawn under the facts line. `error` is decided from the reason code. Null on every card that is not stopped. */
  stoppedLine: { text: string; error: boolean } | null;
  /** Start meeting, for every project that has a finished index (active or not), or nothing. A project being read or prepared for the first time has none yet. */
  start: 'start' | 'none';
  startDisabled: boolean;
  /** `ariaLabel` is set where the label alone does not say which project. */
  fix: null | { kind: FixKind; label: string; ariaLabel?: string; disabled: boolean };
  /** The "Ask a question" link. */
  ask: boolean;
  askDisabled: boolean;
  /** The display name of the AI provider when no answers key is usable and something on this card needs one; the card says so and disables what needs it. Null otherwise. */
  keyMissing: string | null;
  /** What is missing when `keyMissing` is set: a stored key, or a model. Null with it. */
  keyNeeds: NotesNeeds | AccountBlock | null;
  /** Which Stop is offered: the one that ends the reading of the folder, the one that ends a running build (it keeps what was written), or none. */
  stop: 'index' | 'build' | null;
  menu: CardMenu;
}

const NO_MENU: CardMenu = { whatWasRead: false, remove: true };

const TOPIC_KINDS = ['feature'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `D Mon`, with the year added when it is not the current one. Written by hand: the short form of September differs between locales. */
function dateText(ms: number, now: Date): string {
  const d = new Date(ms);
  const base = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

/** The one sentence under the path: what the notes hold and when they were written, or what the index read. */
export function factsLine(p: ProjectInfo, n: NotesStatus | null, now: Date = new Date()): string | null {
  // Pages without an agreement on record (none, off, a record that cannot be read, or one that does not cover the history) are not project notes that answers can use: say only what was read.
  if (n && n.notes.length > 0 && n.consent?.on === true) {
    // The settings page is kept as a page of its own; it is not a feature.
    const topics = n.notes.filter((x) => TOPIC_KINDS.includes(x.kind) && x.id !== 'settings').length;
    const newest = Math.max(...n.notes.map((x) => x.updatedAt));
    const from = p.summary ? ` from ${plural(p.summary.codeFiles, 'file')}` : '';
    return `${plural(topics, 'feature')}${from}. Project notes written ${dateText(newest, now)}.`;
  }
  if (p.summary) return `${plural(p.summary.codeFiles, 'file')} read.`;
  return null;
}

/** The date part of the facts line ("13 Nov"), or null when the line has none. */
export const builtDateOf = (facts: string | null): string | null =>
  facts?.match(/Project notes written (.+)\.$/)?.[1] ?? null;

const changedFiles = (n: number): string => plural(n, 'changed file');

/** What the card remembers from the moment of the click: the last build result then. A status that still holds it is older than the click. */
export interface CatchUpClick {
  last: NotesStatus['last'];
}

/** True when the status is newer than the click: a build is running, or its last result is not the one the click saw. No click given means no guard. */
const statusIsNew = (n: NotesStatus | null, click: CatchUpClick | undefined): boolean => {
  if (n === null) return false;
  if (click === undefined || n.running) return true;
  return JSON.stringify(n.last) !== JSON.stringify(click.last);
};

const finishedWell = (n: NotesStatus): boolean =>
  n.last !== null && (n.last.reason === 'finished' || n.last.reason === 'nothing-to-do');

/** Whether the build read history: a model call over it ended, before or after the project was ready. */
const historyWasRead = (last: NonNullable<NotesStatus['last']>): boolean =>
  last.stages?.some((s) => (s.name === 'decisions' || s.name === 'history') && s.steps > 0) === true;

/**
 * The one result line of a catch-up, from the result main built and the notes status now. Null before any catch-up. After a build was
 * started the line says only what was read until a status newer than the click (`click`) has arrived, so the previous build's page count
 * is never shown; the progress line shows while the build runs. The page count is what the build reports it stored. A count of none is
 * not said, and there is no line (so no tick) where history was only refused: the card says why.
 */
export function catchUpLine(
  r: CatchUpResult | null,
  n: NotesStatus | null,
  builtDate: string | null,
  click?: CatchUpClick,
): string | null {
  // Code that was not read has its reason on the card already (the project's summary).
  if (r === null || r.cancelled === true || r.codeUnread === true) return null;
  const nothing = builtDate ? `Nothing changed since ${builtDate}.` : 'Nothing changed.';
  const read = r.changedFiles === 0 ? null : `Read ${changedFiles(r.changedFiles)}.`;
  if (r.blocked !== null) return read === null ? r.blocked : `${read} ${r.blocked}`;
  if (r.off) return read === null ? nothing : `${read} No pages were rewritten.`;
  if (!r.started) return read ?? nothing;
  if (n === null || n.running || n.last === null || !statusIsNew(n, click)) return read;
  const done = [
    read,
    historyWasRead(n.last) ? `Read ${n.pendingHistory > 0 ? 'some of the history' : 'the new history'}.` : null,
    n.last.written > 0
      ? `Updated ${plural(n.last.written, 'page')}${finishedWell(n) ? '' : ' before it stopped'}.`
      : null,
  ].filter((part) => part !== null);
  if (done.length > 0) return done.join(' ');
  return finishedWell(n) && !n.last.historyStop ? nothing : null;
}

/** The finished tick: only for a started catch-up whose new status is not running and whose build finished or had nothing to do. */
export function catchUpTick(r: CatchUpResult | null, n: NotesStatus | null, click?: CatchUpClick): boolean {
  if (r === null || !r.started || r.off || r.blocked !== null || n === null || n.running) return false;
  return statusIsNew(n, click) && finishedWell(n);
}

function menuFor(p: ProjectInfo): CardMenu {
  return {
    whatWasRead: p.summary !== null,
    remove: true,
  };
}

/** Everything a card shows, from the project entry and its notes status. Pure: the card only draws this. */
export const STATUS_UNAVAILABLE = "Howdunnit could not read this project's status. Restart Howdunnit to try again.";

/** `statusFailed`: the notes status of this project failed to load on several polls in a row. `now` is epoch milliseconds, for the time left. */
export function cardView(
  p: ProjectInfo,
  n: NotesStatus | null,
  progress: IndexProgress | null,
  statusFailed = false,
  now: number = Date.now(),
  /** The account cannot be used now (signed out, stopped, paused, unreachable): the same greying as a missing key, with its own short line. */
  accountBlock: AccountBlock | null = null,
): CardView {
  const base = withCodeProblem(cardViewBase(p, n, progress, statusFailed, now), p, n);
  return accountBlock !== null ? withAccountRule(base, accountBlock) : withKeyRule(base, n);
}

/**
 * The last read could not read the code: the card says why, whatever else it says. A sentence stored as why nothing
 * started is this one already, or a newer one.
 */
function withCodeProblem(v: CardView, p: ProjectInfo, n: NotesStatus | null): CardView {
  const problem = p.summary?.codeProblem;
  // While a read or a build runs, the summary is of the read before it; a missing folder has its own line.
  if (!problem || n === null || ['reading', 'preparing', 'folder-missing'].includes(v.status)) return v;
  // Continue preparing goes on from the code an earlier read stored. With none there, only reading again (Catch up, under
  // the same agreement) can help, and the line that names Continue preparing goes.
  const empty = p.summary?.nothingRead && (v.fix?.kind === 'continue' || v.fix?.kind === 'history');
  const read =
    empty && ['stopped', 'not-finished', 'history-left'].includes(v.status)
      ? { ...v, stoppedLine: null, fix: { ...v.fix!, kind: 'catch-up' as const, label: 'Catch up on changes' } }
      : v;
  if (v.reason !== null || n.last?.reason === 'not-started') return read;
  return { ...read, reason: problem };
}

/**
 * No usable answers key: what needs one (Start meeting, Ask a question, the fix, whatever the sheet it opens) is disabled and the card says why
 * in a short line (Home's banner names the provider). That line replaces the blocked sentence and a stored did-not-start reason, which would
 * say the same thing or a stale one. Only when something on the card is disabled by it.
 */
function withAccountRule(v: CardView, block: AccountBlock): CardView {
  if (v.start === 'none' && v.fix === null && !v.ask) return v;
  return {
    ...v,
    keyMissing: ACCOUNT_PROVIDER_NAME,
    keyNeeds: block,
    blocked: null,
    reason: null,
    stoppedLine: null,
    startDisabled: v.startDisabled || v.start === 'start',
    askDisabled: v.ask,
    fix: v.fix === null ? null : { ...v.fix, disabled: true },
  };
}

function withKeyRule(v: CardView, n: NotesStatus | null): CardView {
  if (n === null || !n.needsKey || (v.start === 'none' && v.fix === null && !v.ask)) return v;
  return {
    ...v,
    keyMissing: n.keyProvider,
    keyNeeds: n.needs,
    blocked: null,
    reason: null,
    stoppedLine: null,
    startDisabled: v.startDisabled || v.start === 'start',
    askDisabled: v.ask,
    fix: v.fix === null ? null : { ...v.fix, disabled: true },
  };
}

/** The short red lines of a card that cannot work without an answers key or model; the sentence that names the provider is the banner on Home. */
export const KEY_NEEDED_LINE = 'Needs an API key.';
export const MODEL_NEEDED_LINE = 'Needs a model.';
export const SIGN_IN_NEEDED_LINE = 'Needs a sign-in.';
const CARD_LINES: Record<NotesNeeds | AccountBlock, string> = {
  key: KEY_NEEDED_LINE,
  model: MODEL_NEEDED_LINE,
  'sign-in': SIGN_IN_NEEDED_LINE,
  ...ACCOUNT_CARD_LINES,
};
/** The card lines that say where things stand (sign in, stopped, paused) rather than what failed: drawn muted, not as errors. */
export const isNeutralNeed = (needs: NotesNeeds | AccountBlock): boolean =>
  needs === 'sign-in' || (needs !== 'key' && needs !== 'model' && !isAccountFailure(needs));
export const needsCardLine = (needs: NotesNeeds | AccountBlock): string => CARD_LINES[needs];

/** The one sentence on Home (and on the Ask view) when no answers provider is usable. */
export const needsBannerLine = (needs: NotesNeeds, provider: string): string =>
  needs === 'key'
    ? `Add an API key for ${provider} to use your projects.`
    : needs === 'sign-in'
      ? `Sign in to your ${provider} to use your projects.`
      : `Choose a model for ${provider} to use your projects.`;

/** What the banner says is missing and for which provider, or null when it shows nothing. The flag is the same for every project, so any loaded status answers; statuses still loading (null) are skipped. */
export function homeKeyBanner(
  statuses: ReadonlyArray<NotesStatus | null>,
): { needs: NotesNeeds; provider: string } | null {
  const n = statuses.find((s) => s !== null && s.needs !== null);
  return n && n.needs ? { needs: n.needs, provider: n.keyProvider } : null;
}

/**
 * The stop reasons that are something went wrong or something is missing, so the line under a stopped card is an error. Decided from the
 * code, never from the sentence. `consent` is one: a stopped card is drawn only under an agreement that is on, so the stop is seen there
 * when the agreement no longer covers the history, and the user has to agree again. The others are an end the user chose or a limit that was set (a stop
 * for a meeting, a change of provider, the project being read), and read as ordinary text.
 */
export const ERROR_STOP_REASONS: ReadonlySet<string> = new Set([
  'error',
  'key',
  'no-tools',
  'no-model',
  'not-indexed',
  'not-started',
  'consent',
]);

/** The line under a stopped card's facts, or null when the run said nothing worth a line (the user stopped it: the word Stopped says it). */
export function stoppedLine(last: NonNullable<NotesStatus['last']>): CardView['stoppedLine'] {
  if (last.reason === 'cancelled' || !last.message) return null;
  return { text: last.message, error: ERROR_STOP_REASONS.has(last.reason) };
}

export const HISTORY_UNREAD_LINE = 'The history was not read to the end.';

/** Pieces that were tried twice and are left out until they change. Offers nothing: no button reads them again. */
const historyLeftOutLine = (pieces: number): string | null =>
  pieces > 0 ? `${plural(pieces, 'piece')} of history could not be read after two tries.` : null;

/** The line for what the notes are known to lack, or null when they lack nothing. */
export function leftOutLine(leftOut: NotesStatus['leftOut']): string | null {
  if (!leftOut) return null;
  const { files, parts, outdated } = leftOut;
  const lines: string[] = [];
  if (files > 0)
    lines.push(
      `${plural(files, 'file')} ${files === 1 ? 'was' : 'were'} left out, because the AI provider gave nothing usable for ${files === 1 ? 'it' : 'them'}. ${files === 1 ? 'Its' : 'Their'} code is still used in answers.`,
    );
  if (parts > 0) lines.push(`The AI provider declined to write ${plural(parts, 'part')} of the project notes.`);
  if (outdated > 0)
    lines.push(
      `The AI provider declined to write ${plural(outdated, 'page')} again, so ${outdated === 1 ? 'it stays' : 'they stay'} out of date.`,
    );
  return lines.join(' ');
}

/** An ordinary line under the facts, or none. */
const plainLine = (...texts: Array<string | null>): CardView['stoppedLine'] => {
  const text = texts.filter(Boolean).join(' ');
  return text ? { text, error: false } : null;
};

export const FOLDER_MISSING_LINE =
  'The folder was moved, renamed or deleted. Put it back where it was, or remove the project and add the folder again.';
export const NOTES_INCOMPLETE_LINE = 'The project notes are not complete. Press Continue preparing to finish them.';
export const READ_CUT_OFF_LINE = 'There is no finished reading of this folder. Press Prepare project to read it.';

/** The stored reason a prepare did not start, or null. */
const notStartedReason = (n: NotesStatus): string | null =>
  n.last?.reason === 'not-started' && n.last.message ? n.last.message : null;

/** The project notes can be used, as main decides it (`NotesStatus.usable`), so Start meeting stays on its card while a later run adds to it. */
const hasNotes = (n: NotesStatus | null): boolean => n?.usable === true;

/**
 * The facts line while progress rows are shown. A project with usable notes keeps it, because it says what a meeting would use right now.
 * Otherwise it would hold only the file count, which the first progress row already carries, so it is left out.
 */
const factsDuringRun = (facts: string | null): string | null => (builtDateOf(facts) !== null ? facts : null);

function cardViewBase(
  p: ProjectInfo,
  n: NotesStatus | null,
  progress: IndexProgress | null,
  statusFailed: boolean,
  now: number,
): CardView {
  const base = {
    facts: factsLine(p, n),
    progress: null,
    background: null,
    blocked: null,
    reason: null,
    stoppedLine: null,
    startDisabled: false,
    fix: null,
    ask: false,
    askDisabled: false,
    keyMissing: null,
    keyNeeds: null,
    stop: null,
  };
  if (!p.folderExists) {
    return {
      ...base,
      status: 'folder-missing',
      statusText: 'Folder not found',
      facts: null,
      stoppedLine: { text: FOLDER_MISSING_LINE, error: true },
      start: 'none',
      menu: NO_MENU,
    };
  }
  // A running build wins over a reading flag.
  if (p.indexing && n?.running !== true) {
    return {
      ...base,
      status: 'reading',
      statusText: 'Reading the project',
      progress: progressView(p, n, progress, now),
      // The rows carry the file count, so a line of only that is left out; the line about usable notes stays (see factsDuringRun).
      facts: factsDuringRun(base.facts),
      // A meeting has nothing to use until notes exist: a first read has no Start meeting. A later read of a project with notes keeps it, disabled.
      start: hasNotes(n) ? 'start' : 'none',
      startDisabled: true,
      stop: 'index',
      menu: NO_MENU,
    };
  }
  // Nothing in an index of another version can be used or read again: the sentence says what helps.
  if (p.indexProblem) {
    return {
      ...base,
      status: 'unavailable',
      statusText: 'Not available',
      reason: p.indexProblem,
      start: 'none',
      menu: NO_MENU,
    };
  }
  if (n === null && statusFailed) {
    return {
      ...base,
      status: 'unavailable',
      statusText: 'Not available',
      blocked: STATUS_UNAVAILABLE,
      start: 'none',
      menu: { ...NO_MENU, whatWasRead: p.summary !== null },
    };
  }
  if (n === null) return { ...base, status: 'loading', statusText: '', start: 'none', menu: NO_MENU };
  const menu = menuFor(p);
  if (n.running && n.progress?.ready === true && n.notes.length > 0) {
    // The guide and the files are in: the project is ready while the rest of the history keeps being read.
    return {
      ...base,
      status: 'ready',
      statusText: 'Ready',
      background: backgroundLine(n),
      start: 'start',
      ask: true,
      stop: 'build',
      menu,
    };
  }
  if (n.running) {
    return {
      ...base,
      status: 'preparing',
      statusText: 'Preparing',
      progress: progressView(p, n, null, now),
      facts: factsDuringRun(base.facts),
      start: hasNotes(n) ? 'start' : 'none',
      startDisabled: true,
      stop: 'build',
      menu,
    };
  }
  if (!p.indexed) {
    const reason = notStartedReason(n) ?? p.summary?.codeProblem ?? null;
    return {
      ...base,
      status: 'not-read',
      statusText: p.hasIndexFile ? 'Reading did not finish' : 'Not read yet',
      reason,
      stoppedLine: reason === null && p.hasIndexFile ? plainLine(READ_CUT_OFF_LINE) : null,
      start: 'none',
      // Interim label: the action is completed by the prepare sheet.
      fix: { kind: 'read', label: 'Prepare project', disabled: false },
      menu,
    };
  }
  const blocked = n.blocked;
  const fix = (kind: Exclude<FixKind, 'read'>, label: string): NonNullable<CardView['fix']> => ({
    kind,
    label,
    disabled: blocked !== null,
  });
  // Asking and Start meeting only where the project notes can be used (main's rule, `usable`): the agreement is on and a page exists.
  const common = { ...base, start: n.usable ? ('start' as const) : ('none' as const), ask: n.usable, blocked, menu };
  // No usable agreement on record (never given, off, unreadable, or one that does not cover the history), with pages or without: read, not prepared. The sheet is the way in.
  if (n.consent?.on !== true)
    return {
      ...common,
      reason: notStartedReason(n),
      status: 'not-prepared',
      statusText: 'Not prepared',
      fix: fix('prepare', 'Prepare project'),
    };
  if (n.last && n.last.reason !== 'finished' && n.last.reason !== 'nothing-to-do') {
    return {
      ...common,
      status: 'stopped',
      statusText: 'Stopped',
      stoppedLine: stoppedLine(n.last),
      fix: fix('continue', 'Continue preparing'),
    };
  }
  if (n.notes.length === 0) {
    // Consent is on but there are no notes (deleted, never written, or lost): not Ready. The build starts with the consent already given.
    const read = p.summary ? `${plural(p.summary.codeFiles, 'file')} read. ` : '';
    return {
      ...common,
      status: 'not-prepared',
      statusText: 'Not prepared',
      facts: `${read}No project notes yet.`,
      fix: fix('continue', 'Prepare project'),
    };
  }
  const leftOut = leftOutLine(n.leftOut);
  // On a card with a button of its own that reads the history too, main's reason is left out: it names Read the rest.
  const unread = n.pendingHistory > 0 ? HISTORY_UNREAD_LINE : null;
  if (n.notes.some((x) => x.status === 'stale')) {
    return {
      ...common,
      status: 'out-of-date',
      statusText: 'Out of date',
      stoppedLine: plainLine(leftOut, unread),
      fix: fix('catch-up', 'Catch up on changes'),
    };
  }
  // Pages missing, no page stale and no stop record: a build that ended without some of them, one that was cut off (a crash,
  // a closed app), or code read since. It is not out of date; it is not complete.
  if (n.missing > 0)
    return {
      ...common,
      status: 'not-finished',
      statusText: 'Not finished',
      stoppedLine: plainLine(n.last?.incomplete ? n.last.message : null, NOTES_INCOMPLETE_LINE, leftOut, unread),
      fix: fix('continue', 'Continue preparing'),
    };
  // History left unread, in a project that can be used. Main says why where it knows; a closed app left no reason.
  if (unread) {
    // The meeting's own sentence on the card says what `blocked` would say again.
    const meeting = n.last?.historyStop?.code === 'meeting' && blocked !== null;
    // While the account holds the history back, the one thing to do is to catch up on the code, which asks for the
    // history too.
    const waits = n.last?.historyStop?.code === 'account:history_waits';
    return {
      ...common,
      ...(meeting ? { blocked: null, fixSaysWhy: true as const } : {}),
      status: 'history-left',
      statusText: 'Ready',
      stoppedLine: plainLine(unread, n.last?.historyStop?.message ?? null, leftOut),
      fix: waits
        ? fix('catch-up', 'Catch up on changes')
        : { ...fix('history', 'Read the rest'), ariaLabel: `Read the rest of the history of ${p.name}` },
    };
  }
  return {
    ...common,
    status: 'ready',
    statusText: 'Ready',
    stoppedLine: plainLine(leftOut, historyLeftOutLine(n.historyLeftOut ?? 0)),
    fix: fix('catch-up', 'Catch up on changes'),
  };
}

export type StopKind = 'index' | 'build';

/** The two calls a Stop can make: the build stop and the read stop. */
export interface StopApi {
  notesStop(id: string): Promise<unknown>;
  projectIndexCancel(id: string): Promise<unknown>;
}

/** The call a Stop makes. It is its own call: it does not go through the card's shared action runner. */
export function stopCall(kind: StopKind, id: string, api: StopApi): Promise<unknown> {
  return kind === 'build' ? api.notesStop(id) : api.projectIndexCancel(id);
}

export interface StopButtonView {
  label: string;
  ariaLabel: string;
  disabled: boolean;
}

/** What Stop shows: the word Stop with an accessible name that says what it stops, or, once pressed, a disabled Stopping. */
export function stopButton(kind: StopKind, projectName: string, pressed: boolean): StopButtonView {
  if (pressed) return { label: 'Stopping…', ariaLabel: 'Stopping', disabled: true };
  return {
    label: 'Stop',
    ariaLabel: kind === 'index' ? `Stop reading ${projectName}` : `Stop preparing ${projectName}`,
    disabled: false,
  };
}

/**
 * What the card's status region announces: the status word, then the catch-up result or the reason line. The progress line is left out
 * on purpose: it changes every second and would be read out each time.
 */
export function liveText(
  view: Pick<CardView, 'statusText' | 'reason'> & { stoppedLine?: CardView['stoppedLine'] },
  catchUpText: string | null,
): string {
  const extra = catchUpText ?? view.reason ?? view.stoppedLine?.text ?? null;
  if (!extra) return view.statusText;
  if (!view.statusText) return extra;
  return `${view.statusText}${view.statusText.endsWith('.') ? '' : '.'} ${extra}`;
}

/** What a card's Start meeting does: it asks the page to open the before-you-start screen, with the project's id and name and nothing else. */
export function startMeetingFromCard(
  project: { id: string; name: string },
  open: (projectId: string, projectName: string) => void,
): void {
  open(project.id, project.name);
}

export type ConfirmState = 'idle' | 'remove';
export type ConfirmAction = { type: 'ask-remove' } | { type: 'keep' } | { type: 'escape' };

/** Which destructive step the card is asking about. A new question replaces the old one; Keep and Escape go back to idle. */
export function confirmReducer(_state: ConfirmState, action: ConfirmAction): ConfirmState {
  switch (action.type) {
    case 'ask-remove':
      return 'remove';
    case 'keep':
    case 'escape':
      return 'idle';
  }
}

/** What Escape closes, innermost first. Each one hands focus back to the menu button. */
export function escapeTarget(open: { confirm: ConfirmState; menu: boolean }): 'confirm' | 'menu' | null {
  if (open.confirm !== 'idle') return 'confirm';
  if (open.menu) return 'menu';
  return null;
}
