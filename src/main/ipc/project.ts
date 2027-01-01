import { freeProjectPlace } from '../services/account/run-log';
import { BrowserWindow } from 'electron';
import { join } from 'node:path';
import { markCursorNoticeDeliveredAtPath } from '../brain/index/coverage';
import { errorTag } from '../brain/model/errors';
import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import type { PrepareOutcome } from '../../shared/payments';
import { cancelIndex, startIndex } from '../services/project/indexer';
import {
  getProject,
  indexPathFor,
  listProjects,
  pickProject,
  removeProject,
  accountProjectOf,
  setActiveProject,
  STOP_WORK_FIRST,
} from '../services/project/projects';
import { notesModelFor } from '../../shared/models';
import type {
  IndexProgress,
  ListedProject,
  NotesStatus,
  PrepareDisclosure,
  ProjectInfo,
  Settings,
} from '../../shared/types';
import { pricingOf, type Pricing } from '../services/llm/prices';
import { getLlmProvider } from '../services/llm/registry';
import {
  configuredEndpoint,
  MEETING_RUNNING,
  prepareDisclosure,
  PROVIDER_CHANGED_ON_SHEET,
  providerFingerprint,
} from '../services/project/consent-text';
import { CatchUp, notesCatchUpDeps } from '../services/notes/catch-up';
import {
  MSG_CONNECT_BUSY,
  MSG_FOLDER_UNREADABLE,
  PlanNeededError,
  ProjectConnect,
  type ConnectDeps,
} from '../services/project/project-connect';
import { settings } from '../services/config/settings';
import { handle } from './handle';
import { getMeeting, getNotes, serviceOverrides } from '../services/registry';
import { BUILD_RUNNING, type NotesService } from '../services/notes/notes';
import { barExists } from '../windows/overlay-id';
import { isMeetingRunning } from '../../shared/meeting-state';
import type { MeetingState } from '../../shared/types';
import { UserFacingError } from './user-facing-error';

const runIndex = (id: string, onProgress: (p: IndexProgress) => void) => {
  const project = getProject(id);
  if (!project) throw new UserFacingError('Unknown project.');
  return startIndex({
    project,
    dbPath: indexPathFor(id),
    workerFile: join(__dirname, 'brain-worker.js'), // built next to out/main/index.js
    cursorDir: serviceOverrides().cursorDir,
    onProgress,
  });
};

export const projectInfo = (id: string) => {
  const info = listProjects().find((p) => p.id === id);
  if (!info) throw new UserFacingError('Unknown project.');
  return info;
};

/** Dependencies of the `project:list` handler, separated so tests can swap them cleanly. */
export interface ProjectListDeps {
  listProjects(): ProjectInfo[];
  indexPathFor(id: string): string;
  notesStatus(id: string): NotesStatus;
  /** True when the notice of this index is settled (no longer pending); false or a throw leaves it to be tried again. */
  markNoticeDelivered(dbPath: string): boolean;
}

const realProjectList = (): ProjectListDeps => ({
  listProjects,
  indexPathFor,
  notesStatus: (id) => getNotes().status(id),
  markNoticeDelivered: markCursorNoticeDeliveredAtPath,
});

/** Null when the status of one project cannot be read: the list and the other statuses still reach the window. */
function statusOrNull(deps: ProjectListDeps, id: string): NotesStatus | null {
  try {
    return deps.notesStatus(id);
  } catch (err) {
    console.error(`[projects] a notes status could not be read: ${errorTag(err)}`);
    return null;
  }
}

/**
 * Lists the projects with their notes statuses for the main window. Both are read in one go, with nothing awaited between them: a project
 * goes from being read to being built in one step, and a list from before it with a status from after it describes a state that never was.
 * Marks any delivered Cursor notices outside the read path.
 */
export function registerProjectListIpc(deps: ProjectListDeps = realProjectList()): void {
  // A notice never turns pending again for the same index file, so a settled one is not looked at again.
  const settled = new Set<string>();
  handle(IPC.projectList, INVOKE_ARGS[IPC.projectList], (): ListedProject[] => {
    const projects = deps.listProjects().map((p) => ({ ...p, notes: statusOrNull(deps, p.id) }));
    for (const p of projects) {
      if (!p.summary?.notices?.length) continue;
      try {
        const dbPath = deps.indexPathFor(p.id);
        if (settled.has(dbPath)) continue;
        if (deps.markNoticeDelivered(dbPath)) settled.add(dbPath);
      } catch {
        // A write lock or failed mark must never drop or fail the project listing.
      }
    }
    return projects;
  });
}

/** The configured provider, its model and its endpoint (local and compatible providers only). No key. */
const currentLlm = (): { provider: string; model: string; baseURL?: string } => {
  const s: Settings = settings().get();
  const provider = s.llm.provider;
  const baseURL = configuredEndpoint(s);
  return { provider, model: s.llm.model, ...(baseURL ? { baseURL } : {}) };
};

