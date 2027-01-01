import type { Store } from '../../brain/index/store';
import type { NotesStatus } from '../../../shared/types';
import type { BuildResult } from './build/types';

/** The index `meta` key that holds the record of the last finished build. */
export const BUILD_RUN_KEY = 'build-run';

/**
 * What a finished build leaves in the project's index so later estimates can come from real builds: when it ended, how long until the project
 * was ready and in all, the estimated cost (null when the provider is unpriced), and the size it was on. Numbers only: no transcript, no
 * project text, no path.
 */
export interface BuildRecord {
  endedAt: number;
  msUntilReady: number;
  msTotal: number;
  estimatedUsd: number | null;
  pages: number;
  codeFiles: number | null;
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The number of code files the last read of the folder found, or null when the index has no stored coverage. */
function codeFilesOf(store: Store): number | null {
  try {
    const v = JSON.parse(store.meta.get('coverage') ?? 'null') as { repo?: { files?: unknown } } | null;
    return num(v?.repo?.files) ? v.repo.files : null;
  } catch {
    return null;
  }
}

/** Save the figures of a build that finished. Replaces the record of an earlier build. */
export function recordBuild(
  store: Store,
  result: Pick<BuildResult, 'msUntilReady' | 'msTotal' | 'spentUsd' | 'pages'>,
  opts: { priced: boolean; now: number },
): void {
  const record: BuildRecord = {
    endedAt: opts.now,
    msUntilReady: result.msUntilReady,
    msTotal: result.msTotal,
    estimatedUsd: opts.priced ? result.spentUsd : null,
    pages: result.pages.written,
    codeFiles: codeFilesOf(store),
  };
  store.meta.set(BUILD_RUN_KEY, JSON.stringify(record));
}

/** The stored record of the last finished build, or null when there is none or it is damaged. */
export function readBuildRecord(store: Store): BuildRecord | null {
  try {
    const v = JSON.parse(store.meta.get(BUILD_RUN_KEY) ?? 'null') as Partial<BuildRecord> | null;
    if (!v || !num(v.endedAt) || !num(v.msUntilReady) || !num(v.msTotal) || !num(v.pages)) return null;
    return {
      endedAt: v.endedAt,
      msUntilReady: v.msUntilReady,
      msTotal: v.msTotal,
      estimatedUsd: num(v.estimatedUsd) ? v.estimatedUsd : null,
      pages: v.pages,
      codeFiles: num(v.codeFiles) ? v.codeFiles : null,
    };
  } catch {
    return null;
  }
}

/** The index `meta` key that holds why the last build stopped, so a restart still shows it. Cleared by a finished build, a new agreement and deleting the notes. */
export const BUILD_LAST_KEY = 'build-last';
/** The index `meta` key that holds what unfinished runs of this preparation have spent, so a run that continues counts the whole. Cleared with the stop record. */
export const BUILD_SPENT_KEY = 'build-spent';

type LastRecord = NonNullable<NotesStatus['last']>;

/** Keep why a build ended without finishing: its reason code, its fixed sentence, the page counts and the history left. Numbers and fixed words only. */
export function writeStopRecord(store: Store, last: LastRecord): void {
  const record = {
    reason: last.reason,
    message: last.message,
    spentUsd: num(last.spentUsd) ? last.spentUsd : 0,
    written: last.written,
    ...(last.pages ? { pages: last.pages } : {}),
    ...(num(last.historyRemaining) ? { historyRemaining: last.historyRemaining } : {}),
    ...(last.historyStop ? { historyStop: last.historyStop } : {}),
    ...(last.incomplete ? { incomplete: true } : {}),
  };
  store.meta.set(BUILD_LAST_KEY, JSON.stringify(record));
}

/** The stored end of the last unfinished build, or null when there is none or it is damaged. */
export function readStopRecord(store: Store): LastRecord | null {
  try {
    const v = JSON.parse(store.meta.get(BUILD_LAST_KEY) ?? 'null') as Partial<LastRecord> | null;
    if (!v || typeof v.reason !== 'string' || typeof v.message !== 'string' || !num(v.written)) return null;
    const pages =
      v.pages && num(v.pages.written) && num(v.pages.planned)
        ? { written: v.pages.written, planned: v.pages.planned }
        : undefined;
    return {
      reason: v.reason,
      message: v.message,
      spentUsd: num(v.spentUsd) ? v.spentUsd : 0,
      written: v.written,
      ...(pages ? { pages } : {}),
      ...(num(v.historyRemaining) ? { historyRemaining: v.historyRemaining } : {}),
      ...(typeof v.historyStop?.code === 'string' && typeof v.historyStop.message === 'string'
        ? { historyStop: { code: v.historyStop.code, message: v.historyStop.message } }
        : {}),
      ...(v.incomplete === true ? { incomplete: true } : {}),
    };
  } catch {
    return null;
  }
}

/** What earlier unfinished runs of this preparation spent; 0 when none is stored. */
export function readSpent(store: Store): number {
  const v = Number(store.meta.get(BUILD_SPENT_KEY));
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** Store the spend of the preparation so far. A figure that is not a finite number (an unpriced provider) is not stored. */
export function saveSpent(store: Store, usd: number): void {
  if (Number.isFinite(usd) && usd >= 0) store.meta.set(BUILD_SPENT_KEY, String(usd));
}

/** Forget the stop record of the last unfinished build, and keep the stored spend. */
export function clearStopRecord(store: Store): void {
  store.meta.delete(BUILD_LAST_KEY);
}

/** Forget the stop record and the stored spend. */
export function clearBuildState(store: Store): void {
  store.meta.delete(BUILD_LAST_KEY);
  store.meta.delete(BUILD_SPENT_KEY);
}
