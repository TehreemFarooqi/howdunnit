import { buildMapDigest } from '../../../brain/understand/map-digest';
import { FIRST_PASS_KINDS, LATER_PASS_KINDS } from '../../../brain/understand/episodes';
import { clearStaleReasons } from '../../../brain/understand/refresh';
import { MEETING_RUNNING } from '../../project/consent-text';
import { live } from './stored-notes';
import { BuildRun } from './build-run';
import { retryTemporary } from './context';
import {
  MAP_FAILED,
  PAGE_NOT_REWRITTEN,
  PAGE_REWRITTEN,
  SETTINGS_NOT_WRITTEN,
  SETTINGS_REWRITTEN,
  finishedMessage,
  HISTORY_BUSY,
  planPagesMessage,
} from './messages';
import { clampConcurrency, writePages } from './page-pool';
import { planPages } from './page-plan';
import { fitQueue } from './plan-fit';
import { readHistory } from './stage-history';
import { runMapStage } from './stage-map';
import { writeTopicPage } from './stage-page';
import { writeSettingsPage } from './stage-settings';
import { runSystemStage } from './stage-system';
import type { BuildContext, BuildResult, StopReason, NotesBuildDeps } from './types';

export { PAGE_CONCURRENCY } from './page-pool';
export { MAX_STEP_OUTPUT_TOKENS } from './context';
export { ERROR_TEXT, HISTORY_BUSY } from './messages';
export type {
  BuildProgress,
  BuildResult,
  Consent,
  NotesLlm,
  PageLosses,
  StageName,
  StageStats,
  StopReason,
  NotesBuildDeps,
} from './types';

// The build of the project notes: stages that run in order under one consent and one set of stop rules, each skipped when it
// has nothing to do.
//   (1) the map;
//   (2) decisions mined from code comments and commit messages, the pieces that touch the most important topics first;
//   (3) one page per functionality, most important first, and the settings page (when the map named settings files) in the same pool;
//   (4) the system page, written from the pages' leads; this is the moment the project is ready;
//   (5) history: the same pass over conversations and memory notes, within what is left of the build's bounds.
// In a first build no system page exists while pages are written. A plain async job on the main thread; it imports nothing from
// Electron. Everything stored stays stored when the build stops. Page text is never logged.

