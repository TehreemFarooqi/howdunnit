// Who is making section vectors for which index file, in this process. It has no imports so that `projects.ts` (which
// deletes an index) and `semantic.ts` (which makes the vectors, and imports `projects.ts`) can both use it without a cycle.
// Only index paths are kept here; nothing heard, typed or written.

const holders = new Map<string, number>();
const warming = new Set<string>();
const stops = new Set<string>();
const idleUntil = new Map<string, number>();

/** Remembers that this index is to be left alone until the given time (milliseconds). */
export function markIdle(indexPath: string, until: number): void {
  idleUntil.set(indexPath, until);
}

/** Forgets the idle mark of this index. */
export function clearIdle(indexPath: string): void {
  idleUntil.delete(indexPath);
}

/** The time before which this index is to be left alone, or 0 when it has no mark. */
export function idleUntilFor(indexPath: string): number {
  return idleUntil.get(indexPath) ?? 0;
}

/**
 * Marks an index file as being synced; the returned function ends the mark (once). The build uses this for its own syncs.
 * Taking a hold clears the idle mark, so a mark set before the build wrote its pages does not outlive it.
 */
export function holdIndex(indexPath: string): () => void {
  idleUntil.delete(indexPath);
  holders.set(indexPath, (holders.get(indexPath) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const n = (holders.get(indexPath) ?? 1) - 1;
    if (n <= 0) holders.delete(indexPath);
    else holders.set(indexPath, n);
  };
}

/** True while any sync holds this index file. */
export function isHeld(indexPath: string): boolean {
  return holders.has(indexPath);
}

/** Starts a background (warm) sync of this index: holds it, and gives the sync its stop test. `end` ends the hold and forgets any stop request. */
export function beginWarm(indexPath: string): { shouldStop(): boolean; end(): void } {
  const release = holdIndex(indexPath);
  warming.add(indexPath);
  return {
    shouldStop: () => stops.has(indexPath),
    end: () => {
      warming.delete(indexPath);
      stops.delete(indexPath);
      release();
    },
  };
}

/** Asks the background sync of this index file to stop at its next batch. Does nothing when none is running, and a later sync is not affected. */
export function stopSemanticSync(indexPath: string): void {
  if (warming.has(indexPath)) stops.add(indexPath);
}

/** For tests. */
export function resetSyncRegistryForTests(): void {
  holders.clear();
  warming.clear();
  stops.clear();
  idleUntil.clear();
}
