import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { BAR_CARD_GAP, measureStep, menuMinHeight } from '../bar-view';
import { reportHeight } from '../controller';

/** The height main allows the window: 70% of the work area, which is what the screen reports as available. */
export function windowCap(): number {
  return Math.floor(0.7 * (window.screen?.availHeight ?? 0));
}

/**
 * Tells main how tall the page's content is, whenever it changes, and measures the part above the card so the card can be
 * limited to what main will give it. The same height is not sent twice in a row. Nothing is sent while the tile is drawn or while main has
 * not yet confirmed the window is the bar's size again (`paused`), and not from a window still tile-wide; coming back, the effect starts
 * again with nothing sent, so the bar's height is asked for afresh, even when it equals the one sent before the collapse.
 */
export function useContentHeight(
  root: React.RefObject<HTMLElement | null>,
  top: React.RefObject<HTMLElement | null>,
  paused: boolean,
): number {
  const [aboveCard, setAboveCard] = useState(0);
  // Set while rendering, so a resize observer that fires after the DOM changed but before the effect below is cleaned up already sees the new value.
  const pausedNow = useRef(paused);
  pausedNow.current = paused;
  useEffect(() => {
    if (paused) return;
    const rootEl = root.current;
    const topEl = top.current;
    if (!rootEl || typeof ResizeObserver === 'undefined') return;
    let last: number | null = null;
    const measure = (): void => {
      // Not while paused (the tile is drawn), and not from a window still tile-wide: the next observer step, at the bar's width, sends it.
      const step = measureStep(
        { paused: pausedNow.current, width: window.innerWidth, measured: rootEl.getBoundingClientRect().height },
        last,
      );
      last = step.last;
      if (step.send !== null) reportHeight(step.send);
      // A detached element read while the tile is drawn is zero: do not write it.
      if (topEl && !pausedNow.current) setAboveCard(Math.ceil(topEl.getBoundingClientRect().height));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(rootEl);
    if (topEl) observer.observe(topEl);
    measure();
    return () => observer.disconnect();
  }, [root, top, paused]);
  return aboveCard;
}

/**
 * While the menu is open it lies over the card, so the window must be tall enough for the whole panel: the root gets a minimum
 * height (the content-height observer then reports it). Closed, the minimum is removed and the window shrinks back. The content's
 * own height is summed from its parts, so the minimum itself never feeds back into the decision.
 */
export function useMenuRoom(
  root: React.RefObject<HTMLElement | null>,
  top: React.RefObject<HTMLElement | null>,
  open: boolean,
): void {
  useEffect(() => {
    const rootEl = root.current;
    const topEl = top.current;
    if (!rootEl || !topEl || !open || typeof ResizeObserver === 'undefined') return;
    const panel = rootEl.querySelector<HTMLElement>('.bar-menu');
    if (!panel) return;
    const apply = (): void => {
      const parts = Array.from(rootEl.children) as HTMLElement[];
      const above = topEl.offsetHeight;
      const content =
        parts.reduce((sum, el) => sum + el.offsetHeight, 0) + BAR_CARD_GAP * Math.max(0, parts.length - 1);
      const min = menuMinHeight({ above, gap: BAR_CARD_GAP, panel: panel.offsetHeight, content });
      rootEl.style.minHeight = min === null ? '' : `${min}px`;
    };
    const observer = new ResizeObserver(apply);
    observer.observe(panel);
    observer.observe(topEl);
    apply();
    return () => {
      observer.disconnect();
      rootEl.style.minHeight = '';
    };
  }, [root, top, open]);
}