/** What the sheet's agreement is bound to: the provider, the model that will write the project notes, and the endpoint. */
const fingerprintOf = (llm: { provider: string; model: string; baseURL?: string }): string =>
  providerFingerprint({
    providerId: llm.provider,
    model: notesModelFor(llm.provider, llm.model) ?? llm.model,
    ...(llm.baseURL ? { baseURL: llm.baseURL } : {}),
  });

let connectService: ProjectConnect | null = null;
/** The one connect service: the connect channel runs it and the remove channel asks whether it is busy. */
const sharedConnect = (): ProjectConnect => (connectService ??= realConnect());

/** The real dependencies of the connect service. The notes service comes in as a function so a test can give it a fake. */
export function realConnectDeps(notes: () => NotesService = getNotes): ConnectDeps {
  return {
    knows: (id) => getProject(id) !== undefined,
    folderExists: (id) => projectInfo(id).folderExists,
    blockedReason: (id) => notes().blockedForGrant(id),
    index: (id, onProgress) => runIndex(id, onProgress),
    grantConsent: (id) => notes().grantConsent(id),
    build: (id) => notes().build(id),
    onIndexed: (id, opts) => void notes().onIndexed(id, opts),
    report: (id, message) => notes().reportProblem(id, message),
    clearProblem: (id) => notes().clearProblem(id),
    planNeeded: () => notes().planNeeded(),
    planGate: (id) => notes().planGate(id, { connecting: true }),
  };
}

const realConnect = (): ProjectConnect => new ProjectConnect(realConnectDeps());

let catchUpService: CatchUp | null = null;
/** The one catch-up service: its channel runs it, and the prepare and remove channels ask whether it is busy. */
const sharedCatchUp = (): CatchUp => (catchUpService ??= realCatchUp());

function realCatchUp(): CatchUp {
  const notes = getNotes();
  return new CatchUp({
    knows: (id) => getProject(id) !== undefined,
    index: (id, onProgress) => runIndex(id, onProgress),
    ...notesCatchUpDeps(notes),
  });
}

/** What the sheet channels read: the project, the configured provider and its pricing, the notes status, and the connect service that does the work. */
export interface PrepareDeps {
  connect: Pick<ProjectConnect, 'prepare'>;
  projectName(id: string): string;
  llm(): { provider: string; model: string; baseURL?: string };
  providerName(providerId: string): string;
  pricing(llm: { provider: string; model: string }): Pricing;
  notes: Pick<NotesService, 'status'>;
  /** A catch-up of any project is running: a prepare must wait for it. */
  catchUpBusy?(): boolean;
}

const realPrepare = (): PrepareDeps => ({
  connect: sharedConnect(),
  projectName: (id) => projectInfo(id).name,
  llm: currentLlm,
  providerName: (id) => {
    try {
      return getLlmProvider(id).displayName;
    } catch {
      return id;
    }
  },
  pricing: (llm) => pricingOf(llm.provider, notesModelFor(llm.provider, llm.model) ?? llm.model),
  notes: getNotes(),
  catchUpBusy: () => sharedCatchUp().inFlight,
});

/**
 * The prepare sheet: main window only, through handle() with strict schemas. `project:disclosure` builds the words here, from the real
 * provider and settings. `project:prepare` is the agreement: it takes a project id, the fingerprint the sheet showed (provider, model
 * and endpoint), never text or a path; it is refused when the fingerprint is no longer the current one. Consent is written by the connect
 * service after indexing, only if the fingerprint still matches then, and never by opening the sheet.
 */
export function registerProjectPrepareIpc(deps: PrepareDeps = realPrepare()): void {
  handle(IPC.projectDisclosure, INVOKE_ARGS[IPC.projectDisclosure], (_event, id): PrepareDisclosure => {
    const llm = deps.llm();
    return prepareDisclosure({
      fingerprint: fingerprintOf(llm),
      projectName: deps.projectName(id),
      providerId: llm.provider,
      providerName: deps.providerName(llm.provider),
      pricing: deps.pricing(llm),
      ...(llm.baseURL ? { endpoint: llm.baseURL } : {}),
      notes: deps.notes.status(id),
    });
  });
  handle(IPC.projectPrepare, INVOKE_ARGS[IPC.projectPrepare], async (event, req): Promise<PrepareOutcome> => {
    const stillAgreed = (): boolean => req.fingerprint === fingerprintOf(deps.llm());
    if (!stillAgreed()) throw new UserFacingError(PROVIDER_CHANGED_ON_SHEET);
    if (notesRunning(deps.notes, req.projectId)) throw new UserFacingError(BUILD_RUNNING);
    if (deps.catchUpBusy?.()) throw new UserFacingError('Already catching up.');
    // The same check runs again after the folder is read, just before the consent is written (T25).
    try {
      await deps.connect.prepare(
        req.projectId,
        (p) => {
          // A build always follows the reading of the folder; the card lists its rows as waiting meanwhile.
          if (!event.sender.isDestroyed()) event.sender.send(IPC.evProjectProgress, { ...p, thenBuild: true });
        },
        stillAgreed,
      );
    } catch (err) {
      // An account with no plan yet reads nothing: the window shows the plan step, and asks again once the plan is paid for.
      if (err instanceof PlanNeededError) return { ok: false, reason: 'plan-needed' };
      throw err;
    }
    return { ok: true };
  });
}

