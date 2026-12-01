import { useEffect, useReducer, useRef, useState } from 'react';
import { collapseReducer, initialCollapse, shouldExpandBar, type CollapseState, type ExpandSignals } from '../bar-view';
import { onAnswerKey, onCollapseKey, reportCollapsed } from '../controller';

/**
 * The page decides whether it draws the tile or the bar (bar-view.ts holds the rules); main is told and sets the window's size. Everything
 * the user must read arrives through one of the signals; the tile shows none of it, so the bar comes back.
 */
export function useCollapse(signals: Omit<ExpandSignals, 'answerPressed'>): {
  shape: CollapseState;
  setCollapsed(collapsed: boolean): void;
} {
  const [shape, dispatchShape] = useReducer(collapseReducer, initialCollapse);
  const collapsed = shape.collapsed;
  const [answerPressed, setAnswerPressed] = useState(0);

  // Main is told which of the two the page draws, in the order the page changes its mind; the page does not wait for the reply to draw.
  const sentCollapsed = useRef(false);
  useEffect(() => {
    if (sentCollapsed.current === collapsed) return;
    const call = collapsed;
    sentCollapsed.current = call;
    reportCollapsed(call).then(
      () => dispatchShape({ type: 'replied', call, ok: true }),
      () => {
        // Refused: the page goes back to the shape the window still has, so what is drawn matches it. No retry, and the effect
        // above must not send the old shape again as if it were a new change.
        if (sentCollapsed.current !== call) return;
        sentCollapsed.current = !call;
        dispatchShape({ type: 'replied', call, ok: false });
      },
    );
  }, [collapsed]);
  // The collapse shortcut. Toggling from the latest state keeps quick presses in step.
  useEffect(() => onCollapseKey(() => dispatchShape({ type: 'toggle' })), []);
  // The Answer shortcut is also counted, so a collapsed bar comes back when it is pressed.
  useEffect(() => onAnswerKey(() => setAnswerPressed((n) => n + 1)), []);
  const all: ExpandSignals = { ...signals, answerPressed };
  const lastSignals = useRef(all);
  useEffect(() => {
    if (shouldExpandBar(lastSignals.current, all)) dispatchShape({ type: 'set', collapsed: false });
    lastSignals.current = all;
  }, [signals.answering, signals.answerFailed, signals.autoPaused, signals.notice, signals.noticeSeq, answerPressed]);

  return { shape, setCollapsed: (next) => dispatchShape({ type: 'set', collapsed: next }) };
}
