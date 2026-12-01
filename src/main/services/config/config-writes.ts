// A settings or key write is done in steps (a changed address first deletes that endpoint's stored key; a key is encrypted, then
// written and renamed into place), so a write that began before the agreement to listen could finish after it. Every such write is
// counted here from its call until it settles, and the agreement is refused while one is in progress (threat model T26).

let inFlight = 0;

/** Counts the write as in progress until it settles; the caller gets the write's own result or failure. */
export function trackConfigWrite<T>(write: Promise<T>): Promise<T> {
  inFlight++;
  return write.finally(() => {
    inFlight--;
  });
}

/** True while any settings or key write is still in progress. */
export function configWriteInFlight(): boolean {
  return inFlight > 0;
}
