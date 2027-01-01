// What the report of a preparation's account run says (account/run-log.ts): its outcome, and sizes from what the build and
// the read of the project already counted. Numbers only.

import type { CoverageSummary } from '../../../shared/types';
import { coverageSummary } from '../../brain/index/coverage';
import type { Store } from '../../brain/index/store';
import type { RunOutcome } from '../account/run-log';
import type { BuildProgress, BuildResult } from './build/types';

export function outcomeOf(result: BuildResult): RunOutcome {
  // `pieces` leaves a few pieces of history unread in a project that is ready: the run did what it set out to do.
  if (result.historyStop && result.historyStop.code !== 'pieces')
    return result.historyStop.code === 'meeting' || result.historyStop.code === 'cancelled' ? 'stopped' : 'failed';
  if (result.reason === 'finished' || result.reason === 'nothing-to-do') return 'done';
  return result.reason === 'error' ? 'failed' : 'stopped';
}

// In a project's index: the commits there, with the time of the oldest, and the pieces of history unread when a run last
// reported, and the files found changed since.
const COMMITS_REPORTED_KEY = 'commits-reported';
const PIECES_REPORTED_KEY = 'pieces-reported';
const CHANGES_UNREPORTED_KEY = 'changes-unreported';

/** Adds what a read of the folder found changed to what no report has said yet. */
export function addFilesChanged(store: Store, n: number): void {
  store.meta.set(CHANGES_UNREPORTED_KEY, String((unreportedChanges(store) ?? 0) + n));
}

export function unreportedChanges(store: Store): number | undefined {
  const raw = store.meta.get(CHANGES_UNREPORTED_KEY);
  return raw ? Number(raw) : undefined;
}

/** What is kept under `key`; undefined when nothing was. */
function kept<T>(store: Store, key: string): T | undefined {
  const raw = store.meta.get(key);
  return raw ? (JSON.parse(raw) as T) : undefined;
}

/** How many of the pieces unread now were not there at the last report; undefined for the first report. */
export function newPieces(store: Store, unread: string[]): number | undefined {
  const last = kept<string[]>(store, PIECES_REPORTED_KEY);
  const before = last && new Set(last);
  return before && unread.filter((hash) => !before.has(hash)).length;
}

/**
 * Notes that a run reports: keeps the commits read and `unread`, the pieces as the run began, and starts the count of
 * changed files again. Returns the commits that were not there at the last report; undefined for the first one. One older
 * than every commit of that report is not new: it was only beyond what was read then.
 */
export function reportedNow(store: Store, unread: string[]): number | undefined {
  const last = kept<{ ids: string[]; oldest: number }>(store, COMMITS_REPORTED_KEY);
  const commits = store.history.commitsWithFiles();
  // With no commit there is no oldest: every later one is new.
  const oldest = commits.length > 0 ? commits.reduce((min, c) => Math.min(min, c.ts), Infinity) : 0;
  store.meta.set(COMMITS_REPORTED_KEY, JSON.stringify({ ids: commits.map((c) => c.sha), oldest }));
  store.meta.set(PIECES_REPORTED_KEY, JSON.stringify(unread));
  store.meta.delete(CHANGES_UNREPORTED_KEY);
  if (!last) return undefined;
  const before = new Set(last.ids);
  return commits.filter((c) => !before.has(c.sha) && c.ts >= last.oldest).length;
}

/** What was read of the project, as its index says it; nothing when it does not. */
function readOf(store: Store): Partial<CoverageSummary> {
  try {
    const raw = store.meta.get('coverage');
    return raw ? coverageSummary(JSON.parse(raw) as Parameters<typeof coverageSummary>[0]) : {};
  } catch {
    return {};
  }
}

export function preparationSizes(
  store: Store,
  result: BuildResult,
  progress: BuildProgress | null,
): Record<string, number | undefined> {
  const read = readOf(store);
  const done = (name: string): number | undefined => progress?.rows.find((r) => r.name === name)?.done;
  return {
    codeFiles: read.codeFiles,
    ...store.fileTable.readTotals(),
    commits: read.commits,
    conversations: read.sessions,
    filesRead: done('files'),
    historyRead: done('history') ?? done('decisions'),
    historyLeft: result.historyRemaining,
    parts: result.pages.written,
  };
}
