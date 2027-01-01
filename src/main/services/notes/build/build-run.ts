import type { Store } from '../../../brain/index/store';
import { syncSectionVectors } from '../../../brain/understand/section-vectors';
import { NoteTree } from '../../../brain/understand/tree';
import { extractModelFor } from '../../../../shared/models';
import { createStageRows, STAGE_ORDER, type StageRows } from '../stage-rows';
import { readSpent, saveSpent } from '../build-record';
import type { KindCounts, MiningResult } from '../decision-mining';
import { CallLimit } from '../../temporary';
import { coverageOf, hasPage, live } from './stored-notes';
import { SYSTEM_FINAL_KEY, createBuildContext } from './context';
import { errorText, stopMessage, withPages } from './messages';
import type {
  BuildContext,
  BuildProgress,
  BuildResult,
  NotesLlm,
  StageName,
  StageStats,
  StopReason,
  NotesBuildDeps,
} from './types';

/** How often the running spend is written to the project's index. */
const SPEND_SAVE_EVERY_MS = 15_000;

const stageOf = (name: string): StageName => (name === 'opening' ? 'map' : name === 'files' ? 'files' : 'pages');

/** The per-run records folded into one entry per stage, in stage order. */
function foldStages(
  runs: StageStats[],
  decisions: StageStats | null,
  history: StageStats | null,
  wall: Partial<Record<StageName, number>>,
): StageStats[] {
  const by = new Map<StageName, StageStats>();
  if (decisions) by.set('decisions', decisions);
  if (history) by.set('history', history);
  for (const r of runs) {
    const name = stageOf(r.name);
    const s = by.get(name) ?? { name, ms: 0, steps: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    s.ms += r.ms;
    s.steps += r.steps;
    s.inputTokens += r.inputTokens;
    s.outputTokens += r.outputTokens;
    s.costUsd += r.costUsd;
    // Runs of this stage overlap, so their own times add up to more than the stage took.
    if (wall[name] !== undefined) s.wallMs = wall[name];
    by.set(name, s);
  }
  return STAGE_ORDER.flatMap((n) => {
    const s = by.get(n);
    return s ? [s] : [];
  });
}

/** What the history pass has read and found so far in this build; `decisions` and `history` are its numbers before and after ready. */
export interface HistoryTally {
  /** Pieces of history the pass left unread: it was stopped, gave up or was refused. */
  remaining: number;
  /** Pieces left out because they keep failing. */
  leftOut: number;
  /** Why the pass left pieces unread: the stop of the build, or what `MiningResult.why` says. */
  why?: string;
  /** Set as soon as a call is refused for a reason waiting does not cure: the build ends with that reason. */
  refused?: string;
  /** Set while the pass runs: the pieces done and in all. */
  underWay?: { done: number; total: number };
  /** The pieces done when the why sections were last built from the records of the running pass, from ready on. */
  whyAt?: number;
  /** When they were last built, on the build's clock. */
  whyEndedAt?: number;
  /** Pieces read by kind, as of the pass's last report; absent when no pass ran. */
  byKind?: KindCounts;
  pass?: MiningResult;
  decisions: StageStats | null;
  history: StageStats | null;
}

/** In a project's index: it has been ready once. */
export const WAS_READY_KEY = 'was-ready';

/** The state of one build, from the preconditions to the result: what it wrote, how far it got and what it reports. */
export class BuildRun {
  readonly store: Store;
  readonly tree: NoteTree;
  /** Null until the preconditions pass. */
  ctx: (BuildContext & { dispose(): void }) | null = null;
  /** The notes this build stored, whether or not a word of them changed. */
  private readonly stored: string[] = [];
  private readonly textAtStart: ReadonlyMap<string, string>;
  readonly failed = new Set<string>();
  readonly reading: HistoryTally = {
    remaining: 0,
    leftOut: 0,
    decisions: null,
    history: null,
  };
  atReady: BuildResult['atReady'];
  /** Aborted once the build can no longer become ready: no further history call starts. */
  readonly noMoreHistory = new AbortController();
  /** When the project became ready, as time since the build started; null until then. */
  readyMs: number | null = null;
  /** The same moment as a time of day. */
  readyAt: number | null = null;
  /** Time from entering a stage to leaving it, once it has been left; for the stages whose runs go side by side. */
  readonly wallMs: Partial<Record<StageName, number>> = {};
  /** The background vector sync started when the project became ready. */
  readyVectors: Promise<void> | undefined;
  /** Topic pages written side by side; a rate limit halves it and answered calls bring it back. */
  readonly concurrency: CallLimit;
  private readonly concurrencyStart: number;
  stage: StageName = 'map';
  refresh: { done: number; total: number; files: string[] } | null = null;
  /** The opening is written, and with it the whole guide. */
  wholeGuide = false;
  ready = false;
  /** Replaced when the build begins, by the rows it expects. */
  rows: StageRows = createStageRows([]);
  private readonly buildStart: number;
  private lastSpentSave = 0;
  private estimated = false;
  private priced = false;

  constructor(
    readonly deps: NotesBuildDeps,
    opts: { pageConcurrency: number },
  ) {
    this.store = deps.store;
    this.tree = new NoteTree(this.store);
    this.textAtStart = new Map(this.tree.catalogue().map((c) => [c.id, this.tree.node(c.id)!.text]));
    this.buildStart = Date.now();
    this.concurrencyStart = opts.pageConcurrency;
    this.concurrency = new CallLimit(opts.pageConcurrency);
  }

  /** The context of a build that passed its preconditions; the stored spend, the expected rows and the progress hook. */
  begin(start: { llm: NotesLlm; provider: string }): BuildContext & { dispose(): void } {
    const { deps, store, tree } = this;
    const bc = createBuildContext(deps, {
      store,
      tree,
      projectName: deps.projectName,
      start,
    });
    this.ctx = bc;
    // What earlier unfinished runs of this preparation spent counts in this run's total.
    bc.sunkUsd = readSpent(store);
    // A build of notes with no final system page yet (a first or continued build) lists its stages from the first report; any other build lists a stage once it starts.
    // Decisions is listed only when the history read can run: the provider has an extract model.
    this.estimated = store.meta.get(SYSTEM_FINAL_KEY) !== '1';
    const canReadHistory = extractModelFor(start.llm.provider, start.llm.model) !== null;
    this.rows = createStageRows(
      this.estimated ? ['map', ...(canReadHistory ? (['decisions'] as const) : []), 'pages', 'files'] : [],
    );
    this.priced = bc.llm.pricing === 'known';
    bc.progress = () => this.progress();
    return bc;
  }

  markWritten(id: string): void {
    if (!this.stored.includes(id)) this.stored.push(id);
  }

  /** The notes this build wrote: those it stored with other text than they had before it. */
  get written(): string[] {
    return this.stored.filter((id) => this.tree.node(id)?.text !== this.textAtStart.get(id));
  }

  counts(): { written: number; planned: number } {
    try {
      const l = live(this.store);
      return { written: l.filter(hasPage).length, planned: l.length };
    } catch {
      return { written: 0, planned: 0 };
    }
  }

  /** Store the spend of the preparation so far, so a run that continues it counts the whole. A failed write is not the build's failure. */
  keepSpent(): void {
    if (!this.ctx) return;
    try {
      saveSpent(this.store, this.ctx.spentUsd());
    } catch {
      // A convenience; the build goes on.
    }
  }

  /** At most every 15 seconds, so a crash loses little of the spend line. */
  private keepSpentNowAndThen(): void {
    if (Date.now() - this.lastSpentSave < SPEND_SAVE_EVERY_MS) return;
    this.lastSpentSave = Date.now();
    this.keepSpent();
  }

  progress(): void {
    const bc = this.ctx!;
    this.keepSpentNowAndThen();
    this.emit(this.stage, {
      steps: bc.stages.reduce((n, st) => n + st.steps, 0),
      ...(this.refresh ? { refresh: this.refresh } : {}),
    });
  }

  /** The progress of the history pass: its stage and pieces, with no steps and no refresh. */
  readingProgress(name: 'decisions' | 'history', done: number, total: number): void {
    this.keepSpentNowAndThen();
    // Before ready the pass runs beside the pages being written again, which the card goes on naming.
    const updating = name === 'decisions' && this.refresh ? { refresh: this.refresh } : {};
    this.emit(name, { steps: 0, reading: { done, total }, ...updating });
  }

  /** The one place a progress event is made; what differs between a stage and a history pass is `extra`. */
  private emit(
    stage: StageName,
    extra: Pick<BuildProgress, 'steps'> & Partial<Pick<BuildProgress, 'refresh' | 'reading'>>,
  ): void {
    try {
      const pages = this.counts();
      this.rows.topics(pages.planned);
      this.deps.onProgress?.({
        rows: this.rows.rows(),
        ready: this.ready,
        priced: this.priced,
        estimated: this.estimated,
        written: this.tree.count(),
        planned: pages.planned > 0 ? pages.planned + 1 : 0,
        stage,
        pagesWritten: pages.written,
        pagesPlanned: pages.planned,
        coverage: coverageOf(this.store),
        spentUsd: this.ctx!.spentUsd(),
        ...extra,
      });
    } catch {
      // A window that wanted progress may be gone; the build goes on.
    }
  }

  /** The project's rows end and it counts as ready; the event that says so is the caller's, so one event can cover this and what comes with it. */
  markReady(): void {
    this.rows.end();
    this.ready = true;
    this.rows.dropWaiting();
  }

  enter(next: StageName, total?: number): void {
    this.stage = next;
    this.rows.start(next, total);
    this.progress();
  }

  /** This stage has ended; others may still run. */
  leave(name: StageName): void {
    this.rows.end(name);
    this.progress();
  }

  result(reason: StopReason, message?: string): BuildResult {
    const { ctx, reading } = this;
    if (reason !== 'finished') this.keepSpent();
    const pages = this.counts();
    // A stop in the middle of a build says how far the notes got.
    const base =
      message ?? (reason === 'finished' || reason === 'error' ? '' : stopMessage(reason, this.deps.currentProvider()));
    const progressed = ctx !== null && pages.planned > 0 && reason !== 'nothing-to-do' && reason !== 'finished';
    const total = Date.now() - this.buildStart;
    return {
      reason,
      message: progressed ? withPages(base, pages) : base,
      written: this.written,
      dropped: [...this.failed].filter((id) => !this.tree.node(id)),
      spentUsd: ctx?.spentUsd() ?? 0,
      steps: ctx?.stages.reduce((n, st) => n + st.steps, 0) ?? 0,
      pages,
      coverage: ctx ? coverageOf(this.store) : null,
      stages: foldStages(ctx?.stages ?? [], reading.decisions, reading.history, this.wallMs),
      historyRemaining: reading.remaining,
      historyLeftOut: reading.leftOut,
      ...(reading.pass ? { historyPass: reading.pass } : {}),
      ...(this.wholeGuide ? { wholeGuide: true as const } : {}),
      msUntilReady: this.readyMs ?? total,
      msTotal: total,
      ...(this.atReady ? { atReady: this.atReady } : {}),
      pageConcurrencyUsed: { start: this.concurrencyStart, end: this.concurrency.now },
    };
  }

  /** The result for a stage that ended with something other than success. */
  ended(reason: StopReason): BuildResult {
    if (reason === 'error') {
      const { errorCategory = 'provider error', llm } = this.ctx!;
      return { ...this.result('error', errorText(errorCategory, llm.provider, llm.model)), errorCategory };
    }
    return this.result(reason);
  }

  /** The ready point: rows ended, vectors started in the background, the history figures at that moment. */
  reachReady(): void {
    // The project is ready: the guide is written and the files are gone through. What is read from here on reaches answers through the ledger.
    this.readyAt = Date.now();
    // The sections were built just before, so the next build of them waits its time from here.
    this.reading.whyEndedAt = this.ctx!.clock.now();
    this.readyMs = this.readyAt - this.buildStart;
    // From here on the project has been ready once, which tells a later run of the account that it is a catch-up.
    this.store.meta.set(WAS_READY_KEY, '1');
    if (!this.ready) {
      // The rows are ended here, and the event that says so is sent.
      this.markReady();
      this.progress();
    }
    // History still to be read goes on in a row of its own, with the same numbers.
    const { underWay, byKind } = this.reading;
    this.reading.whyAt = underWay?.done ?? 0;
    if (underWay && underWay.done < underWay.total) {
      this.stage = 'history';
      this.rows.start('history', underWay.total);
      this.rows.count('history', underWay.done);
      this.readingProgress('history', underWay.done, underWay.total);
    }
    // The vectors of the pages written so far, in the background: this is not awaited, so it adds nothing to the time until ready.
    this.readyVectors = this.syncVectors();
    if (byKind) {
      const byStatus: Record<string, number> = {};
      const allDecisions = this.store.decisions.all();
      for (const d of allDecisions) byStatus[d.status] = (byStatus[d.status] ?? 0) + 1;
      this.atReady = { decisions: { total: allDecisions.length, byStatus }, piecesReadByKind: { ...byKind } };
    }
  }

  /** A user stop, consent withdrawn or a meeting ends the vector sync; spending is not a reason, embedding costs nothing. */
  private stopVectors(): boolean {
    const { deps } = this;
    return deps.signal?.aborted === true || !deps.consent()?.on || deps.meetingActive();
  }

  /** Makes the missing section vectors. Never throws and never fails the build. */
  async syncVectors(): Promise<void> {
    const { deps } = this;
    if (!deps.embedder) return;
    let release: (() => void) | undefined;
    try {
      // A build that has been stopped does not load the model for this; and with no pages yet there is nothing to embed.
      if (this.stopVectors() || this.tree.count() === 0) return;
      release = deps.vectorSyncGuard?.();
      const embedder = await deps.embedder();
      if (embedder) await syncSectionVectors(this.store, embedder, { shouldStop: () => this.stopVectors() });
    } catch {
      // matching by meaning stays on keywords until the next sync
    } finally {
      try {
        release?.();
      } catch {
        // a mark that cannot be lifted must not fail the build
      }
    }
  }

  /** Every way out of a build that had pages to work on ends with the vectors of the pages there are. */
  async finish(): Promise<void> {
    await this.readyVectors;
    await this.syncVectors();
    this.ctx?.dispose();
  }
}