/** What the catch-up channel reads besides the service: the folder, a prepare in flight and a meeting. */
export interface CatchUpIpcDeps {
  catchUp: Pick<CatchUp, 'run'>;
  folderExists(id: string): boolean;
  connectBusy(): boolean;
  meetingActive(): boolean;
}

const realCatchUpIpc = (): CatchUpIpcDeps => ({
  catchUp: sharedCatchUp(),
  folderExists: (id) => projectInfo(id).folderExists,
  connectBusy: () => sharedConnect().inFlight,
  meetingActive: () => isMeetingRunning(getMeeting().status().state),
});

/**
 * Catch up on changes: main window only, a project id and nothing else. The consent and the provider are the ones main already
 * holds; this call never writes consent. Refused with a fixed sentence when the folder is gone, a prepare is running or a meeting is active.
 */
export function registerProjectCatchUpIpc(deps: CatchUpIpcDeps = realCatchUpIpc()): void {
  handle(IPC.projectCatchUp, INVOKE_ARGS[IPC.projectCatchUp], (event, id) => {
    if (!deps.folderExists(id)) throw new UserFacingError(MSG_FOLDER_UNREADABLE);
    if (deps.connectBusy()) throw new UserFacingError(MSG_CONNECT_BUSY);
    if (deps.meetingActive()) throw new UserFacingError(MEETING_RUNNING);
    return deps.catchUp.run(id, (p) => {
      if (!event.sender.isDestroyed()) event.sender.send(IPC.evProjectProgress, p);
    });
  });
}

/** Adding a folder: main window only. It adds the project to the list and makes it active; it reads nothing and sends nothing. */
export function registerProjectPickIpc(
  pick: (parent: BrowserWindow | null) => Promise<unknown> = (parent) =>
    pickProject(parent, serviceOverrides().pickFolder),
): void {
  handle(IPC.projectPick, INVOKE_ARGS[IPC.projectPick], (event) => {
    return pick(BrowserWindow.fromWebContents(event.sender));
  });
}

/** What a removal asks besides the project list: the meeting, a connect in flight, and the notes service (build state, and what to forget). */
export interface RemoveDeps {
  meetingState(): MeetingState;
  connectBusy(): boolean;
  /** The meeting bar exists. It is made when the agreement is accepted, while the meeting's state is still idle. */
  barExists(): boolean;
  notes: Pick<NotesService, 'status' | 'forget'>;
  /** Tells the account server a removed project's place is free, without waiting for it. */
  freePlace(project: string): void;
}

const realRemove = (barExistsNow: () => boolean = barExists): RemoveDeps => ({
  meetingState: () => getMeeting().status().state,
  barExists: barExistsNow,
  connectBusy: () => connectService?.inFlight === true || catchUpService?.inFlight === true,
  notes: getNotes(),
  freePlace: (project) => freeProjectPlace(project),
});

/** Does the notes build of this project run? A status that cannot be read (unknown id) counts as not running. */
function notesRunning(notes: Pick<NotesService, 'status'>, id: string): boolean {
  try {
    return notes.status(id).running;
  } catch {
    return false;
  }
}

/**
 * Remove a project: main window only. Refused with a fixed sentence while a meeting runs, a connect is in flight, or the notes build of
 * this project runs; indexing of this project is refused inside removeProject. After the removal the notes service forgets the id.
 */
export function registerProjectRemoveIpc(deps: RemoveDeps = realRemove()): void {
  handle(IPC.projectRemove, INVOKE_ARGS[IPC.projectRemove], (_event, id) => {
    const meeting = deps.meetingState();
    if (isMeetingRunning(meeting) || deps.barExists() || deps.connectBusy() || notesRunning(deps.notes, id))
      throw new UserFacingError(STOP_WORK_FIRST);
    // Read before the entry goes: the number is kept with it.
    const place = accountProjectOf(id);
    removeProject(id);
    deps.notes.forget(id);
    if (place) deps.freePlace(place);
  });
}

export function registerProjectIpc(barExists: () => boolean): void {
  registerProjectPrepareIpc();
  registerProjectCatchUpIpc();
  registerProjectRemoveIpc(realRemove(barExists));
  registerProjectPickIpc();
  registerProjectListIpc();
  handle(IPC.projectIndexCancel, INVOKE_ARGS[IPC.projectIndexCancel], (_e, id) => cancelIndex(id));
  handle(IPC.projectSetActive, INVOKE_ARGS[IPC.projectSetActive], (_e, id) => setActiveProject(id));
}
