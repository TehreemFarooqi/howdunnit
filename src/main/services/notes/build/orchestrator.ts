import { changedPaths, loadStaleReasons } from '../../../brain/understand/refresh';
import { episodePlan } from '../../../brain/understand/episodes';
import { updateLineHistory } from '../../../brain/index/line-history';
import { textHash } from '../../../brain/index/store';
import { guidePassageTexts } from '../../../brain/lookup/load';
import { errorTag } from '../../../brain/model/errors';
import { lookups } from '../../lookup/lookups';
import { CallLimit } from '../../temporary';
import { inOrderQueue } from '../decision-mining';
import { MEETING_RUNNING } from '../../project/consent-text';
import { extractModelFor } from '../../../../shared/models';
import { specOf } from '../../../../shared/providers';
import type { HistoryStop } from '../../../../shared/types';
import { BuildRun } from './build-run';
import { stageScope, SYSTEM_FINAL_KEY } from './context';
import { finishedMessage, historyStopFor } from './messages';
import { clampConcurrency } from './page-pool';
import {
  HISTORY_CALLS,
  HISTORY_CALLS_AT_AN_ADDRESS,
  HISTORY_CALLS_BESIDE_FILES,
  readHistory,
  rebuildWhy,
} from './stage-history';
import { CHAPTERS, guideDue, runGuideStage, writesOpening, type GuideResult } from './stage-guide';
import { breathe, readFiles } from './stage-files';
import type { BuildContext, BuildResult, StopReason, NotesBuildDeps } from './types';

export { PAGE_CONCURRENCY } from './page-pool';
export { ERROR_TEXT } from './messages';
export type {
  BuildProgress,
  BuildResult,
  Consent,
  NotesLlm,
  StageName,
  StageStats,
  StopReason,
  NotesBuildDeps,
} from './types';

// The build of the project notes, under one consent and one set of stop rules; each stage skips what it has already stored.
//   From the start, beside the rest: every file is gone through (sentences on a small model, vectors on this computer), and
//   which commit last changed which lines is read from Git.
//   (1) the map: the opening of the guide;
//   (2) side by side: the parts of the guide with its closing chapters, and one pass that mines decisions from every piece of
//       history (code comments, commit messages, conversations, memory notes). When the guide and the files have ended, the
//       project is ready, and the pass goes on with what is left.
// A provider's error ends the stage it happens in and not the others, so that what they were given is stored; the build then
// ends with that error. Once the project is ready, what stops the history stops nothing else: the build ends as it would
// have, and says why history is left. A plain async job on the main thread; it imports nothing from Electron. Everything stored stays
// stored when the build stops. Page text is never logged.

/** The preconditions, in the order a user would fix them; the run started, or the result that ends it. */
function start(deps: NotesBuildDeps): { run: BuildRun; bc: BuildContext & { dispose(): void } } | BuildResult {
  const run = new BuildRun(deps, { pageConcurrency: clampConcurrency(deps.pageConcurrency) });
  if (deps.meetingActive()) return run.result('meeting', MEETING_RUNNING);
  if (deps.isIndexing()) return run.result('indexing');
  const consent = deps.consent();
  if (!consent?.on) return run.result('consent');
  const provider = deps.currentProvider();
  const llm = deps.llm();
  if (!llm) return run.result('key');
  if (!llm.model) return run.result('no-model');
  if (!run.store.fileTable.hasCurrentFileIndex()) return run.result('not-indexed');
  if (deps.signal?.aborted) return run.result('cancelled');
  return { run, bc: run.begin({ llm, provider }) };
}

/** The files a page marked out of date was marked for, or the files it was written from that changed since. */
function changedFor(run: BuildRun, ids: readonly string[]): string[] {
  const { store, tree } = run;
  const reasons = loadStaleReasons(store);
  const files = new Set<string>();
  for (const id of ids) {
    const saved = reasons[id];
    const because = saved?.length
      ? saved
      : tree.snapshot(id).flatMap(({ rel, hash }) => {
          const now = store.files.fileHash(rel);
          return now === hash ? [] : [`${rel} ${now === null ? 'deleted' : 'changed'}`];
        });
    for (const f of changedPaths(because)) files.add(f);
  }
  return [...files].slice(0, 10);
}

interface GuideEnd {
  guide: GuideResult;
  failedParts: string[];
}

