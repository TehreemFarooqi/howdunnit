import type { CoverageSummary, SyncProgress } from '../../shared/types';
import { coverageSummary, INDEX_DAMAGED, OTHER_VERSION } from './index/coverage';
import type { GitRunner } from './index/git';
import type { ParserThreads } from './index/sources/parse-ahead';
import { IndexSchemaError } from './index/store';
import { errorCode, isDamaged, isDiskFull } from './model/errors';
import { syncProject } from './sync-project';

export interface IndexJobInput {
  projectDir: string;
  dbPath: string;
  claudeDir?: string;
  /** Cursor user folder. Tests and the end-to-end build set it; the app leaves it unset. */
  cursorDir?: string;
  /** How git is run; the real git when absent. Set by in-process callers only: a worker's data cannot carry a function. */
  git?: GitRunner;
  /** The threads session files are parsed on. Set by the index worker, which knows where their entry is built. */
  parser?: ParserThreads;
}

export type IndexJobMessage =
  | { type: 'progress'; progress: SyncProgress }
  | { type: 'done'; summary: CoverageSummary }
  /** `actionable`: the message says what the person can do about it, and is shown to them. */
  | { type: 'error'; message: string; actionable?: true };

const THROTTLE_MS = 100;

const DISK_FULL = 'What was read could not be saved, because the disk is full. Free some space, then try again.';
/** The sentence for a failure the person can act on, or undefined. */
function actionOf(err: unknown): string | undefined {
  if (err instanceof IndexSchemaError) return OTHER_VERSION;
  if (isDamaged(err)) return INDEX_DAMAGED;
  return isDiskFull(err) ? DISK_FULL : undefined;
}

/**
 * Runs one sync and reports to `post`. Phase changes and the first and last file always get through; the
 * files in between at most every 100 ms. A failure becomes a short message: no path, no upstream text.
 */
export async function runIndexJob(
  input: IndexJobInput,
  post: (m: IndexJobMessage) => void,
  now: () => number = Date.now,
): Promise<void> {
  let last = Number.NEGATIVE_INFINITY;
  try {
    const coverage = await syncProject({
      ...input,
      progress: (progress) => {
        const t = now();
        const edge = progress.done === undefined || progress.done === 0 || progress.done === progress.total;
        if (!edge && t - last < THROTTLE_MS) return;
        last = t;
        post({ type: 'progress', progress });
      },
    });
    post({ type: 'done', summary: coverageSummary(coverage) });
  } catch (err) {
    const action = actionOf(err);
    if (action !== undefined) return post({ type: 'error', message: action, actionable: true });
    const code = errorCode(err);
    post({ type: 'error', message: `Indexing failed${code === undefined ? '' : ` (${code})`}` });
  }
}
