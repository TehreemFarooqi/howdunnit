import { FIRST_PASS_KINDS, LATER_PASS_KINDS } from '../../../brain/understand/episodes';
import { changedPaths, loadStaleReasons } from '../../../brain/understand/refresh';
import { rebuildWhySections } from '../../../brain/understand/page-why';
import { countedParts } from '../../../brain/understand/guide/kept';
import { updateLineHistory } from '../../../brain/index/line-history';
import { textHash } from '../../../brain/index/store';
import { guidePassageTexts } from '../../../brain/lookup/load';
import { errorTag } from '../../../brain/model/errors';
import { lookups } from '../../lookup/lookups';
import { MEETING_RUNNING } from '../../project/consent-text';
import { live } from './stored-notes';
import { BuildRun } from './build-run';
import { stageScope, SYSTEM_FINAL_KEY } from './context';
import { finishedMessage, HISTORY_BUSY, planPagesMessage } from './messages';
import { clampConcurrency, type PageJob } from './page-pool';
import { fitQueue } from './plan-fit';
import { readHistory } from './stage-history';
import { CHAPTERS, runGuideStage, writesOpening, type GuideResult } from './stage-guide';
import { breathe, readFiles } from './stage-files';
import type { BuildContext, BuildResult, StopReason, NotesBuildDeps } from './types';

export { PAGE_CONCURRENCY } from './page-pool';
export { ERROR_TEXT, HISTORY_BUSY } from './messages';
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
//   (2) side by side: the parts of the guide with its closing chapters, and the decisions mined from code comments and commit
//       messages. When those and the files have ended, the project is ready;
//   (3) history: the same pass over conversations and memory notes.
// A provider's error ends the stage it happens in and not the others, so that what they were given is stored; the build then
// ends with that error. A plain async job on the main thread; it imports nothing from Electron. Everything stored stays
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

/**
 * The guide and, beside its parts, the first pass over the history. `written` settles when no note is written any more;
 * `done` when the history has been read too, however either of them ended.
 */
function writeGuide(
  run: BuildRun,
  bc: BuildContext,
  stage: BuildContext,
): { written: Promise<GuideResult>; done: Promise<GuideEnd> } {
  const { deps, store, tree } = run;
  const had = !writesOpening(stage);
  if (had) run.rows.skip('map');
  else run.enter('map');
  let history: Promise<void> | undefined;
  const readDecisions = (): void => {
    history ??= (async () => {
      const stats = await readHistory(run, 'decisions', FIRST_PASS_KINDS);
      if (!stats) return;
      if (stats.steps > 0) run.reading.decisions = stats;
      if (!bc.stopped() && !run.reading.busy && !run.reading.refused) run.leave('decisions');
    })();
    // Thrown where it is awaited; until then the build is stopped and it is not reported as unhandled.
    history.catch(() => bc.stopWith('error'));
  };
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
    // On the account the plan's room is asked once: parts that do not fit are left as they are for Continue preparing.
    parts: async (missing, chapters, opening) => {
      let jobs: PageJob[] = missing.map((p) => ({
        id: p.id,
        topic: store.topics.get(p.id)!,
        run: () => Promise.reject(new Error('a part is written by the guide stage')),
      }));
      const room = (await deps.pageRoom?.()) ?? null;
      if (room) {
        // A part whose key is on record was counted when its call was admitted: the account admits it again for nothing.
        const counted = countedParts(store);
        const fit = fitQueue(
          tree,
          jobs.filter((j) => !counted.has(j.id)),
          room,
        );
        const cut = new Set(fit.cut);
        jobs = jobs.filter((j) => !cut.has(j));
        run.pagesCut = fit.cut.length;
      }
      asked = jobs.map((j) => j.id);
      stale = new Set(asked.filter((id) => tree.node(id)?.status === 'stale'));
      if (stale.size > 0) run.refresh = { done: 0, total: stale.size, files: changedFor(run, [...stale]) };
      // The closing chapters are one unit, as the settings page was. A call that asks only about the opening or about new
      // files is one too: the row is at work while it runs.
      units = asked.length + (chapters ? 1 : 0) || (opening ? 1 : 0);
      if (units > 0) run.enter('pages', units);
      else run.rows.skip('pages');
      return jobs;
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
    let failedParts: string[] = [];
    try {
      const guide = await written;
      if (typeof guide === 'object') {
        failedParts = guide.parts.filter((id) => asked.includes(id));
        if (units > 0) {
          run.rows.count('pages', units);
          run.wallMs.pages = Date.now() - startedAt;
          run.leave('pages');
        }
      }
      return { guide, failedParts };
    } finally {
      // The history is read whether or not there is an opening, only a stop keeps it from starting; and it is waited for
      // however the guide ended, so that nothing is written after the index is closed.
      if (!bc.checkStop()) readDecisions();
      await history;
    }
  };
  return { written, done: whole() };
}

