import { NOTES_DISK_FULL } from './build/messages';
import type { NotesConsent, NotesNeeds, NotesStatus } from '../../../shared/types';
import { nothingToRead } from '../../brain/index/coverage';
import { ACCOUNT_SENTENCES } from '../../../shared/account-reasons';
import { newPagesFor, newPagesShort, pageGateOf, type PlanCheck } from '../../../shared/plan-room';
import { PLAN_NEEDED_SENTENCE } from '../../../shared/payments';
import { isAccountProviderId } from '../../../shared/providers';
import type { Store } from '../../brain/index/store';
import { NoteTree } from '../../brain/understand/tree';
import { episodePlan } from '../../brain/understand/episodes';
import { markStaleNotes, saveStaleReasons } from '../../brain/understand/refresh';
import { errorTag, isDiskFull } from '../../brain/model/errors';
import { CONSENT_KEY, consentRecord, notesInUse, readConsent } from './notes-usable';
import { failureText } from '../../failure-text';
import { PlanRefusedError, UserFacingError } from '../../ipc/user-facing-error';
import { buildNotes } from './build/orchestrator';
import { pageWorkOf } from './build/plan-fit';
import { countedParts, declinedIds } from '../../brain/understand/guide/kept';
import { declinedOutOfDate } from './build/stage-refresh';
import { systemPagePending } from './build/stored-notes';
import { newImportantFiles } from './build/stage-map';
import { importantFiles } from '../../brain/understand/important-files';
import type { BuildProgress, BuildResult, NotesLlm, NotesBuildDeps } from './build/types';
import { getLlmProvider } from '../llm/registry';
import { modelNeededSentence } from '../config/llm-gap';
import { MEETING_RUNNING, PREPARE_FIRST } from '../project/consent-text';
import {
  clearBuildState,
  clearStopRecord,
  readSpent,
  readStopRecord,
  recordBuild,
  writeStopRecord,
} from './build-record';

// The project notes for the main window: consent (kept in the project's index, not in settings), starting and
// stopping a build, and the status shown on the project card. No Electron imports: the key comes in as a dep.

export interface NotesDeps {
  project(id: string): { id: string; name: string } | undefined;
  /** The project's index, or null when there is none. The caller closes nothing: this service closes what it opens. */
  openStore(id: string): Store | null;
  /** The provider the user chose. Notes are written with it. */
  provider(): string;
  /** The provider, notes model, key and endpoint to write notes with now, or null when a key or model is missing. */
  llm(): NotesLlm | null;
  /** True when a key is stored for the configured provider. Absent: a provider that needs a key is taken to have none. */
  hasKey?(): boolean;
  /** The model stored for answers. Empty means none is chosen. Absent: not checked. */
  answerModel?(): string;
  isIndexing(id: string): boolean;
  meetingActive(): boolean;
  run?: NotesRun;
  redact?: NotesBuildDeps['redact'];
  maxRetries?: number;
  /** The local embedder for the section vectors of the notes; absent means none are made. */
  embedder?: NotesBuildDeps['embedder'];
  /** Marks the project's index as being synced for the length of one of the build's vector syncs; returns the function that ends the mark. */
  vectorSyncGuard?(id: string): () => void;
  /** What the account plan allows now. Absent, or `none`, means no pre-check: the server decides. Only the Store build's account provider has one. */
  plan?: () => Promise<PlanCheck>;
  /** The ids of the projects as they are now, for the plan's project count. */
  projectIds?: () => string[];
}

/** The agent run the notes build makes its model calls through; the app uses the real one, a test may pass its own. */
export type NotesRun = NonNullable<NotesBuildDeps['run']>;

/** A build of this project is running (or still winding down): nothing may start or be agreed to meanwhile. */
export const BUILD_RUNNING = 'The project notes are already being written.';

