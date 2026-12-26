import type { AnswerErrorReason } from '../../../shared/types';
import type { Problem } from '../ask/answer-runner';
import type { AskPrepared, AskSink } from '../ask/ask';

// An answer that was started before its turn was known to be over. Everything it says is held in memory and shown to no window until
// the meeting service says the turn ended with the same words and the bar asks for it (`attach`); a cancel drops it. Nothing is stored
// or logged. The answer itself goes through the one answer path (`askQuestion`), so the runner's rules (one answer at a time, no
// retry, errors reduced to a category) are unchanged.

export interface EarlyAnswer {
  /**
   * Gives the held answer a sink: what it has said so far is replayed in order, then it goes on live. Resolves when the run has ended,
   * with true when it said something (a delta, a reference, an end or an error) and false when it said nothing, so the caller can
   * ask afresh instead. A run that had already ended without `done` or `error` was replaced half way: nothing of it is replayed.
   */
  attach(to: { onPrepared?: (p: AskPrepared) => void; sink: AskSink }): Promise<boolean>;
  /** The turn was not over, or something replaced it: stops the run if it is still going, and drops what it said. */
  cancel(): void;
}

type Event =
  | { type: 'prepared'; p: AskPrepared }
  | { type: 'delta'; text: string }
  | { type: 'reference'; ref: Parameters<AskSink['reference']>[0] }
  | { type: 'done'; done: Parameters<AskSink['done']>[0] }
  | { type: 'error'; message: string; reason?: AnswerErrorReason; problem?: Problem };

export function startEarlyAnswer(o: {
  /** Runs the answer. `signal` belongs to this answer alone: aborting it ends this run and no other. */
  run(args: { onPrepared: (p: AskPrepared) => void; sink: AskSink; signal: AbortSignal }): Promise<void>;
}): EarlyAnswer {
  const own = new AbortController();
  const held: Event[] = [];
  let target: { onPrepared?: (p: AskPrepared) => void; sink: AskSink } | null = null;
  let cancelled = false;
  let ended = false;
  const push = (e: Event): void => {
    if (cancelled) return;
    if (target) forward(target, e);
    else held.push(e);
  };
  const sink: AskSink = {
    delta: (text) => push({ type: 'delta', text }),
    reference: (ref) => push({ type: 'reference', ref }),
    done: (done) => push({ type: 'done', done }),
    error: (message, reason, problem) => push({ type: 'error', message, reason, problem }),
  };
  let said = false;
  const finished = (async () => {
    try {
      await o.run({ onPrepared: (p) => push({ type: 'prepared', p }), sink, signal: own.signal });
    } catch {
      // an answer that threw said nothing more
    } finally {
      ended = true;
    }
  })();
  return {
    attach: async (to) => {
      if (cancelled || (ended && !held.some((e) => e.type === 'done' || e.type === 'error'))) return false;
      target = to;
      for (const e of held.splice(0)) forward(to, e);
      await finished;
      return said;
    },
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      held.length = 0;
      target = null;
      if (!ended) own.abort();
    },
  };

  function forward(to: { onPrepared?: (p: AskPrepared) => void; sink: AskSink }, e: Event): void {
    if (e.type === 'prepared') to.onPrepared?.(e.p);
    else {
      said = true;
      if (e.type === 'delta') to.sink.delta(e.text);
      else if (e.type === 'reference') to.sink.reference(e.ref);
      else if (e.type === 'done') to.sink.done(e.done);
      else if (e.problem) to.sink.error(e.message, e.reason, e.problem);
      else to.sink.error(e.message, e.reason);
    }
  }
}
