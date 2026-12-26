import type { CoverageSummary, IndexProgress } from '../../../shared/types';
import { IndexCancelledError, IndexProblemError, UserFacingError } from '../../ipc/user-facing-error';
import { PROVIDER_CHANGED_WHILE_READING } from './consent-text';

/** What a connect is refused with while another connect is running. */
export const MSG_CONNECT_BUSY = 'Already connecting a folder.';
/** What a connect or a catch-up is refused with when the project's folder is gone or is not a folder. */
export const MSG_FOLDER_UNREADABLE = 'That folder cannot be opened.';

// Prepare a project the person already added: index it and write the project notes. The agreement itself is the sheet's
// call to main; this service writes the consent record only after indexing succeeded and only if the build can start. No Electron imports: the indexer and the notes service come in as deps.

export interface ConnectDeps {
  /** Is there a project with this id? */
  knows(id: string): boolean;
  /** Is the project's folder still there? */
  folderExists(id: string): boolean;
  /** Why the build cannot start now (no key, no model, a meeting, indexing), or null. */
  blockedReason(id: string): string | null;
  /** Index the project; resolves with what was read when the job is done and rejects when it fails. */
  index(id: string, onProgress: (p: IndexProgress) => void): Promise<CoverageSummary | void>;
  /** Write consent `{on:true, history:true}`; the sheet the user just agreed to is that consent. */
  grantConsent(id: string): void;
  build(id: string): Promise<void>;
  /** The free staleness pass after an index that is not followed by a build. Never throws. It must not start a build, whatever consent the project already has. */
  onIndexed(id: string, opts: { autoStart: boolean }): void;
  /** Put a fixed, user-facing sentence in the notes status of the project. */
  report(id: string, message: string): void;
  /** The prepare is starting: drop an earlier "nothing started" sentence, so it does not sit beside a state that worked. */
  clearProblem(id: string): void;
  /** Whether the account has no plan yet, so a plan is to be chosen before anything is read. Absent outside the account provider. */
  planNeeded?(): Promise<boolean>;
  /** A sentence that refuses the prepare because the account's plan has no room for it, or null. Absent outside the account provider. */
  planGate?(id: string): Promise<string | null>;
}

/** The account has no plan yet: nothing was read or started, and the person is to choose a plan first. Decided by this class, never by words. */
export class PlanNeededError extends Error {
  constructor() {
    super('A plan is needed first.');
    this.name = 'PlanNeededError';
  }
}

const READ_FAILED = 'This project could not be read. Check that the folder still exists, then try again.';

export class ProjectConnect {
  private jobs = new Set<Promise<void>>();
  /** True from the call until the index job and the hand-off to the build end: a second prepare would start a second job, and a removal must wait. */
  private busy = false;

  constructor(private readonly deps: ConnectDeps) {}

  /** True while a prepare is running, from the call until its index job and the hand-off to the build end. */
  get inFlight(): boolean {
    return this.busy;
  }

  /**
   * Resolves once indexing has started; indexing and the build go on in the background. The call is the agreement: consent is
   * written after indexing, only when the build can start now and only if `stillAgreed` says the provider, model and address are
   * still the ones the sheet showed (reading a folder can take minutes, and Settings stay open meanwhile).
   */
  async prepare(projectId: string, onProgress: (p: IndexProgress) => void, stillAgreed: () => boolean): Promise<void> {
    if (this.busy) throw new UserFacingError(MSG_CONNECT_BUSY);
    if (!this.deps.knows(projectId)) throw new UserFacingError('Unknown project.');
    if (!this.deps.folderExists(projectId)) throw new UserFacingError(MSG_FOLDER_UNREADABLE);
    if (await this.deps.planNeeded?.()) throw new PlanNeededError();
    const why = await this.deps.planGate?.(projectId);
    if (why) throw new UserFacingError(why);
    // The check waited; another prepare may have started meanwhile.
    if (this.busy) throw new UserFacingError(MSG_CONNECT_BUSY);
    this.busy = true;
    this.deps.clearProblem(projectId);
    let started = false;
    try {
      const indexing = this.deps.index(projectId, onProgress);
      // An index that cannot start (another job runs) rejects at once; tell the person instead of dropping the choice.
      const early = await Promise.race([
        indexing.then(
          () => null,
          (e: unknown) => e,
        ),
        new Promise<null>((r) => setTimeout(() => r(null), 0)),
      ]);
      if (
        early instanceof UserFacingError &&
        !(early instanceof IndexCancelledError || early instanceof IndexProblemError)
      )
        throw new UserFacingError('Another folder is indexing. Try again when it finishes.');
      const job: Promise<void> = this.run(projectId, indexing, stillAgreed).finally(() => {
        this.jobs.delete(job);
        this.busy = false;
      });
      this.jobs.add(job);
      started = true;
    } finally {
      if (!started) this.busy = false;
    }
  }

  /** Resolves when no connect job is running. For tests. */
  async whenIdle(): Promise<void> {
    while (this.jobs.size > 0) await Promise.all([...this.jobs]);
  }

  private async run(id: string, indexing: Promise<CoverageSummary | void>, stillAgreed: () => boolean): Promise<void> {
    let summary: CoverageSummary | void;
    try {
      summary = await indexing;
    } catch (err) {
      // A read the user stopped is not a failure: no sentence, no stored reason, nothing started. The card goes back to its state before.
      if (err instanceof IndexCancelledError) return;
      console.error('[connect] indexing failed');
      this.deps.report(id, err instanceof IndexProblemError ? err.message : READ_FAILED);
      return;
    }
    // The free staleness pass: it consumes the change log of this first read (the whole file list is not a change),
    // so the next catch-up counts only what changed after it. It never starts a build; the build below does.
    this.deps.onIndexed(id, { autoStart: false });
    // The code was not read, so nothing is agreed to or built on this read.
    if (summary?.codeProblem) {
      this.deps.report(id, summary.codeProblem);
      return;
    }
    // Nothing is stored when nothing can be built: no key or model, a meeting running, and so on. The card says why.
    const blocked = this.deps.blockedReason(id);
    if (blocked !== null) {
      this.deps.report(id, blocked);
      return;
    }
    // The agreement was to the destination the sheet named. If Settings moved it while the folder was read, nothing is agreed:
    // no consent, no build, and Prepare project shows the sheet again with the new destination (T25).
    if (!stillAgreed()) {
      this.deps.report(id, PROVIDER_CHANGED_WHILE_READING);
      return;
    }
    try {
      this.deps.grantConsent(id);
      await this.deps.build(id);
    } catch (err) {
      // A missing key or model: say why in the notes status; the index stays. Other errors log a fixed category only.
      if (err instanceof UserFacingError) this.deps.report(id, err.message);
      else console.error('[connect] notes build did not start');
    }
  }
}