/** What a prepare is refused with when the plan's projects are all connected. Names only controls that exist. */
export const projectsFullSentence = (limit: number): string =>
  `Your Howdunnit account covers ${limit} ${limit === 1 ? 'project' : 'projects'} at a time. To make room, choose Remove project in a project card's menu.`;

export const OUT_OF_DATE = 'Some pages are out of date. Prepare the project to update them.';
export const STILL_OUT_OF_DATE = 'Some pages are still out of date. Press Catch up on changes to finish.';

/**
 * What to tell the user about the notes: some pages are out of date, or null. Of the pages the provider declined to write
 * again (`declined` of them) a catch-up finishes none, so nothing says it will when they are all there is.
 */
function staleNote(consent: NotesConsent | null, tree: NoteTree, running: boolean, declined: number): string | null {
  const stale = tree.catalogue().filter((c) => c.status === 'stale').length;
  if (!consent?.on) return stale > 0 ? OUT_OF_DATE : null;
  return !running && stale > declined ? STILL_OUT_OF_DATE : null;
}

function gapsOf(store: Store, tree: NoteTree): NonNullable<NotesStatus['leftOut']> {
  return {
    files: store.entries.leftOutCount(),
    parts: declinedIds(store).length,
    outdated: declinedOutOfDate({ store, tree }),
  };
}

/**
 * How many pages the notes still have to write: the live topics of the map with no stored page, and the system page when it is not final
 * (a crash after the last feature page, or a system page the writer did not hand in). The system page's own list is not used: it names
 * only what had a page when it was written.
 */
function pagesMissing(store: Store, tree: NoteTree): number {
  const stored = new Set(tree.catalogue().map((c) => c.id));
  return (
    store.topics.all().filter((t) => t.status !== 'dropped' && !stored.has(t.id)).length +
    (systemPagePending(store) ? 1 : 0)
  );
}

/**
 * How many pieces of history the notes still have to read: what the next build's history passes would read (every kind, the pieces left
 * out after two failed tries excluded). The decision ledger is the one record of what was read, so this holds after a crash or a closed
 * app as well as after a build that reached its bound. No model call.
 */
export function historyPending(store: Store): number {
  return episodePlan(store).episodes.length;
}

/** What the staleness pass of one index found: files in the change log (0 for a first read), notes newly marked stale, notes dropped. */
export interface RefreshReport {
  changedFiles: number;
  stalePages: number;
  droppedPages: number;
  /** Important files the map has not looked at yet (new since the planner last ran): the build's planner would be called for them. */
  newImportantFiles: number;
}

interface Running {
  controller: AbortController;
  progress: BuildProgress | null;
}

/** What a build, a catch-up or a prepare that has no plan step to take over says to a pending or a stopped account. The code decides which. */
const refusedSentence = (reason: 'account_pending' | 'account_stopped'): string =>
  reason === 'account_pending' ? PLAN_NEEDED_SENTENCE : ACCOUNT_SENTENCES.account_stopped;

export class NotesService {
  private readonly running = new Map<string, Running>();
  private readonly last = new Map<string, NotesStatus['last']>();
  /** Projects indexed while a build ran: the staleness pass waits for the build to end. */
  private readonly deferred = new Set<string>();
  /** Deferred passes that must not start a build (a connect "Index only" ran while a build was running). */
  private readonly deferredNoStart = new Set<string>();

  /** Projects whose unreadable consent record has been logged: once each, since status is read often. */
  private readonly unreadableLogged = new Set<string>();

  constructor(private readonly deps: NotesDeps) {}

  /** readConsent for one project; an unreadable record is logged once per project for the life of the service, without its contents. */
  private consentOf(id: string, store: Store): NotesConsent | null {
    const r = consentRecord(store);
    if (r.kind === 'unreadable' && !this.unreadableLogged.has(id)) {
      this.unreadableLogged.add(id);
      console.warn('[notes] the consent record could not be read; it counts as no agreement');
    }
    return r.kind === 'record' ? r.consent : null;
  }