/** The guide: settles when no note is written any more. `readDecisions` starts the history beside its parts. */
function writeGuide(run: BuildRun, stage: BuildContext, readDecisions: () => void): Promise<GuideEnd> {
  const { tree } = run;
  const had = !writesOpening(stage);
  run.wholeGuide = !had;
  if (had) run.rows.skip('map');
  else run.enter('map');
  let units = 0;
  let done = 0;
  let asked: string[] = [];
  let stale = new Set<string>();
  const startedAt = Date.now();
  const written = runGuideStage(stage, {
    concurrency: run.concurrency,
    opened: () => {
      if (!had) run.leave('map');
      readDecisions();
    },
    parts: async (missing, chapters, opening) => {
      asked = missing.map((p) => p.id);
      stale = new Set(asked.filter((id) => tree.node(id)?.status === 'stale'));
      if (stale.size > 0) run.refresh = { done: 0, total: stale.size, files: changedFor(run, [...stale]) };
      // The closing chapters are one unit, as the settings page was. A call that asks only about the opening or about new
      // files is one too: the row is at work while it runs.
      units = asked.length + (chapters ? 1 : 0) || (opening ? 1 : 0);
      if (units > 0) run.enter('pages', units);
      else run.rows.skip('pages');
      return missing;
    },
    stored: (id) => {
      run.markWritten(id);
      // The system page goes with the first part and is no unit of the row.
      if (id === 'system') return;
      if (run.refresh && stale.has(id)) run.refresh = { ...run.refresh, done: run.refresh.done + 1 };
      run.rows.count('pages', ++done);
      run.progress();
    },
  });
  const whole = async (): Promise<GuideEnd> => {
    const guide = await written;
    let failedParts: string[] = [];
    if (typeof guide === 'object') {
      failedParts = guide.parts.filter((id) => asked.includes(id));
      if (units > 0) {
        run.rows.count('pages', units);
        run.wallMs.pages = Date.now() - startedAt;
        run.leave('pages');
      }
    }
    return { guide, failedParts };
  };
  return whole();
}

/** Every file gone through, as a row of its own. `entered` is false when there was nothing to do. */
async function goThroughFiles(
  run: BuildRun,
  stage: BuildContext,
  guide: Promise<unknown>,
): Promise<{ stop: StopReason | null; unread: number; vectorsStopped: boolean; entered: boolean }> {
  const startedAt = Date.now();
  let entered = false;
  const read = await readFiles(
    stage,
    (done, total) => {
      run.rows.count('files', done, total);
      run.progress();
    },
    { embedder: async () => (await run.deps.embedder?.()) ?? null, guide },
    (total) => {
      entered = true;
      // The notes are not final until these files are in, vectors and all, also when this stops half way.
      run.store.meta.set(SYSTEM_FINAL_KEY, '0');
      run.enter('files', total);
    },
  );
  if (read.fatal !== undefined) throw read.fatal;
  // Nor are they while a vector is missing, also when no file had anything to do: Catch up goes by this.
  if (read.vectorsStopped) run.store.meta.set(SYSTEM_FINAL_KEY, '0');
  if (!read.stop && !read.vectorsStopped) {
    if (entered) {
      run.wallMs.files = Date.now() - startedAt;
      run.leave('files');
    } else run.rows.skip('files');
  }
  return { stop: read.stop, unread: read.unread, vectorsStopped: read.vectorsStopped, entered };
}

/**
 * Why a build that is ready leaves history unread, or undefined when it leaves none. A stop the person pressed is the
 * answer whatever else ended the pass.
 */
function historyStopOf(run: BuildRun, bc: BuildContext): HistoryStop | undefined {
  const { remaining, why } = run.reading;
  if (remaining === 0) return undefined;
  const { provider, model } = bc.llm;
  const code = run.deps.signal?.aborted ? 'cancelled' : (why ?? 'app error');
  return historyStopFor(code, provider, extractModelFor(provider, model) ?? model);
}

/** The most history calls open at once, once nothing else is calling. */
const mostHistoryCalls = (bc: BuildContext): number =>
  specOf(bc.llm.provider)?.kind === 'address' ? HISTORY_CALLS_AT_AN_ADDRESS : HISTORY_CALLS;

/** A history pass that threw, in a project that is ready: what it left is counted, and nothing else changes. */
function historyFailed(run: BuildRun, err: unknown): void {
  console.error(`[notes] reading history failed: ${errorTag(err)}`);
  run.reading.why ??= 'app error';
  run.reading.remaining = episodePlan(run.store).episodes.length;
}

/**
 * What goes on by itself after a meeting: the history of a project that is ready, with no call for a page, a chapter or a
 * file. The build is ready from its first moment and ends as `finished`, saying why history is left if any is.
 */
async function readRestOfHistory(run: BuildRun, bc: BuildContext): Promise<BuildResult> {
  try {
    run.reachReady();
    await readHistory(run, new CallLimit(mostHistoryCalls(bc)), inOrderQueue()).catch((err: unknown) =>
      historyFailed(run, err),
    );
    run.leave('history');
    const historyStop = historyStopOf(run, bc);
    return { ...run.result('finished'), ...(historyStop ? { historyStop } : {}) };
  } finally {
    await run.finish();
    void lookups.reload(run.store.path);
  }
}

