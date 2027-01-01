import type { CatchUpResult, CoverageSummary, IndexProgress, NotesStatus } from '../../../shared/types';
import { failureText } from '../../failure-text';
import { IndexCancelledError, PlanRefusedError, UserFacingError } from '../../ipc/user-facing-error';
import { BUILD_RUNNING, type NotesService, type RefreshReport } from './notes';

// "Catch up on changes": read the project again, run the free staleness pass, and, under the consent already given, rewrite the stale
// pages and write the missing ones. It never asks for or writes consent, and builds nothing for a project whose agreement is not on record or not on, or whose build is blocked.
// No Electron imports: the indexer and the notes service come in as deps.

export interface CatchUpDeps {
  knows(id: string): boolean;
  /** A notes build of this project is running. */
  building(id: string): boolean;
  /** Index the project; resolves with what was read when the job is done and rejects when it fails. */
  index(id: string, onProgress: (p: IndexProgress) => void): Promise<CoverageSummary | void>;
  /** The staleness pass. `autoStart: false` is always passed: this service is the one place that decides whether to build. */
  onIndexed(id: string, opts: { autoStart: boolean; failed?: (err: unknown) => void }): RefreshReport | null;
  status(id: string): NotesStatus;
  /** Start the build in the background (it returns once the job has started). It checks the plan first and rejects with PlanRefusedError when the account takes no work. */
  build(id: string): Promise<void>;
  /** The catch-up is starting: drop an earlier "nothing started" sentence. */
  clearProblem(id: string): void;
  /** The sentence for an account that is pending or stopped, or null. Asked before the folder is read: such an account can do nothing. */
  planRefusal?(): Promise<string | null>;
}

/** The deps a catch-up takes from the notes service, wired the same way in the app and in tests. */
export function notesCatchUpDeps(
  notes: Pick<NotesService, 'status' | 'onIndexed' | 'build' | 'clearProblem' | 'planRefusal'>,
): Omit<CatchUpDeps, 'knows' | 'index'> {
  return {
    building: (id) => notes.status(id).running,
    onIndexed: (id, opts) => notes.onIndexed(id, opts),
    status: (id) => notes.status(id),
    build: (id) => notes.build(id),
    clearProblem: (id) => notes.clearProblem(id),
    planRefusal: () => notes.planRefusal(),
  };
}

export type { CatchUpResult };

const NOT_CHECKED = 'The code was read, but the project notes were not checked for changes';

export class CatchUp {
  /**
   * One catch-up at a time over all projects: a catch-up starts with a re-read of the folder, and the indexer reads one project at a
   * time (indexer.ts), so a second project's catch-up could not start its read; the prepare and remove channels ask this one flag.
   */
  private busy = false;

  constructor(private readonly deps: CatchUpDeps) {}

  /** True from the call until the re-read and the hand-off to the build end; a removal must wait. */
  get inFlight(): boolean {
    return this.busy;
  }

  async run(id: string, onProgress: (p: IndexProgress) => void): Promise<CatchUpResult> {
    if (!this.deps.knows(id)) throw new UserFacingError('Unknown project.');
    if (this.deps.building(id)) throw new UserFacingError(BUILD_RUNNING);
    if (this.busy) throw new UserFacingError('Already catching up.');
    this.busy = true;
    try {
      const refused = await this.deps.planRefusal?.();
      if (refused) return { changedFiles: 0, stalePages: 0, started: false, off: false, blocked: refused };
      this.deps.clearProblem(id);
      let summary: CoverageSummary | void;
      try {
        summary = await this.deps.index(id, onProgress);
      } catch (err) {
        // A read the user stopped has nothing to say: no error, no check, no build.
        if (err instanceof IndexCancelledError)
          return { changedFiles: 0, stalePages: 0, started: false, off: false, blocked: null, cancelled: true };
        throw err;
      }
      // Code that was not read cannot be said to be unchanged, and nothing is built on it.
      if (summary?.codeProblem) {
        const blocked = summary.codeProblem;
        return { changedFiles: 0, stalePages: 0, started: false, off: false, blocked, codeUnread: true };
      }
      let why: unknown;
      const report = this.deps.onIndexed(id, { autoStart: false, failed: (err) => (why = err) });
      if (!report)
        throw new UserFacingError(why === undefined ? `${NOT_CHECKED}.` : failureText(NOT_CHECKED, why, 'notes'));
      const base = { changedFiles: report.changedFiles, stalePages: report.stalePages };
      const notes = this.deps.status(id);
      if (notes.consent?.on !== true) return { ...base, started: false, off: true, blocked: null };
      if (notes.blocked !== null) return { ...base, started: false, off: false, blocked: notes.blocked };
      // Missing pages, unread history, and important files the map has not seen, are built even when nothing went stale.
      if (
        notes.notes.some((n) => n.status === 'stale') ||
        notes.missing > 0 ||
        notes.pendingHistory > 0 ||
        report.newImportantFiles > 0
      ) {
        try {
          await this.deps.build(id);
        } catch (err) {
          // The build checks the plan itself, while the project already counts as running: its refusal is this catch-up's blocked reason.
          if (err instanceof PlanRefusedError) return { ...base, started: false, off: false, blocked: err.message };
          throw err;
        }
        return { ...base, started: true, off: false, blocked: null };
      }
      return { ...base, started: false, off: false, blocked: null };
    } finally {
      this.busy = false;
    }
  }
}
