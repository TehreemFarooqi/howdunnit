import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { EMBED_MODEL_DIR, loadEmbedder, type Embedder } from '../../brain/embed/embedder';
import { Store } from '../../brain/index/store';
import { syncSectionVectors, type SyncResult } from '../../brain/understand/section-vectors';
import { notesInUse } from './notes-usable';
import { indexPathFor } from '../project/projects';
import { beginWarm, clearIdle, idleUntilFor, isHeld, markIdle, resetSyncRegistryForTests } from './semantic-sync';

export { stopSemanticSync } from './semantic-sync';

// The local embedding model, one per process, loaded when first wanted. Matching by meaning is an extra: any failure
// here leaves the app on keywords, silently. Nothing heard or typed passes through this file, and nothing is logged
// except one fixed line when the model cannot be loaded.

/** How long an index that had nothing to build is left alone by `warmSemantic`. */
export const IDLE_MS = 60_000;

export interface SemanticDeps {
  modelDir(): string;
  load(dir: string): Promise<Embedder>;
  indexPath(projectId: string): string;
  exists(path: string): boolean;
  open(path: string): Store;
  notesInUse(store: Store): boolean;
  /** `shouldStop` is true once a stop was requested for this index (`stopSemanticSync`). */
  sync(store: Store, embedder: Embedder, shouldStop: () => boolean): Promise<SyncResult>;
  /** The clock in milliseconds. */
  now(): number;
}

/** The model's folder: beside the app's resources when packaged, in the repository's `resources` folder otherwise. */
export function modelDir(): string {
  const base = app.isPackaged ? join(process.resourcesPath, 'models') : join(app.getAppPath(), 'resources', 'models');
  return join(base, EMBED_MODEL_DIR);
}

const defaults: SemanticDeps = {
  modelDir,
  load: loadEmbedder,
  indexPath: (id) => indexPathFor(id),
  exists: existsSync,
  open: (p) => new Store(p),
  notesInUse,
  sync: (store, embedder, shouldStop) => syncSectionVectors(store, embedder, { shouldStop }),
  now: () => Date.now(),
};

type State =
  | { kind: 'idle' }
  | { kind: 'loading'; promise: Promise<Embedder | null> }
  | { kind: 'ready'; embedder: Embedder }
  | { kind: 'failed' };
let state: State = { kind: 'idle' };
/** Index paths whose failed vector sync was already reported in this run. */
const reportedFailures = new Set<string>();

/** For tests: forget the loaded embedder, a remembered failure, running syncs and remembered idle indexes. */
export function resetSemanticForTests(): void {
  state = { kind: 'idle' };
  resetSyncRegistryForTests();
  reportedFailures.clear();
}

/** Starts the load if it has not started. A failed load is remembered for this run and reported once, without any project text. */
function ensure(deps: SemanticDeps): Promise<Embedder | null> {
  if (state.kind === 'ready') return Promise.resolve(state.embedder);
  if (state.kind === 'failed') return Promise.resolve(null);
  if (state.kind === 'loading') return state.promise;
  const promise = (async (): Promise<Embedder | null> => {
    try {
      const embedder = await deps.load(deps.modelDir());
      state = { kind: 'ready', embedder };
      return embedder;
    } catch {
      state = { kind: 'failed' };
      console.warn('[semantic] the local model could not be loaded; matching by meaning is off for this run');
      return null;
    }
  })();
  state = { kind: 'loading', promise };
  return promise;
}

/** The embedder if it is loaded now, else null; starts the load when it has not started. Never waits. */
export function loadedEmbedder(deps: SemanticDeps = defaults): Embedder | null {
  try {
    if (state.kind === 'ready') return state.embedder;
    void ensure(deps);
  } catch {
    // a failure to start the load leaves keywords
  }
  return null;
}

/** The embedder once it has loaded, or null when it cannot be. For the build, which may wait. Never rejects. */
export function embedderWhenLoaded(deps: SemanticDeps = defaults): Promise<Embedder | null> {
  return ensure(deps).catch(() => null);
}

/**
 * Fire and forget: loads the model, then makes sure the project notes have a vector for every section (when the notes are
 * in use). Never two syncs of one index file at once: it skips when the build, or an earlier warm, holds the index. An
 * index whose sync embedded nothing and left nothing, or whose notes are not in use, is not opened again for IDLE_MS.
 * `stopSemanticSync(path)` ends a running warm sync at its next batch. Never throws.
 */
export function warmSemantic(projectId: string | null, deps: SemanticDeps = defaults): void {
  void (async () => {
    try {
      const embedder = await ensure(deps);
      if (!embedder || projectId === null) return;
      const path = deps.indexPath(projectId);
      if (isHeld(path) || !deps.exists(path)) return;
      if (idleUntilFor(path) > deps.now()) return;
      const warm = beginWarm(path);
      try {
        const store = deps.open(path);
        try {
          let idle = true;
          if (deps.notesInUse(store)) {
            const r = await deps.sync(store, embedder, warm.shouldStop);
            if (r.failed === true && !reportedFailures.has(path)) {
              reportedFailures.add(path);
              console.warn(
                '[semantic] the section vectors could not be built; matching by meaning is off for this project for now',
              );
            }
            // A failed sync waits like an idle one, so it is not retried on every turn. A stopped one is not marked.
            idle = r.failed === true || (r.embedded === 0 && r.left === 0 && !r.stopped);
          }
          if (idle) markIdle(path, deps.now() + IDLE_MS);
          else clearIdle(path);
        } finally {
          store.close();
        }
      } finally {
        warm.end();
      }
    } catch {
      // matching by meaning stays off until the next try
    }
  })();
}