  /** Pieces of history left unread per project, kept between status reads: counting them walks every piece of history (about 40 ms at 1,200 commits and 0.3 s at 10,000, measured on synthetic indexes), and status is read often. Dropped whenever the index or a build changes the ledger. */
  private readonly pending = new Map<string, number>();

  /** The cached count, or a fresh one when none is kept. While a build runs the count is not recomputed: the card shows the build's own progress, and the count is dropped when the build ends. */
  private pendingOf(id: string, store: Store, running: boolean): number {
    const kept = this.pending.get(id);
    if (kept !== undefined || running) return kept ?? 0;
    const n = historyPending(store);
    this.pending.set(id, n);
    return n;
  }

  private project(id: string): { id: string; name: string } {
    const p = this.deps.project(id);
    if (!p) throw new UserFacingError('Unknown project.');
    return p;
  }

  private withStore<T>(id: string, fn: (store: Store) => T): T | null {
    const store = this.deps.openStore(id);
    if (!store) return null;
    try {
      return fn(store);
    } finally {
      store.close();
    }
  }

  private providerName(): string {
    const id = this.deps.provider();
    try {
      return getLlmProvider(id).displayName;
    } catch {
      return id;
    }
  }

  /**
   * What is missing for the answers provider to be used for notes now, with main's sentence for it, or null when it is usable.
   * The one function behind the "Add an API key" and "Choose a model" sentences and the status flags, so they cannot disagree.
   * 'sign-in': the account provider is chosen and no session token is stored. 'key': the provider needs a key and none is stored. 'model': every other case (no model, no address, a provider that cannot write notes).
   */
  llmGap(): { needs: NotesNeeds; sentence: string } | null {
    // The account has no key to be missing: its token is a sign-in. With no token stored, nothing that calls a model can work, and the
    // sentence is the one the server's refusal would give (`not_signed_in`), so it is said up front, before any request.
    if (isAccountProviderId(this.deps.provider()) && !(this.deps.hasKey?.() ?? false))
      return { needs: 'sign-in', sentence: ACCOUNT_SENTENCES.not_signed_in };
    if (this.deps.llm()) {
      // Notes of a cloud provider use a fixed model, but an answer uses the user's: with none stored, a model is needed.
      const answerModel = this.deps.answerModel?.();
      return answerModel !== undefined && answerModel.trim() === ''
        ? { needs: 'model', sentence: modelNeededSentence(this.providerName()) }
        : null;
    }
    let keyed = true;
    try {
      keyed = getLlmProvider(this.deps.provider()).needsApiKey;
    } catch {
      // An unknown provider id is treated as keyed.
    }
    // Without a way to tell whether a key is stored, a keyed provider is taken to lack one.
    if (keyed && !(this.deps.hasKey?.() ?? false))
      return { needs: 'key', sentence: `Add an API key for ${this.providerName()} first.` };
    return { needs: 'model', sentence: modelNeededSentence(this.providerName()) };
  }

  /** Why no model can be called for notes now, or null. */
  private llmBlocked(): string | null {
    return this.llmGap()?.sentence ?? null;
  }

  /** Why Build cannot be used now, or null. */
  private blockedReason(id: string, store: Store | null): string | null {
    const noLlm = this.llmBlocked();
    if (noLlm) return noLlm;
    if (!store || !store.fileTable.hasCurrentFileIndex()) return PREPARE_FIRST;
    if (this.deps.isIndexing(id)) return 'Wait for indexing to finish.';
    if (this.deps.meetingActive()) return MEETING_RUNNING;
    return null;
  }

  /** The project's agreement to send it to the AI provider is on record: what the project card calls prepared. False for a project with no index. */
  agreed(id: string): boolean {
    this.project(id);
    return this.withStore(id, (s) => readConsent(s)?.on === true) === true;
  }

