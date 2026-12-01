import { describe, expect, it } from 'vitest';
import {
  AUTO_DEFER_MS,
  AutoDeferral,
  askReducer,
  autoAnswerAction,
  initialAsk,
  manualBlocked,
  type AskState,
} from '../../../src/renderer/common/ask-state';
import type { AnswerDone } from '../../../src/shared/types';

const done: AnswerDone = { usage: null, text: 'Final.', notFound: null, references: [], cutShort: false };
const run = (...a: Parameters<typeof askReducer>[1][]): AskState => a.reduce(askReducer, initialAsk);

const idle = initialAsk;
const pending = run({ type: 'start' }); // working, nothing streamed yet
const streaming = run({ type: 'start' }, { type: 'delta', text: 'The worker' });
const shown = run({ type: 'start' }, { type: 'delta', text: 'x' }, { type: 'done', done });
const failed = run({ type: 'start' }, { type: 'error', message: 'nope' });

describe('when a detected question may start an answer', () => {
  it('a pending automatic answer whose text may still be NOT_FOUND can be replaced; one with real text cannot', () => {
    expect(autoAnswerAction(run({ type: 'start', auto: true }, { type: 'delta', text: 'NOT_FO' }), 'auto')).toBe(
      'start',
    );
    expect(autoAnswerAction(run({ type: 'start', auto: true }, { type: 'delta', text: 'The worker' }), 'auto')).toBe(
      'ignore',
    );
  });

  it('starts when nothing is on screen', () => {
    expect(autoAnswerAction(idle, null)).toBe('start');
  });

  it('replaces a pending automatic answer that has not started streaming', () => {
    expect(autoAnswerAction(pending, 'auto')).toBe('start');
  });

  it('never replaces an answer that is streaming, whoever asked', () => {
    expect(autoAnswerAction(streaming, 'auto')).toBe('ignore');
    expect(autoAnswerAction(streaming, 'manual')).toBe('ignore');
  });

  it('never replaces a manual Ask, even before its first token', () => {
    expect(autoAnswerAction(pending, 'manual')).toBe('ignore');
  });

  it('a finished answer is final: a later question gets its own answer, the finished one is not re-answered', () => {
    expect(autoAnswerAction(shown, 'auto')).toBe('start');
    expect(autoAnswerAction(failed, 'auto')).toBe('start');
  });
});

describe('when a manual Ask is blocked', () => {
  it('is never blocked when idle, finished or failed', () => {
    expect(manualBlocked(idle, null)).toBe(false);
    expect(manualBlocked(shown, 'manual')).toBe(false);
    expect(manualBlocked(failed, 'auto')).toBe(false);
  });

  it('a pending automatic answer does not block it: the manual Ask cancels that one', () => {
    expect(manualBlocked(pending, 'auto')).toBe(false);
  });

  it('a manual answer in flight, or an automatic one already streaming, blocks the typed box as before', () => {
    expect(manualBlocked(pending, 'manual')).toBe(true);
    expect(manualBlocked(streaming, 'auto')).toBe(true);
  });
});

describe('the deferred automatic question', () => {
  it('is started once when the answer finishes, if it is under 30 s old', () => {
    const d = new AutoDeferral();
    d.hold(1000, 'abc123');
    expect(d.take(1000 + AUTO_DEFER_MS - 1)).toBe('abc123');
    expect(d.take(1000 + 5)).toBeNull(); // once only
  });

  it('is dropped when it is 30 s old or more', () => {
    const d = new AutoDeferral();
    d.hold(1000, 'abc123');
    expect(d.take(1000 + AUTO_DEFER_MS)).toBeNull();
  });

  it('holds only the latest: a newer one replaces it and restarts the clock', () => {
    const d = new AutoDeferral();
    d.hold(1000, 'abc123');
    d.hold(30_000, 'abc123');
    expect(d.take(50_000)).toBe('abc123');
  });

  it('a manual Ask or a stop clears it', () => {
    const d = new AutoDeferral();
    d.hold(1000, 'abc123');
    d.clear();
    expect(d.take(1001)).toBeNull();
  });
});
