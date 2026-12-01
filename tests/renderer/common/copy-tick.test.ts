import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CopyActionsView } from '../../../src/renderer/common/AnswerView';
import {
  COPY_TICK_MS,
  NO_TICK,
  copyTickReducer,
  createCopyTick,
  type CopyTickState,
} from '../../../src/renderer/common/copy-tick';

describe('copyTickReducer', () => {
  it('a copy shows the tick and counts the showing; a second copy is a new showing', () => {
    const one = copyTickReducer(NO_TICK, { type: 'copied' });
    expect(one).toEqual({ ticking: true, count: 1 });
    expect(copyTickReducer(one, { type: 'copied' })).toEqual({ ticking: true, count: 2 });
  });
  it('a timer ends only the showing it was started for', () => {
    const first = copyTickReducer(NO_TICK, { type: 'copied' });
    const second = copyTickReducer(first, { type: 'copied' });
    expect(copyTickReducer(second, { type: 'expire', count: first.count })).toBe(second);
    expect(copyTickReducer(second, { type: 'expire', count: second.count }).ticking).toBe(false);
  });
  it('reset ends the tick at once', () => {
    const shown = copyTickReducer(NO_TICK, { type: 'copied' });
    expect(copyTickReducer(shown, { type: 'reset' }).ticking).toBe(false);
    expect(copyTickReducer(NO_TICK, { type: 'reset' })).toBe(NO_TICK);
  });
});

describe('createCopyTick (the timing, with fake timers)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const make = (): { states: CopyTickState[]; tick: ReturnType<typeof createCopyTick> } => {
    const states: CopyTickState[] = [];
    return { states, tick: createCopyTick((s) => states.push(s)) };
  };
  it('the tick lasts COPY_TICK_MS and then the copy icon is back', () => {
    const { states, tick } = make();
    tick.copied();
    expect(states.at(-1)?.ticking).toBe(true);
    vi.advanceTimersByTime(COPY_TICK_MS - 1);
    expect(states.at(-1)?.ticking).toBe(true);
    vi.advanceTimersByTime(1);
    expect(states.at(-1)?.ticking).toBe(false);
  });
  it('pressing again while the tick shows copies again and restarts the time', () => {
    const { states, tick } = make();
    const early = COPY_TICK_MS - 200;
    tick.copied();
    vi.advanceTimersByTime(early);
    tick.copied();
    expect(states.at(-1)).toEqual({ ticking: true, count: 2 });
    vi.advanceTimersByTime(early);
    expect(states.at(-1)?.ticking).toBe(true);
    vi.advanceTimersByTime(COPY_TICK_MS - early);
    expect(states.at(-1)?.ticking).toBe(false);
  });
  it('reset (a failed copy) ends the tick and leaves no timer running', () => {
    const { states, tick } = make();
    tick.copied();
    tick.reset();
    expect(states.at(-1)?.ticking).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('after dispose (unmount, or a new answer) the timer is gone and a late copy changes nothing', () => {
    const { states, tick } = make();
    tick.copied();
    const seen = states.length;
    tick.dispose();
    expect(vi.getTimerCount()).toBe(0);
    tick.copied();
    vi.advanceTimersByTime(5000);
    expect(states.length).toBe(seen);
  });
});

describe('CopyActionsView', () => {
  const view = (over: Partial<React.ComponentProps<typeof CopyActionsView>> = {}): string =>
    renderToStaticMarkup(
      React.createElement(CopyActionsView, {
        ticking: false,
        count: 0,
        failure: null,
        onCopy: () => undefined,
        ...over,
      }),
    );
  const button = (html: string): string => /<button[^>]*data-testid="copy-answer"[^>]*>/.exec(html)?.[0] ?? '';
  const liveRegion = (html: string): string =>
    /<span class="hd-visually-hidden" role="status" aria-live="polite">(.*?)<\/span>(?:<\/span>)?/.exec(html)?.[0] ??
    '';

  it('is a button named Copy answer, with the same name as its tooltip, by default', () => {
    const b = button(view());
    expect(b).toContain('aria-label="Copy answer"');
    expect(b).toContain('title="Copy answer"');
  });
  it('is named Copied while the tick shows, so the name changes with the state', () => {
    const b = button(view({ ticking: true, count: 1 }));
    expect(b).toContain('aria-label="Copied"');
    expect(b).toContain('title="Copied"');
  });
  it('has a polite live region that is empty by default and says Copied while the tick shows', () => {
    expect(liveRegion(view())).toContain('role="status"');
    expect(liveRegion(view())).not.toContain('Copied');
    expect(liveRegion(view({ ticking: true, count: 1 }))).toContain('Copied');
  });
  it('a failed copy shows its sentence as an alert, and no alert otherwise', () => {
    const html = view({ failure: { text: 'Copy failed: no clipboard', count: 1 } });
    expect(html).toMatch(/role="alert"[^>]*data-testid="copy-error"|data-testid="copy-error"[^>]*role="alert"/);
    expect(html).toContain('Copy failed: no clipboard');
    expect(view()).not.toContain('copy-error');
  });
});