  /** Whether the account has no plan yet (pending), so a prepare is to show the plan step before it reads anything. */
  async planNeeded(): Promise<boolean> {
    const check = (await this.deps.plan?.()) ?? { kind: 'none' as const };
    return check.kind === 'refused' && check.reason === 'account_pending';
  }

  /** A sentence for an account that is pending or stopped, or null. Needs no project, so a caller can ask it before reading anything. */
  async planRefusal(): Promise<string | null> {
    const check = (await this.deps.plan?.()) ?? { kind: 'none' as const };
    return check.kind === 'refused' ? refusedSentence(check.reason) : null;
  }

  /**
   * A sentence to show instead of starting work the plan has no room for, or null. Called before a build, before a prepare reads, and
   * before a catch-up builds. No plan check (own keys, signed out, unreadable account) never refuses: the server decides.
   */
  async planGate(id: string, o: { connecting: boolean }): Promise<string | null> {
    const check = (await this.deps.plan?.()) ?? { kind: 'none' as const };
    if (check.kind === 'none') return null;
    if (check.kind === 'refused') return refusedSentence(check.reason);
    if (o.connecting && !this.agreed(id)) {
      const connected = (this.deps.projectIds?.() ?? []).filter((p) => p !== id && this.agreed(p)).length;
      if (connected >= check.projects.limit) return projectsFullSentence(check.projects.limit);
    }
    // A part whose page the account has counted is work that needs no room.
    if (this.withStore(id, (s) => countedParts(s).size > 0)) return null;
    const work = this.withStore(id, (s) => pageWorkOf(s, newImportantFiles(s, importantFiles(s)).length > 0));
    const needed = work ?? { updates: 0, created: 0, mapMayAdd: true, noGuide: true };
    const gate = pageGateOf(check.room, needed);
    if (gate === 'new_pages_used') return newPagesShort(check.room.newPages, newPagesFor(needed));
    return gate === null ? null : ACCOUNT_SENTENCES[gate];
  }

  /** `notesInUse` for one project: false for a project with no index. */
  usable(id: string): boolean {
    this.project(id);
    return this.withStore(id, notesInUse) === true;
  }

  status(id: string): NotesStatus {
    this.project(id);
    const run = this.running.get(id);
    const { refresh, ...progress } = run?.progress ?? { refresh: undefined };
    const gap = this.llmGap();
    const base = {
      needsKey: gap !== null,
      needs: gap?.needs ?? null,
      keyProvider: this.providerName(),
      running: !!run,
      progress: run?.progress ? (progress as NonNullable<NotesStatus['progress']>) : null,
      ...(run && refresh
        ? { updating: { done: refresh.done, total: refresh.total, files: refresh.files.slice(0, 10) } }
        : {}),
      last: this.last.get(id) ?? null,
    };
    const out = this.withStore(id, (store) => {
      const tree = new NoteTree(store);
      const notes = tree
        .catalogue()
        .map((c) => ({ id: c.id, kind: c.kind, title: c.title, status: c.status, updatedAt: c.updatedAt }));
      // Notes with pages and no system page (a build stopped before it) still have pages to write.
      const missing = notes.length > 0 ? pagesMissing(store, tree) : 0;
      const pendingHistory = this.pendingOf(id, store, !!run);
      const consent = this.consentOf(id, store);
      const gaps = gapsOf(store, tree);
      return {
        ...(gaps.files + gaps.parts + gaps.outdated > 0 ? { leftOut: gaps } : {}),
        stored: readStopRecord(store),
        consent,
        usable: notesInUse(store),
        staleNote: staleNote(consent, tree, !!run, gaps.outdated),
        notes,
        missing,
        pendingHistory,
        blocked: run ? null : this.blockedReason(id, store),
      };
    });
    // After a restart nothing is in memory: the stop record kept in the project's index is shown instead.
    return out
      ? (({ stored, ...rest }) => ({ ...rest, ...base, last: base.last ?? (run ? null : stored) }))(out)
      : {
          consent: null,
          usable: false,
          staleNote: null,
          notes: [],
          missing: 0,
          pendingHistory: 0,
          blocked: this.blockedReason(id, null),
          ...base,
        };
  }