/** How often the stop rules are asked while nothing else would ask them. */
const WATCH_EVERY_MS = 500;

/** Which commit last changed which lines of each file. A failure or a stop here changes nothing about being ready. */
async function keepLineHistory({ store }: BuildRun, bc: BuildContext): Promise<void> {
  const first = store.fileTable.anyFile();
  if (!first) return;
  // A meeting or a changed key has to end this too.
  const watch = setInterval(() => bc.checkStop(), WATCH_EVERY_MS);
  try {
    const root = first.path.slice(0, -(first.rel.length + 1));
    await updateLineHistory(store, root, { signal: bc.signal });
  } catch (err) {
    if (!bc.stopped()) console.error(`[notes] reading which commit changed which lines failed: ${errorTag(err)}`);
  } finally {
    clearInterval(watch);
  }
}

export async function buildNotes(deps: NotesBuildDeps): Promise<BuildResult> {
  const s = start(deps);
  if (!('run' in s)) return s;
  const { run, bc } = s;
  const { store } = run;
  if (deps.historyOnly) return readRestOfHistory(run, bc);
  const guideStage = stageScope(bc);
  const fileStage = stageScope(bc);
  // Needs no model and takes seconds, so a meeting that starts right after "Ready" finds it done.
  const lines = keepLineHistory(run, bc);
  // The history: one pass, started once, that outlasts ready. It writes through the queue the why sections are built in.
  const due = store.entries.unreadCount();
  const mostCalls = mostHistoryCalls(bc);
  // A project that can be used and has no page to write or look at again stays ready whatever happens to its history
  // before the ready point: a refusal, a meeting or Stop only leaves history unread. Asked before anything is read or written.
  const nothingDue = run.tree.count() > 0 && !guideDue(guideStage);
  /**
   * Only when the files were all gone through too, vectors and all: else the build ends with its reason, or nobody learns why
   * files are unread, and nothing makes the vectors.
   */
  const filesThrough = (files: { unread: number; vectorsStopped: boolean }): boolean =>
    files.unread === 0 && !files.vectorsStopped;
  const goesOn = (files: { unread: number; vectorsStopped: boolean }): boolean =>
    nothingDue && filesThrough(files) && bc.checkStop() !== 'consent';
  const historyCalls = new CallLimit(due > 0 ? HISTORY_CALLS_BESIDE_FILES : mostCalls);
  const writes = inOrderQueue();
  let history: Promise<void> | undefined;
  const startHistory = (): void => {
    history ??= readHistory(run, historyCalls, writes);
    // Thrown where it is awaited; until then the build is stopped and it is not reported as unhandled.
    history.catch(() => bc.stopWith('error'));
  };
  try {
    // A stage that throws stops the others, and is thrown once all have settled: nothing writes after the index is closed.
    const stopOthers = (err: unknown): never => {
      bc.stopWith('error');
      throw err;
    };
    // The files are counted before anything is read of them, so that the first time left is that of the same files.
    if (due > 0) run.rows.count('files', 0, due);
    const guideRun = writeGuide(run, guideStage, startHistory);
    // A build that can no longer become ready reads no further history: the open calls end and what they found is kept.
    const guideDone = guideRun.then((end) => {
      const { guide } = end;
      const nothingStored = (end.failedParts.length > 0 || (typeof guide === 'object' && guide.refused)) && !hasParts();
      if (!nothingDue && (typeof guide === 'string' || nothingStored)) run.noMoreHistory.abort();
      return end;
    }, stopOthers);
    const hasParts = (): boolean => run.counts().written > 0;
    const filesRun = goThroughFiles(run, fileStage, guideRun).then((end) => {
      if ((end.stop || end.vectorsStopped) && !(nothingDue && filesThrough(end))) run.noMoreHistory.abort();
      historyCalls.raise(mostCalls);
      return end;
    }, stopOthers);
    const [guideEnd, filesEnd] = await Promise.allSettled([guideDone, filesRun]);
    if (guideEnd.status === 'rejected') throw guideEnd.reason;
    if (filesEnd.status === 'rejected') throw filesEnd.reason;
    const { guide: guideSaid, failedParts } = guideEnd.value;
    const files = filesEnd.value;
    for (const id of failedParts) run.failed.add(id);
    const refusedAccount = (): BuildResult => {
      bc.errorCategory = run.reading.refused;
      return run.ended('error');
    };
    /** How the build ends when the guide and the files leave it nothing to be ready with, or null when it goes on. */
    const endBeforeReady = (): (() => BuildResult) | null => {
      if (goesOn(files)) return null;
      // A stop that came up in a stage (consent, provider, key, meeting, cancel) is the answer, even when it made a call
      // fail: a build that was stopped did not fail.
      const stopped = bc.checkStop();
      if (stopped) return () => run.ended(stopped);
      if (run.reading.refused) return refusedAccount;
      if (typeof guideSaid === 'string' && guideSaid !== 'failed')
        return () => {
          bc.errorCategory = guideStage.errorCategory;
          return run.ended(guideSaid);
        };
      if (files.stop) {
        const stop = files.stop;
        return () => {
          bc.errorCategory = fileStage.errorCategory;
          return run.ended(stop);
        };
      }
      // Only an opening can fail: with fewer than three parts in it there is nothing to write.
      if (guideSaid === 'failed')
        return () => {
          bc.errorCategory = 'unreadable';
          return run.ended('error');
        };
      return null;
    };
    /** A build that ends before ready reads the history out first, and then asks again how it ends. */
    const endAfterHistory = async (end: () => BuildResult): Promise<BuildResult> => {
      await history;
      return (endBeforeReady() ?? end)();
    };
    const early = endBeforeReady();
    if (early) return await endAfterHistory(early);
    // Past endBeforeReady the guide says what it wrote, or had nothing to write and was stopped before it could say so.
    const guide: Exclude<GuideResult, string> = typeof guideSaid === 'object' ? guideSaid : { parts: [], chapters: [] };
    // A stop may have come before the history was started: the pass then asks nothing and counts what is left.
    if (nothingDue) startHistory();
    /** What a build that ran to its end says it wrote. */
    const wrote = (): string =>
      finishedMessage({
        pagesThisBuild: run.written.filter((id) => id !== 'system' && id !== 'settings').length,
        pages: run.counts(),
        failed: run.failed.size,
        settingsFailed: guide.chapters.length === CHAPTERS.length,
        settingsPartly: guide.chapters.length > 0 && guide.chapters.length < CHAPTERS.length,
        filesUnread: files.unread,
      });
    /** A call of the guide stayed refused: the run goes on to its end, and ends by saying so. */
    const refused = guide.refused === true;
    const endRefused = (): BuildResult => {
      bc.errorCategory = 'request refused';
      return run.ended('error');
    };
    if (refused && run.counts().written === 0) return await endAfterHistory(endRefused);
    // With no part stored nothing can be asked: a failed build, which the card remembers and offers to continue.
    if (run.failed.size > 0 && run.counts().written === 0)
      return await endAfterHistory(() => ({ ...run.result('error'), message: wrote() }));
    // The sections are built again from the decisions there are now: parts were stored while the history was being read.
    if (run.reading.byKind) await rebuildWhy(run, writes, run.reading.underWay !== undefined);
    // Refused while that ran, or before: the project does not become ready.
    if (run.reading.refused && !goesOn(files)) return await endAfterHistory(refusedAccount);
    const whole =
      !refused && guide.parts.length === 0 && guide.chapters.length === 0 && !files.stop && filesThrough(files);
    store.meta.set(SYSTEM_FINAL_KEY, whole ? '1' : '0');
    run.reachReady();
    void lookups.reload(store.path);
    // The history left to read. No page is rewritten because of what it adds, only its why section. From here on the
    // project is ready, and nothing that happens to the history changes how the build ends.
    await history?.catch((err: unknown) => historyFailed(run, err));
    // What was said of a file that changed or went is gone by now, and so is the text its vectors were made from.
    const sweep = store.textVectors.sweeping(guidePassageTexts(store).map(textHash));
    while (!sweep.next().done) await breathe();
    // The row of the history ends here, so that the card does not go on saying that it is read.
    run.leave('history');
    const historyStop = historyStopOf(run, bc);
    const withStop = (r: BuildResult): BuildResult => (historyStop ? { ...r, historyStop } : r);
    if (refused) return withStop(endRefused());
    const didNothing =
      bc.stages.length === 0 && !files.entered && run.reading.decisions === null && run.reading.history === null;
    // A page left out of date because it was declined makes even a run with nothing else to do no `nothing-to-do`.
    if (didNothing && !guide.outdated && !historyStop) return run.result('nothing-to-do');
    const left = run.failed.size > 0 || guide.chapters.length > 0;
    return withStop({ ...run.result('finished', wrote()), ...(left ? { incomplete: true as const } : {}) });
  } finally {
    // Waited for however the build ends: nothing writes after the index is closed.
    await history?.catch(() => undefined);
    guideStage.dispose();
    fileStage.dispose();
    // Waited for however the build ends: nothing writes after the index is closed.
    await lines;
    await run.finish();
    // However the build ended: a question that follows is answered from what it wrote.
    void lookups.reload(store.path);
  }
}
