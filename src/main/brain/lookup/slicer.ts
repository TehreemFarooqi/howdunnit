// Loading runs in the app's main process, so it is done in turns of a few milliseconds with the event loop given back between.

const SLICE_MS = 7;

export class Slicer {
  private since = performance.now();
  constructor(private readonly signal?: AbortSignal) {}

  /** Called between two small pieces of work: gives the loop back when the turn is used up, and stops if it is asked to. */
  async pause(): Promise<void> {
    if (performance.now() - this.since < SLICE_MS) return;
    await new Promise<void>((done) => setImmediate(done));
    this.signal?.throwIfAborted();
    this.since = performance.now();
  }
}