/** Every file gone through, as a row of its own. `entered` is false when there was nothing to do. */
async function goThroughFiles(
  run: BuildRun,
  stage: BuildContext,
  guide: Promise<unknown>,
): Promise<{ stop: StopReason | null; unread: number; entered: boolean }> {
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
  if (!read.stop) {
    if (entered) {
      run.wallMs.files = Date.now() - startedAt;
      run.leave('files');
    } else run.rows.skip('files');
  }
  return { stop: read.stop, unread: read.unread, entered };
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
  const guideStage = stageScope(bc);
  const fileStage = stageScope(bc);
  // Needs no model and takes seconds, so a meeting that starts right after "Ready" finds it done.
  const lines = keepLineHistory(run, bc);
  try {
    // A stage that throws stops the others, and is thrown once all have settled: nothing writes after the index is closed.
    const stopOthers = (err: unknown): never => {
      bc.stopWith('error');
      throw err;
    };
    // The files are counted before anything is read of them, so that the first time left is that of the same files.
    const due = store.entries.unreadCount();
    if (due > 0) run.rows.count('files', 0, due);
    const guideRun = writeGuide(run, bc, guideStage);
    const filesRun = goThroughFiles(run, fileStage, guideRun.written).catch(stopOthers);
    const [guideEnd, filesEnd] = await Promise.allSettled([guideRun.done.catch(stopOthers), filesRun]);
    if (guideEnd.status === 'rejected') throw guideEnd.reason;
    if (filesEnd.status === 'rejected') throw filesEnd.reason;
    const { guide, failedParts } = guideEnd.value;
    const files = filesEnd.value;
    // A stop that came up in a stage (consent, provider, key, meeting, cancel) is the answer, even when it made a call
    // fail: a build that was stopped did not fail.
    const stopped = bc.checkStop();
    if (stopped) return run.ended(stopped);
    if (run.reading.refused) {
      bc.errorCategory = run.reading.refused;
      return run.ended('error');
    }
    if (typeof guide === 'string' && guide !== 'failed') {
      bc.errorCategory = guideStage.errorCategory;
      return run.ended(guide);
    }
    if (files.stop) {
      bc.errorCategory = fileStage.errorCategory;
      return run.ended(files.stop);
    }
    // Only an opening can fail: with fewer than three parts in it there is nothing to write.
    if (guide === 'failed') {
      bc.errorCategory = 'unreadable';
      return run.ended('error');
    }
    for (const id of failedParts) run.failed.add(id);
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
    if (refused && run.counts().written === 0) return endRefused();
    // With no part stored nothing can be asked: a failed build, which the card remembers and offers to continue.
    if (run.failed.size > 0 && run.counts().written === 0) return { ...run.result('error'), message: wrote() };
    // The history read beside the parts may have found decisions about a part that was stored meanwhile.
    if (run.reading.first) {
      try {
        await rebuildWhySections(store, run.tree, { topicIds: live(store).map((t) => t.id), redact: bc.redact });
      } catch (err) {
        console.error(`[notes] rebuilding the why sections failed: ${errorTag(err)}`);
      }
    }
    const whole = !refused && guide.parts.length === 0 && guide.chapters.length === 0 && files.unread === 0;
    store.meta.set(SYSTEM_FINAL_KEY, whole ? '1' : '0');
    run.reachReady();
    void lookups.reload(store.path);
    // A stop that came up since the last stage (a meeting, a key or provider change, consent withdrawn) is the answer, not a finished build.
    const beforeHistory = bc.checkStop();
    if (beforeHistory) return run.ended(beforeHistory);
    // (3) History: conversations and memory notes, after the project is ready. No page is rewritten because of what it adds. A provider
    // that gave no answer for TEMPORARY_GIVE_UP_MS in the first pass is not asked again for another TEMPORARY_GIVE_UP_MS: the next build reads what is left.
    if (!run.reading.busy) {
      const stats = await readHistory(run, 'history', LATER_PASS_KINDS);
      if (stats && stats.steps > 0) run.reading.history = stats;
      const late = bc.checkStop();
      if (late) return run.ended(late);
      if (run.reading.refused) {
        bc.errorCategory = run.reading.refused;
        return run.ended('error');
      }
    }
    // What was said of a file that changed or went is gone by now, and so is the text its vectors were made from.
    const sweep = store.textVectors.sweeping(guidePassageTexts(store).map(textHash));
    while (!sweep.next().done) await breathe();
    // The row of the history ends here, so that the card does not go on saying that it is read.
    run.leave('history');
    if (refused) return endRefused();
    if (run.reading.busy)
      return run.result(
        'history-busy',
        run.pagesCut > 0 ? `${HISTORY_BUSY} ${planPagesMessage(run.pagesCut)}` : undefined,
      );
    if (run.pagesCut > 0) return run.result('plan-pages', planPagesMessage(run.pagesCut));
    const didNothing =
      bc.stages.length === 0 && !files.entered && run.reading.decisions === null && run.reading.history === null;
    // A page left out of date because it was declined makes even a run with nothing else to do no `nothing-to-do`.
    if (didNothing && !guide.outdated) return run.result('nothing-to-do');
    const left = run.failed.size > 0 || guide.chapters.length > 0;
    return { ...run.result('finished', wrote()), ...(left ? { incomplete: true as const } : {}) };
  } finally {
    guideStage.dispose();
    fileStage.dispose();
    // Waited for however the build ends: nothing writes after the index is closed.
    await lines;
    await run.finish();
    // However the build ended: a question that follows is answered from what it wrote.
    void lookups.reload(store.path);
  }
}