  /** Stop the running build of the project. The agreement and every page written stay; the build ends as `cancelled`. With no build running nothing changes. */
  stop(id: string): NotesStatus {
    this.project(id);
    const state = this.running.get(id);
    if (state) {
      // A start queued behind this build is dropped; the pass that marks pages out of date still runs when it ends.
      if (this.deferred.delete(id)) this.deferredNoStart.add(id);
      state.controller.abort();
    }
    return this.status(id);
  }

  /** The one place consent is turned on, reached only from ProjectConnect after the prepare sheet's agreement. The agreement covers the project's code and history and does not name a provider. The index must exist. */
  grantConsent(id: string): void {
    this.project(id);
    this.pending.delete(id);
    if (this.withStore(id, (s) => s.fileTable.hasCurrentFileIndex()) !== true) throw new UserFacingError(PREPARE_FIRST);
    this.writeConsent(id, { on: true, history: true });
    // A new agreement starts a new preparation: what an earlier one left (why it stopped, what it spent) no longer applies.
    this.withStore(id, clearBuildState);
    this.last.delete(id);
  }

  /** Why a build could not start right after the sheet's agreement, or null. */
  blockedForGrant(id: string): string | null {
    this.project(id);
    // A build still running (even one winding down after Stop) would make the build throw after consent was written.
    if (this.running.has(id)) return BUILD_RUNNING;
    const store = this.deps.openStore(id);
    try {
      return this.blockedReason(id, store);
    } finally {
      store?.close();
    }
  }

  /** Show a fixed sentence as the result of the last build (nothing ran, nothing was spent). The card draws reason code `not-started` as an error (red), so use this only for a refusal the user has to act on, not for a wait. */
  reportProblem(id: string, message: string): void {
    this.project(id);
    if (this.running.has(id)) return;
    this.last.set(id, { reason: 'not-started', message, spentUsd: 0, written: 0 });
  }

  /** The next action for the project is starting: a fixed "nothing started" sentence from an earlier one no longer applies. A real build result stays. */
  clearProblem(id: string): void {
    if (this.last.get(id)?.reason === 'not-started') this.last.delete(id);
  }

  private writeConsent(id: string, c: NotesConsent & { history: true }): void {
    this.withStore(id, (s) => s.meta.set(CONSENT_KEY, JSON.stringify(c)));
  }

  /** Start the build in the background. Progress and the result come from status(). */
  async build(id: string): Promise<void> {
    const project = this.project(id);
    if (this.running.has(id)) throw new UserFacingError(BUILD_RUNNING);
    const store = this.deps.openStore(id);
    if (!store) throw new UserFacingError(PREPARE_FIRST);
    let started = false;
    let state: Running | null = null;
    try {
      const consent = this.consentOf(id, store);
      if (!consent?.on) throw new UserFacingError(PREPARE_FIRST);
      const reason = this.blockedReason(id, store) ?? nothingToRead(store);
      if (reason) throw new UserFacingError(reason);
      // The build counts as running from here: the plan check below can be a network call, and a status read during it must not see an idle project.
      state = { controller: new AbortController(), progress: null };
      this.running.set(id, state);
      const why = await this.planGate(id, { connecting: false });
      if (why) throw new PlanRefusedError(why);
      // Stop was pressed during the check: nothing starts and nothing is recorded.
      if (state.controller.signal.aborted) return;
      this.launch(id, project.name, store, state);
      started = true;
    } finally {
      if (!started) {
        const mine = state !== null && this.running.get(id) === state;
        if (mine) this.running.delete(id);
        try {
          store.close();
        } catch {
          // Already closed.
        }
        if (mine) {
          // An index that finished during the check deferred its pass behind this build.
          if (this.deferred.delete(id)) this.onIndexed(id, { autoStart: true });
          else if (this.deferredNoStart.delete(id)) this.onIndexed(id, { autoStart: false });
        }
      }
    }
  }

