import React, { useCallback, useEffect, useReducer, useRef } from 'react';
import { Mark } from './design/Icon';

/**
 * Success, shown one way everywhere: a green tick and a sentence in the normal ink colour, the counterpart of the red
 * cross and sentence of an error. Green is a fill here, never a text colour.
 */
export function Success({ text, testId }: { text: string; testId?: string }): React.JSX.Element {
  return (
    <span className="hd-success body-s" data-testid={testId}>
      <Mark kind="tick" size={14} />
      <span>{text}</span>
    </span>
  );
}

/** A live region that is always mounted, so each success sentence that appears in it is announced. Empty when there is no sentence. */
export function SuccessNote({ text, testId }: { text: string | null; testId?: string }): React.JSX.Element {
  return <span role="status">{text ? <Success text={text} testId={testId} /> : null}</span>;
}

/** A sentence shown for a while. `id` says which showing it is, so a late timer never removes a newer sentence. */
export interface FlashState {
  text: string | null;
  id: number;
}

export type FlashAction = { type: 'show'; text: string } | { type: 'clear'; id?: number };

export const NO_FLASH: FlashState = { text: null, id: 0 };

export function flashReducer(state: FlashState, action: FlashAction): FlashState {
  if (action.type === 'show') return { text: action.text, id: state.id + 1 };
  // A timer clears only the showing it was started for; clearing without an id (the person typed again) always clears.
  if (action.id !== undefined && action.id !== state.id) return state;
  return state.text === null ? state : { text: null, id: state.id };
}

/** A sentence that goes by itself after `ms`, or at once with `clear()`. */
export function useFlash(ms: number): { text: string | null; show: (text: string) => void; clear: () => void } {
  const [state, dispatch] = useReducer(flashReducer, NO_FLASH);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = useCallback((): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const show = useCallback(
    (text: string) => {
      stop();
      dispatch({ type: 'show', text });
    },
    [stop],
  );
  // Each new showing starts its own timer.
  useEffect(() => {
    if (state.text === null) return undefined;
    const id = state.id;
    timer.current = setTimeout(() => dispatch({ type: 'clear', id }), ms);
    return stop;
  }, [state.id, state.text, ms, stop]);
  const clear = useCallback(() => {
    stop();
    dispatch({ type: 'clear' });
  }, [stop]);
  return { text: state.text, show, clear };
}
