import { useCallback, useEffect, useRef, useState } from 'react';

/** How long the copy button shows a tick after the answer is copied. */
export const COPY_TICK_MS = 1200;

/** `count` says which showing it is: each copy is a new one, so a screen reader announces a repeat, and a late timer never ends a newer showing. */
export interface CopyTickState {
  ticking: boolean;
  count: number;
}

export type CopyTickAction = { type: 'copied' } | { type: 'expire'; count: number } | { type: 'reset' };

export const NO_TICK: CopyTickState = { ticking: false, count: 0 };

export function copyTickReducer(state: CopyTickState, action: CopyTickAction): CopyTickState {
  if (action.type === 'copied') return { ticking: true, count: state.count + 1 };
  // A timer ends only the showing it was started for.
  if (action.type === 'expire' && action.count !== state.count) return state;
  return state.ticking ? { ticking: false, count: state.count } : state;
}

export interface CopyTick {
  /** The answer was copied: show the tick, and start the 1,200 ms again. */
  copied: () => void;
  /** End the tick at once (a failed copy). */
  reset: () => void;
  /** Stop the timer for good: after this, nothing changes state. */
  dispose: () => void;
}

/** The timing, away from React so it can be tested with fake timers. */
export function createCopyTick(onChange: (state: CopyTickState) => void, ms: number = COPY_TICK_MS): CopyTick {
  let state = NO_TICK;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const stop = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const apply = (action: CopyTickAction): void => {
    const next = copyTickReducer(state, action);
    if (next === state) return;
    state = next;
    onChange(state);
  };
  return {
    copied: () => {
      if (disposed) return;
      stop();
      apply({ type: 'copied' });
      const count = state.count;
      timer = setTimeout(() => apply({ type: 'expire', count }), ms);
    },
    reset: () => {
      if (disposed) return;
      stop();
      apply({ type: 'reset' });
    },
    dispose: () => {
      disposed = true;
      stop();
    },
  };
}

/** The tick for one copy button. The timer goes with the component. */
export function useCopyTick(ms: number = COPY_TICK_MS): {
  state: CopyTickState;
  copied: () => void;
  reset: () => void;
} {
  const [state, setState] = useState<CopyTickState>(NO_TICK);
  const tick = useRef<CopyTick | null>(null);
  useEffect(() => {
    const t = createCopyTick(setState, ms);
    tick.current = t;
    return () => {
      t.dispose();
      tick.current = null;
    };
  }, [ms]);
  const copied = useCallback(() => tick.current?.copied(), []);
  const reset = useCallback(() => tick.current?.reset(), []);
  return { state, copied, reset };
}