  private launch(id: string, projectName: string, store: Store, existing?: Running): void {
    const state: Running = existing ?? { controller: new AbortController(), progress: null };
    this.running.set(id, state);
    this.last.delete(id);
    void this.runJob(id, projectName, store, state);
  }

  /**
   * An index job for the project finished. A build starts only when the caller passes `{ autoStart: true }`. Always run the free, local staleness pass so the labels are right. Then, only
   * with consent on, no meeting and a code change in this index (a note newly stale or dropped), rewrite the stale and missing notes in the background. Never throws.
   * Returns what the pass found, or null when it was deferred behind a running build, the project or its index is missing, or it failed (`failed` is told why).
   */
  onIndexed(id: string, opts: { autoStart?: boolean; failed?: (err: unknown) => void } = {}): RefreshReport | null {
    const autoStart = opts.autoStart === true;
    this.pending.delete(id); // the index changed what is left to read
    if (this.running.has(id)) {
      // The running build's stores would undo a staleness mark made now; the pass runs when the build ends.
      if (autoStart) {
        this.deferred.add(id);
        this.deferredNoStart.delete(id);
      } else if (!this.deferred.has(id)) this.deferredNoStart.add(id);
      return null;
    }
    let store: Store | null = null;
    try {
      const project = this.deps.project(id);
      store = this.deps.openStore(id);
      if (!project || !store) return null;
      const consent = this.consentOf(id, store);
      const tree = new NoteTree(store);
      const staleBefore = new Set(
        tree
          .catalogue()
          .filter((c) => c.status === 'stale')
          .map((c) => c.id),
      );
      // Read the change log before the pass consumes it. A project's first sync is its whole file list, not a change.
      // A renamed file is logged as one deletion and one addition, so this count can read 2 for one rename.
      const changedFiles = store.meta.get('changes-baseline') === 'initial' ? 0 : store.files.pendingChanges().length;
      const report = markStaleNotes(store, Date.now());
      saveStaleReasons(store, report);
      // What the map has not looked at yet is read from the stored map (not from the change log this pass consumed), so a later Catch up on changes still sees it.
      const newFiles = newImportantFiles(store, importantFiles(store));
      const found: RefreshReport = {
        changedFiles,
        stalePages: report.stale.length,
        droppedPages: report.dropped.length,
        newImportantFiles: newFiles.length,
      };
      if (!autoStart || !consent?.on || this.running.has(id) || this.blockedReason(id, store)) return found;
      // A run starts on its own only when this index changed code: a note newly stale or dropped, or an important file
      // that was added now and the map has not seen. Leftover stale notes from a stopped run, missing notes and files an earlier read
      // consumed wait for the user's Catch up on changes.
      const addedNow = new Set(report.uncovered);
      const codeChanged =
        report.dropped.length > 0 ||
        report.stale.some((s) => !staleBefore.has(s.id)) ||
        newFiles.some((rel) => addedNow.has(rel));
      if (!codeChanged) return found;
      if (tree.catalogue().length === 0) return found; // no notes yet: the first build is the user's to start
      const stale = tree.catalogue().some((c) => c.status === 'stale');
      if (!stale && pagesMissing(store, tree) === 0 && newFiles.length === 0) return found;
      // Through `build`, so the plan is asked before anything is sent, as for a build the user starts.
      void this.build(id).catch((err: unknown) => {
        if (err instanceof PlanRefusedError) this.reportProblem(id, err.message);
        else console.error(`[notes] the build after indexing could not start: ${errorTag(err)}`);
      });
      return found;
    } catch (err) {
      console.error(`[notes] refresh after indexing failed: ${errorTag(err)}`);
      opts.failed?.(err);
      return null;
    } finally {
      if (store) {
        try {
          store.close();
        } catch {
          // Already closed.
        }
      }
    }
  }

