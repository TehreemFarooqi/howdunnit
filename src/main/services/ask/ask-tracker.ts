export interface AskTarget {
  isDestroyed(): boolean;
  send(channel: string, payload?: unknown): void;
  /** Present on a real WebContents: lets a request notice that its window went away. */
  once?(event: 'destroyed', listener: () => void): unknown;
  removeListener?(event: 'destroyed', listener: () => void): unknown;
}

/** Proof that a request is the one in flight; `end` and `isCurrent` compare against it. */
export type AskToken = object;

interface Entry {
  token: AskToken;
  target: AskTarget;
  replacedChannel: string;
  tag: (message: string) => unknown;
  requestId: number | null;
}

/** Remembers which window has an answer in flight, so a window whose answer is replaced is told. */
export class AskTracker {
  private inFlight: Entry | null = null;

  /**
   * `tag` shapes the notice the way this request shapes its own events (for example with its request id).
   * Request ids come from the window, so they are only meaningful together with that window.
   */
  begin(
    target: AskTarget,
    replacedChannel: string,
    tag: (message: string) => unknown = (m) => m,
    requestId: number | null = null,
  ): AskToken {
    const old = this.inFlight;
    if (old && old.target !== target && !old.target.isDestroyed()) {
      old.target.send(old.replacedChannel, old.tag('Replaced by a question from another window.'));
    }
    const token: AskToken = {};
    this.inFlight = { token, target, replacedChannel, tag, requestId };
    return token;
  }

  /** Clears the slot only if this request still holds it; a request that was replaced cannot clear its replacement. */
  end(token: AskToken): void {
    if (this.inFlight?.token === token) this.inFlight = null;
  }

  /** True when the request in flight is this window's request with this id. */
  isCurrentRequest(target: AskTarget, requestId: number): boolean {
    return this.inFlight !== null && this.inFlight.target === target && this.inFlight.requestId === requestId;
  }

  /** True when any answer is in flight, for any window. */
  isBusy(): boolean {
    return this.inFlight !== null;
  }

  /** True when this window has an answer in flight. */
  hasRequestFrom(target: AskTarget): boolean {
    return this.inFlight !== null && this.inFlight.target === target;
  }

  isCurrent(token: AskToken): boolean {
    return this.inFlight?.token === token;
  }
}

/**
 * The one tracker of the main process: a typed ask and a meeting ask replace each other through it. It is made here, in a module that
 * imports nothing, so the ask pipelines can default to it without importing services/registry.ts, which imports them.
 */
export const askTracker = new AskTracker();
