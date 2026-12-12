import type { CoverageSummary, SyncProgress } from '../../shared/types';
import { coverageSummary } from './index/coverage';
import type { GitRunner } from './index/git';
import { errorCode } from './model/errors';
import { syncProject } from './sync-project';

export interface IndexJobInput {
  projectDir: string;
  dbPath: string;
  claudeDir?: string;
  /** Cursor user folder. Tests and the end-to-end build set it; the app leaves it unset. */
  cursorDir?: string;
  /** How git is run; the real git when absent. Set by in-process callers only: a worker's data cannot carry a function. */
  git?: GitRunner;
}

export type IndexJobMessage =
  | { type: 'progress'; progress: SyncProgress }
  | { type: 'done'; summary: CoverageSummary }
  | { type: 'error'; message: string };

const THROTTLE_MS = 100;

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
    const code = errorCode(err);
    post({ type: 'error', message: `Indexing failed${code === undefined ? '' : ` (${code})`}` });
  }
}
