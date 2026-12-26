import type { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import type { CoverageSummary, IndexProgress, ProjectEntry } from '../../../shared/types';
import { errorTag } from '../../brain/model/errors';
import type { IndexJobInput, IndexJobMessage } from '../../brain/index-job';
import { IndexCancelledError, IndexProblemError, UserFacingError } from '../../ipc/user-facing-error';

// Hosts the index worker: one at a time per project, progress forwarded, every failure a short message.

export interface WorkerLike extends EventEmitter {
  terminate(): Promise<number>;
}
export type SpawnWorker = (file: string, input: IndexJobInput) => WorkerLike;

const defaultSpawn: SpawnWorker = (file, input) => new Worker(file, { workerData: input });
const running = new Map<string, WorkerLike>();
const cancelled = new Set<string>();

export const isIndexing = (id: string): boolean => running.has(id);

export function cancelIndex(id: string): boolean {
  const worker = running.get(id);
  if (!worker) return false;
  cancelled.add(id);
  void worker.terminate();
  return true;
}

/** App quit: stop every running worker so none outlives the app. */
export function terminateAllIndexing(): void {
  for (const worker of running.values()) void worker.terminate();
}

export function startIndex(o: {
  project: ProjectEntry;
  dbPath: string;
  workerFile: string;
  /** Cursor user folder for an end-to-end run. Unset in the packaged app. */
  cursorDir?: string;
  onProgress(p: IndexProgress): void;
  spawn?: SpawnWorker;
}): Promise<CoverageSummary> {
  const id = o.project.id;
  if (running.has(id)) return Promise.reject(new UserFacingError('Already indexing this project.'));
  if (running.size > 0)
    return Promise.reject(new UserFacingError('Another project is indexing. Try again when it finishes.'));
  const worker = (o.spawn ?? defaultSpawn)(o.workerFile, {
    projectDir: o.project.path,
    dbPath: o.dbPath,
    ...(o.cursorDir ? { cursorDir: o.cursorDir } : {}),
  });
  running.set(id, worker);
  return new Promise((resolve, reject) => {
    let settled = false;
    const end = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      running.delete(id);
      cancelled.delete(id);
      fn();
    };
    worker.on('message', (m: IndexJobMessage) => {
      if (m.type === 'progress') {
        const { phase, done, total } = m.progress;
        try {
          o.onProgress({ projectId: id, phase, done, total });
        } catch {
          // The window that wanted progress may be gone; the index job goes on.
        }
      } else if (m.type === 'done')
        end(() => {
          void worker.terminate();
          resolve(m.summary);
        });
      else
        end(() => {
          void worker.terminate();
          reject(m.actionable ? new IndexProblemError(m.message) : new UserFacingError(m.message));
        });
    });
    worker.on('error', (err: unknown) => {
      console.warn(`[index] the index worker failed: ${errorTag(err)}`);
      end(() => {
        void worker.terminate();
        reject(new UserFacingError('Indexing failed (worker error).'));
      });
    });
    worker.on('exit', () => {
      const stopped = cancelled.has(id);
      end(() =>
        reject(stopped ? new IndexCancelledError() : new UserFacingError('Indexing stopped before it finished.')),
      );
    });
  });
}
