import type { Embedder } from './embed/embedder';
import type { Store } from './index/store';
import { syncSectionVectors } from './understand/section-vectors';

/**
 * The `vectors` command: fills in the section vectors of the project notes. Prints what it did and returns the exit code: 1 when the sync
 * ended on an error (it never rejects, it reports `failed`), so a script does not mistake notes with sections left for finished ones.
 */
export async function runVectors(
  store: Store,
  embedder: Embedder,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  const started = performance.now();
  const r = await syncSectionVectors(store, embedder);
  out(`embedded ${r.embedded}, left ${r.left}`);
  out(`${((performance.now() - started) / 1000).toFixed(1)} s`);
  if (r.failed) {
    err(`vectors failed: ${r.left} sections left without a vector; run the command again to finish them`);
    return 1;
  }
  return 0;
}