  private async runJob(id: string, projectName: string, store: Store, state: Running): Promise<void> {
    let result: BuildResult;
    // The earlier run's stop record is out of date the moment a new run starts: closing the app mid-run must read "Not finished", not that old stop.
    try {
      clearStopRecord(store);
    } catch {
      // The record is a convenience.
    }
    try {
      result = await buildNotes({
        store,
        projectName,
        llm: () => this.deps.llm(),
        currentProvider: () => this.deps.provider(),
        consent: () => readConsent(store),
        isIndexing: () => this.deps.isIndexing(id),
        meetingActive: () => this.deps.meetingActive(),
        run: this.deps.run,
        pageRoom: async () => {
          const c = (await this.deps.plan?.()) ?? { kind: 'none' as const };
          return c.kind === 'room' ? c.room : null;
        },
        redact: this.deps.redact,
        maxRetries: this.deps.maxRetries,
        embedder: this.deps.embedder,
        ...(this.deps.vectorSyncGuard ? { vectorSyncGuard: () => this.deps.vectorSyncGuard!(id) } : {}),
        signal: state.controller.signal,
        onProgress: (p) => {
          state.progress = p;
        },
      });
    } catch (err) {
      console.error(`[notes] build failed unexpectedly: ${errorTag(err)}`);
      result = {
        reason: 'error',
        message: isDiskFull(err) ? NOTES_DISK_FULL : failureText('Preparing stopped', err, 'notes'),
        written: [],
        dropped: [],
        spentUsd: readSpent(store),
        steps: 0,
        pages: { written: 0, planned: 0 },
        coverage: null,
        stages: [],
        historyRemaining: 0,
        historyLeftOut: 0,
        msUntilReady: 0,
        msTotal: 0,
        pageConcurrencyUsed: { start: 0, end: 0 },
      };
    }
    // A finished build leaves its figures in the index (numbers only), so later estimates can come from real builds.
    if (result.reason === 'finished') {
      try {
        recordBuild(store, result, { priced: state.progress?.priced === true, now: Date.now() });
      } catch {
        // The record is a convenience; a build that finished stays finished.
      }
    }
    const last = {
      reason: result.reason,
      message: result.message,
      spentUsd: result.spentUsd,
      written: result.written.length,
      pages: result.pages,
      coverage: result.coverage,
      stages: result.stages,
      historyRemaining: result.historyRemaining,
      ...(result.incomplete ? { incomplete: true } : {}),
    };
    this.last.set(id, last);
    // Why a build stopped is kept with the project, so a restart still shows it; so is what a finished build left unwritten.
    // A build that finished whole, or had nothing to do, leaves no record.
    try {
      if (result.reason === 'finished') {
        clearBuildState(store);
        if (result.incomplete) writeStopRecord(store, last);
      } else if (result.reason === 'nothing-to-do') clearStopRecord(store);
      else writeStopRecord(store, last);
    } catch {
      // The record is a convenience; the in-memory result still stands.
    }
    this.running.delete(id);
    this.pending.delete(id);
    try {
      store.close();
    } catch {
      // Already closed.
    }
    if (this.deferred.delete(id)) this.onIndexed(id, { autoStart: true });
    else if (this.deferredNoStart.delete(id)) this.onIndexed(id, { autoStart: false });
  }

  /** The project was removed: drop what this service remembers about it in memory. */
  forget(id: string): void {
    this.last.delete(id);
    this.pending.delete(id);
    this.deferred.delete(id);
    this.deferredNoStart.delete(id);
  }

  /** Delete every note of the project. Consent stays as it is. */
  delete(id: string): void {
    this.project(id);
    if (this.running.has(id)) throw new UserFacingError('Wait until preparing finishes, or stop it, first.');
    this.withStore(id, (s) => {
      new NoteTree(s).clear();
      clearBuildState(s);
    });
    this.last.delete(id);
    this.pending.delete(id);
  }
}
