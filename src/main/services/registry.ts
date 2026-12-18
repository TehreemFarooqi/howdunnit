import type { BarWatch } from '../windows/open-overlay';
import { setMaxRetries } from './config/provider-context';
import { MeetingService } from './meeting/meeting';
import { barWatchFor, overlayGoneFor, realMeetingDeps, type MeetingOverrides } from './meeting/meeting-wiring';
import type { AccountReader } from '../../shared/plan-room';
import { NotesService } from './notes/notes';
import { realNotesDeps, type NotesOverrides } from './notes/notes-wiring';

// The one instance of each long-lived service of the main process. The ipc files, the bootstrap and the shortcuts take them from here, so
// no ipc file imports another. The wiring files get these as functions and never import this file, so the imports have no cycle.

export { askTracker } from './ask/ask-tracker';

/**
 * What the end-to-end test build may put in place of real dependencies (src/main/test-loader.ts hands it to `configureServices`). The app
 * gives none, and an unset field means the real thing.
 */
export interface ServiceOverrides extends MeetingOverrides, NotesOverrides {
  /** Stands in for the folder dialog whenever it returns a folder. */
  pickFolder?: () => string | null;
  /**
   * Cursor user folder for an unpackaged end-to-end run. Set only by the test build. The packaged app leaves it unset,
   * so indexing reads the real Cursor user folder.
   */
  cursorDir?: string;
  /** Stands in for the system browser when the account sign-in opens its page. Set only by the test build. */
  openExternal?: (url: string) => Promise<void>;
}

let overrides: Readonly<ServiceOverrides> = {};
let meeting: MeetingService | null = null;
let notes: NotesService | null = null;

/** Takes the overrides. Called at most once, before the services are built and before IPC is registered. */
export function configureServices(o: ServiceOverrides): void {
  if (meeting || notes) throw new Error('The services are built already: configure them before first use.');
  overrides = { ...o };
  setMaxRetries(o.maxRetries);
}

/** The overrides the services were configured with, for the IPC registrations that build real dependencies of their own. */
export function serviceOverrides(): Readonly<ServiceOverrides> {
  return overrides;
}

/** Built on first use; nothing touches Electron until a meeting is started. */
export function getMeeting(): MeetingService {
  meeting ??= new MeetingService(realMeetingDeps({ meeting: getMeeting, notes: getNotes }, overrides));
  return meeting;
}

let accountReader: AccountReader | null = null;
/** The account service, once the Store build has made it; the notes service reads the plan's room from it. */
export const provideAccount = (r: AccountReader | null): void => {
  accountReader = r;
};

export function getNotes(): NotesService {
  notes ??= new NotesService(realNotesDeps({ meeting: getMeeting, account: () => accountReader }, overrides));
  return notes;
}

/** What the bar's start limit asks of the meeting (see open-overlay.ts). */
export const barWatch: BarWatch = barWatchFor(getMeeting);

/** The bar is gone (closed, crashed, navigated, or closed by an end): drop the note, then end any meeting still on. */
export function overlayGone(): void {
  overlayGoneFor(getMeeting());
}