/** The preconditions, in the order a user would fix them; the run started, or the result that ends it. */
function start(
  deps: NotesBuildDeps,
  wholePreparation: boolean,
): { run: BuildRun; bc: BuildContext & { dispose(): void } } | BuildResult {
  const run = new BuildRun(deps, { wholePreparation, pageConcurrency: clampConcurrency(deps.pageConcurrency) });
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

/**
 * The rewrite of one page of the built notes: the preconditions, one row, the writer under the retry rules, and what it wrote marked
 * written. The page that is stored stays when the writer stores none. Not a whole preparation: it neither reads nor adds to the stored spend.
 */
async function rewriteOne(
  deps: NotesBuildDeps,
  page: {
    id: string;
    precondition: (run: BuildRun) => boolean;
    write: (bc: BuildContext) => Promise<'written' | 'failed' | StopReason>;
    written: string;
    notWritten: string;
  },
): Promise<BuildResult> {
  const s = start(deps, false);
  if (!('run' in s)) return s;
  const { run, bc } = s;
  try {
    if (!page.precondition(run)) return run.result('nothing-to-do');
    run.enter('pages', 1);
    const r = await retryTemporary(bc, () => page.write(bc));
    if (r === 'written') {
      run.markWritten(page.id);
      clearStaleReasons(run.store, page.id);
      run.rows.count('pages', 1);
      run.progress();
      return run.result('finished', page.written);
    }
    if (r === 'failed') return run.result('finished', page.notWritten);
    return run.ended(r);
  } finally {
    await run.finish();
  }
}

// The two rewrites below are not reached from a window. They let a script write one page of the built notes again and
// check it, without paying for a whole build; they share rewriteOne with the build, so they cannot drift from it.

/** Writes one functionality page of the built notes again, with its usual trace and write runs, and no other page, map or decision. */
export function rebuildPage(deps: NotesBuildDeps, topicId: string): Promise<BuildResult> {
  return rewriteOne(deps, {
    id: topicId,
    precondition: (run) => run.store.topics.all().some((t) => t.id === topicId && t.kind === 'functionality'),
    write: (bc) => writeTopicPage(bc, topicId),
    written: PAGE_REWRITTEN,
    notWritten: PAGE_NOT_REWRITTEN,
  });
}

/** Writes the settings page of notes that already have their map again, and nothing else; the system page keeps the earlier settings lead until it is next written. */
export function rebuildSettingsPage(deps: NotesBuildDeps): Promise<BuildResult> {
  return rewriteOne(deps, {
    id: 'settings',
    precondition: (run) => live(run.store).length > 0,
    write: writeSettingsPage,
    written: SETTINGS_REWRITTEN,
    notWritten: SETTINGS_NOT_WRITTEN,
  });
}

export async function buildNotes(deps: NotesBuildDeps): Promise<BuildResult> {
  const s = start(deps, true);
  if (!('run' in s)) return s;
  const { run, bc } = s;
  try {
    // (1) The map: the planner runs on a first build, and on later ones only for important files that appeared since.
    const planned = await runMapStage(run, buildMapDigest(run.store));
    // (2) Decisions: the mining pass reads code comments and commit messages, the pieces that touch the most important topics first; its
    // spend counts toward the build's. It runs whether or not the map stage ended with a map. Conversations and memory notes come after ready.
    const decisions = await readHistory(run, 'decisions', FIRST_PASS_KINDS);
    if (decisions && decisions.steps > 0) run.reading.decisions = decisions;
    // A stop that came up during the map or the history reading (consent, provider, key, meeting, cancel) is the answer, even
    // when it made the planner fail: a build that was stopped did not fail.
    const stopped = bc.checkStop();
    if (stopped) return run.ended(stopped);
    if (run.reading.refused) {
      bc.errorCategory = run.reading.refused;
      return run.ended('error');
    }
    if (planned !== 'failed' && planned !== 'stored') return run.ended(planned);
    // Only a first map can fail (an update never does): with no valid functionality handed in there is nothing to write.
    if (planned === 'failed') return run.result('error', MAP_FAILED);
    const plan = planPages(run);
    if (!plan) return run.result('nothing-to-do');
    // (3) The functionality pages and the settings page, side by side.
    // On the account the plan's room is asked once: pages that do not fit are left as they are for Continue preparing, in queue order.
    let queue = plan.queue;
    const room = (await deps.pageRoom?.()) ?? null;
    if (room) {
      const fit = fitQueue(run.tree, queue, room);
      queue = fit.kept;
      run.pagesCut = fit.cut.filter((j) => j.topic !== null).length;
      const keptStale = fit.kept.filter((j) => j.topic?.status === 'stale').length;
      if (run.refresh) run.refresh = keptStale > 0 ? { ...run.refresh, total: keptStale } : null;
    }
    if (queue.length > 0) {
      run.enter('pages', queue.length);
      const t0 = Date.now();
      const pool = await writePages(run, queue);
      run.pagesWallMs = Date.now() - t0;
      if (pool.fatal !== undefined) throw pool.fatal;
      if (pool.stop) return run.ended(pool.stop);
    }
    // (4) The system page; then the project is ready.
    const systemStop = await runSystemStage(run);
    if (systemStop) return run.ended(systemStop);
    run.reachReady();
    // A stop that came up since the last stage (a meeting, a key or provider change, consent withdrawn) is the answer, not a finished build.
    const beforeHistory = bc.checkStop();
    if (beforeHistory) return run.ended(beforeHistory);
    // (5) History: conversations and memory notes, after the project is ready. No page is rewritten because of what it adds. A provider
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
    if (run.reading.busy)
      return run.result(
        'history-busy',
        run.pagesCut > 0 ? `${HISTORY_BUSY} ${planPagesMessage(run.pagesCut)}` : undefined,
      );
    if (run.pagesCut > 0) return run.result('plan-pages', planPagesMessage(run.pagesCut));
    if (bc.stages.length === 0 && run.reading.decisions === null && run.reading.history === null)
      return run.result('nothing-to-do');
    const pages = run.counts();
    const pagesThisBuild = run.written.filter((id) => id !== 'system' && id !== 'settings').length;
    return run.result(
      'finished',
      finishedMessage({
        pagesThisBuild,
        pages,
        failed: run.failed.size,
        systemFailed: run.systemFailed,
        settingsFailed: run.settingsFailed,
      }),
    );
  } finally {
    await run.finish();
  }
}
