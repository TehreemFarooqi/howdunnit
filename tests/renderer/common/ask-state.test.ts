import { describe, expect, it } from 'vitest';
import {
  AskTimer,
  askReducer,
  holdBack,
  initialAsk,
  endsQuietly,
  hiddenPending,
  visibleState,
  nextRequestId,
  routeAnswerEvent,
  settleStart,
  shownRequestId,
  liveStatus,
  STATUS_CUT_SHORT,
  type AskState,
} from '../../../src/renderer/common/ask-state';
import { cleanIpcError } from '../../../src/renderer/common/format';
import type { AnswerDone, Reference } from '../../../src/shared/types';
import { cardQuestion } from '../../../src/renderer/overlay/bar-view';

const code: Reference = {
  kind: 'code',
  blockId: 'S1',
  path: 'src/queue.ts',
  startLine: 1,
  endLine: 13,
  date: '2026-10-01',
};
const done = (over: Partial<AnswerDone> = {}): AnswerDone => ({
  usage: null,
  text: 'Final.',
  notFound: null,
  references: [code],
  cutShort: false,
  ...over,
});
const run = (...actions: Parameters<typeof askReducer>[1][]): AskState => actions.reduce(askReducer, initialAsk);

describe('askReducer', () => {
  it('starts working with nothing shown', () => {
    expect(run({ type: 'start' })).toEqual({ ...initialAsk, status: 'working' });
  });
  it('appends deltas and collects each reference once', () => {
    const s = run(
      { type: 'start' },
      { type: 'delta', text: 'Hel' },
      { type: 'delta', text: 'lo' },
      { type: 'reference', reference: code },
      { type: 'reference', reference: code },
    );
    expect(s.text).toBe('Hello');
    expect(s.references).toEqual([code]);
  });
  it('takes the final text and references from done, and the cost', () => {
    const s = run(
      { type: 'start' },
      { type: 'delta', text: 'raw [S77]' },
      { type: 'done', done: done({ usage: { inputTokens: 1, outputTokens: 1, estimatedCost: 0.01 } }) },
    );
    expect(s).toMatchObject({ status: 'done', text: 'Final.', references: [code], notFound: null, cost: 0.01 });
  });
  it('replaces streamed references with the authoritative ones from done', () => {
    const other: Reference = { ...code, blockId: 'S2', path: 'src/other.ts' };
    const s = run(
      { type: 'start' },
      { type: 'reference', reference: other },
      { type: 'done', done: done({ references: [code] }) },
    );
    expect(s.references).toEqual([code]);
  });
  it('shows NOT_FOUND as its own state, with no text and no references', () => {
    const s = run(
      { type: 'start' },
      { type: 'delta', text: 'NOT_FOUND: x' },
      { type: 'reference', reference: code },
      { type: 'done', done: done({ text: '', notFound: 'x', references: [] }) },
    );
    expect(s).toMatchObject({ status: 'done', text: '', notFound: 'x', references: [] });
  });
  it('shows an error and keeps what streamed', () => {
    const s = run(
      { type: 'start' },
      { type: 'delta', text: 'part' },
      { type: 'error', message: 'p: timeout (no data)' },
    );
    expect(s).toMatchObject({ status: 'error', text: 'part', error: 'p: timeout (no data)' });
  });
  it('dismiss clears an answer in any state (the close button of the bar card), and late events after it change nothing', () => {
    const finished = run({ type: 'start' }, { type: 'delta', text: 'a' }, { type: 'done', done: done() });
    expect(askReducer(finished, { type: 'dismiss' })).toEqual(initialAsk);
    const failed = run({ type: 'start' }, { type: 'error', message: 'x' });
    expect(askReducer(failed, { type: 'dismiss' })).toEqual(initialAsk);
    expect(askReducer(run({ type: 'start' }, { type: 'delta', text: 'a' }), { type: 'dismiss' })).toEqual(initialAsk);
    expect(askReducer(initialAsk, { type: 'delta', text: 'late' })).toBe(initialAsk);
  });

  it('ignores late events once the answer was cancelled or finished', () => {
    const cancelled = run({ type: 'start' }, { type: 'delta', text: 'a' }, { type: 'cancel' });
    expect(cancelled).toEqual(initialAsk);
    expect(askReducer(cancelled, { type: 'delta', text: 'late' })).toBe(cancelled);
    expect(askReducer(cancelled, { type: 'error', message: 'late' })).toBe(cancelled);
    const finished = run({ type: 'start' }, { type: 'done', done: done() });
    expect(askReducer(finished, { type: 'delta', text: 'late' })).toBe(finished);
    expect(askReducer(finished, { type: 'done', done: done({ text: 'again' }) })).toBe(finished);
  });
  it('a new question clears the previous answer', () => {
    const s = run({ type: 'start' }, { type: 'done', done: done() }, { type: 'start' });
    expect(s).toEqual({ ...initialAsk, status: 'working' });
  });
});

describe('the project an answer came from', () => {
  it('is recorded at start, kept through every later action, and replaced by the next question', () => {
    const started = run({ type: 'start', projectId: 'p1' });
    expect(started.projectId).toBe('p1');
    expect(
      run({ type: 'start', projectId: 'p1' }, { type: 'delta', text: 'x' }, { type: 'reference', reference: code })
        .projectId,
    ).toBe('p1');
    expect(run({ type: 'start', projectId: 'p1' }, { type: 'done', done: done() }).projectId).toBe('p1');
    expect(run({ type: 'start', projectId: 'p1' }, { type: 'error', message: 'bad' }).projectId).toBe('p1');
    expect(
      run({ type: 'start', projectId: 'p1' }, { type: 'done', done: done() }, { type: 'start', projectId: 'p2' })
        .projectId,
    ).toBe('p2');
  });
  it('is empty before any question and after a cancel', () => {
    expect(initialAsk.projectId).toBeNull();
    expect(run({ type: 'start', projectId: 'p1' }, { type: 'cancel' })).toEqual(initialAsk);
  });
});

describe('holdBack', () => {
  it('holds a stream that might still turn out to be NOT_FOUND', () => {
    for (const t of ['', '  ', 'N', 'NOT', 'NOT_FOUND', 'NOT_FOUND: where is x'])
      expect(holdBack(t), JSON.stringify(t)).toBe(true);
  });
  it('shows ordinary answers at once', () => {
    for (const t of ['No, the queue is in src/queue.ts', 'The queue', 'N/A']) expect(holdBack(t), t).toBe(false);
  });
});

describe('cleanIpcError', () => {
  it('strips the Electron wrapper and keeps the message', () => {
    expect(
      cleanIpcError(new Error("Error invoking remote method 'ask:start': Error: IPC ask:start: invalid arguments")),
    ).toBe('IPC ask:start: invalid arguments');
    expect(cleanIpcError(new Error('Index this project first.'))).toBe('Index this project first.');
    expect(cleanIpcError('plain')).toBe('plain');
  });
});

describe('nextRequestId', () => {
  it('is a positive 31-bit integer, seeded from the clock, and strictly increasing', () => {
    const a = nextRequestId(1_700_000_123_456);
    const b = nextRequestId(1_700_000_123_456);
    expect(Number.isInteger(a)).toBe(true);
    expect(a).toBeGreaterThan(0);
    expect(b).toBe(a + 1);
    expect(b).toBeLessThanOrEqual(2147483647);
  });
});

describe('routeAnswerEvent', () => {
  it('turns an event of the current request into an action', () => {
    expect(routeAnswerEvent(5, 'delta', { requestId: 5, text: 'x' })).toEqual({ type: 'delta', text: 'x' });
    expect(routeAnswerEvent(5, 'reference', { requestId: 5, reference: code })).toEqual({
      type: 'reference',
      reference: code,
    });
    expect(routeAnswerEvent(5, 'done', { requestId: 5, done: done() })).toEqual({ type: 'done', done: done() });
    expect(routeAnswerEvent(5, 'error', { requestId: 5, message: 'm' })).toEqual({ type: 'error', message: 'm' });
  });
  it('drops late events of an earlier request, and everything when nothing is in flight', () => {
    // ask 1, then ask 2: current is 2
    expect(routeAnswerEvent(2, 'delta', { requestId: 1, text: 'late' })).toBeNull();
    expect(routeAnswerEvent(2, 'reference', { requestId: 1, reference: code })).toBeNull();
    expect(routeAnswerEvent(2, 'done', { requestId: 1, done: done() })).toBeNull();
    expect(routeAnswerEvent(2, 'error', { requestId: 1, message: 'late' })).toBeNull();
    expect(routeAnswerEvent(null, 'delta', { requestId: 1, text: 'late' })).toBeNull();
  });
  it('cleans the message of an error event: empty and wrapped', () => {
    expect(routeAnswerEvent(5, 'error', { requestId: 5, message: '' })).toEqual({
      type: 'error',
      message: 'Something went wrong.',
    });
    expect(routeAnswerEvent(5, 'error', { requestId: 5, message: 'Error: Error: twice' })).toEqual({
      type: 'error',
      message: 'twice',
    });
  });
});

describe('settleStart', () => {
  const d = done();
  it('maps the reply outcome', () => {
    expect(settleStart(3, 3, { ok: true, result: { kind: 'done', done: d } })).toEqual({ type: 'done', done: d });
    expect(settleStart(3, 3, { ok: true, result: { kind: 'error', message: 'nope' } })).toEqual({
      type: 'error',
      message: 'nope',
    });
    expect(settleStart(3, 3, { ok: true, result: { kind: 'superseded' } })).toBeNull();
  });
  it('cleans the message of a reply error: empty and wrapped', () => {
    expect(settleStart(3, 3, { ok: true, result: { kind: 'error', message: '' } })).toEqual({
      type: 'error',
      message: 'Something went wrong.',
    });
    expect(
      settleStart(3, 3, {
        ok: true,
        result: { kind: 'error', message: "Error invoking remote method 'ask:start': Error: wrapped" },
      }),
    ).toEqual({ type: 'error', message: 'wrapped' });
  });
  it('a rejected start for the current request is an error', () => {
    expect(
      settleStart(3, 3, { ok: false, error: new Error("Error invoking remote method 'ask:start': Error: boom") }),
    ).toEqual({ type: 'error', message: 'boom' });
  });
  it('a start that settles after cancel or after a newer ask does nothing', () => {
    const r = { ok: true as const, result: { kind: 'done' as const, done: d } };
    expect(settleStart(null, 3, r)).toBeNull();
    expect(settleStart(4, 3, r)).toBeNull();
    expect(settleStart(4, 3, { ok: false, error: new Error('x') })).toBeNull();
  });
});

describe('event and reply in either order', () => {
  const d = done({ text: 'Final.' });
  const delta = { type: 'delta', text: 'Fi' } as const;
  const ev = { type: 'done', done: d } as const;
  it('event first, then reply', () => {
    const s = run({ type: 'start' }, delta, ev, settleStart(3, 3, { ok: true, result: { kind: 'done', done: d } })!);
    expect(s.status).toBe('done');
    expect(s.text).toBe('Final.');
  });
  it('reply first, then event and a late delta', () => {
    const s = run({ type: 'start' }, delta, settleStart(3, 3, { ok: true, result: { kind: 'done', done: d } })!, ev, {
      type: 'delta',
      text: 'late',
    });
    expect(s.status).toBe('done');
    expect(s.text).toBe('Final.');
    expect(s).toEqual(run({ type: 'start' }, delta, ev));
  });
  it('reply error then error event ends in one error', () => {
    const s = run({ type: 'start' }, settleStart(3, 3, { ok: true, result: { kind: 'error', message: 'bad' } })!, {
      type: 'error',
      message: 'bad',
    });
    expect(s.status).toBe('error');
    expect(s.error).toBe('bad');
  });
  it('a superseded reply changes nothing', () => {
    const before = run({ type: 'start' }, delta);
    expect(settleStart(3, 3, { ok: true, result: { kind: 'superseded' } })).toBeNull();
    expect(before.status).toBe('working');
  });
});

describe('AskTimer', () => {
  it('times from begin to the first done of the same request', () => {
    const t = new AskTimer();
    t.begin(7, 1000);
    expect(t.finish(7, 2400)).toBe(1400);
  });
  it('fixes the time at the first finish: a later finish or settle does not move it', () => {
    const t = new AskTimer();
    t.begin(7, 1000);
    expect(t.finish(7, 2000)).toBe(1000);
    expect(t.finish(7, 9000)).toBeNull();
  });
  it('is cleared on cancel', () => {
    const t = new AskTimer();
    t.begin(7, 1000);
    t.cancel();
    expect(t.finish(7, 2000)).toBeNull();
  });
  it('ignores a done for an older request', () => {
    const t = new AskTimer();
    t.begin(7, 1000);
    t.begin(8, 1500);
    expect(t.finish(7, 2000)).toBeNull();
    expect(t.finish(8, 2500)).toBe(1000);
  });
  it('is never negative', () => {
    const t = new AskTimer();
    t.begin(7, 5000);
    expect(t.finish(7, 4000)).toBe(0);
  });
});

describe('the request id useAsk shows', () => {
  it('is the id of the request whose events are being shown, and none while nothing is shown', () => {
    expect(shownRequestId('idle', 7)).toBeNull();
    expect(shownRequestId('idle', null)).toBeNull();
    expect(shownRequestId('working', 7)).toBe(7);
    expect(shownRequestId('done', 7)).toBe(7);
    expect(shownRequestId('error', 7)).toBe(7);
  });
  it('after a second ask the events of the first are dropped and the card looks its question up with the second id', () => {
    const heard = { 5: 'First?', 6: 'Second?' };
    // The first request is shown, then a second one replaces it: the page's current id and the shown id move together.
    let current = 5;
    let state = run({ type: 'start' });
    expect(cardQuestion(null, heard, shownRequestId(state.status, current))).toBe('First?');
    current = 6;
    state = run({ type: 'start' });
    for (const [id, text] of [
      [5, 'late'],
      [6, 'now'],
    ] as const) {
      const a = routeAnswerEvent(current, 'delta', { requestId: id, text });
      if (a) state = askReducer(state, a);
    }
    expect(state.text).toBe('now');
    expect(cardQuestion(null, heard, shownRequestId(state.status, current))).toBe('Second?');
  });
});

describe('an automatic answer is pending and invisible until it has real text', () => {
  const showing = run(
    { type: 'start' },
    { type: 'delta', text: 'The worker retries.' },
    { type: 'done', done: done({ text: 'The worker retries.' }) },
  );
  const missing = { type: 'done', done: done({ text: '', notFound: 'How does it retry?' }) } as const;
  const auto = (...more: Parameters<typeof askReducer>[1][]): AskState =>
    more.reduce(askReducer, askReducer(showing, { type: 'start', auto: true }));

  it('keeps showing the previous card while it has no text, and the card does not announce anything new', () => {
    const s = auto();
    expect(s.status).toBe('working');
    expect(hiddenPending(s)).toBe(true);
    expect(visibleState(s)).toEqual(showing);
    expect(visibleState(askReducer(initialAsk, { type: 'start', auto: true }))).toEqual(initialAsk);
  });

  it('holds back a start that may still be NOT_FOUND, so a not-found answer never flashes partial text', () => {
    for (const part of ['N', 'NOT_', 'NOT_FOUND: How does']) {
      const s = auto({ type: 'delta', text: part });
      expect(hiddenPending(s)).toBe(true);
      expect(visibleState(s)).toEqual(showing);
    }
  });

  it('takes the card on its first real text, and never gives the old card back after that', () => {
    const s = auto({ type: 'delta', text: 'NOT_' }, { type: 'delta', text: 'hing in the queue' });
    expect(hiddenPending(s)).toBe(false);
    expect(visibleState(s)).toBe(s);
    expect(s.behind).toBeNull();
    expect(askReducer(s, { type: 'cancel' })).toEqual(initialAsk);
    expect(auto({ type: 'done', done: done() })).toMatchObject({ status: 'done', behind: null });
  });

  it('ends quietly when it comes back NOT_FOUND or fails before any text: the previous card is untouched', () => {
    const pending = auto({ type: 'delta', text: 'NOT_FOUND: How' });
    expect(endsQuietly(pending, missing)).toBe(true);
    expect(endsQuietly(pending, { type: 'error', message: 'x' })).toBe(true);
    expect(askReducer(pending, { type: 'restore' })).toEqual(showing);
    expect(askReducer(askReducer(initialAsk, { type: 'start', auto: true }), { type: 'restore' })).toEqual(initialAsk);
  });

  it('is superseded without a trace: a cancel gives the previous card back', () => {
    expect(askReducer(auto(), { type: 'cancel' })).toEqual(showing);
  });

  it('a newer pending automatic answer keeps what was behind the older one', () => {
    expect(visibleState(askReducer(auto(), { type: 'start', auto: true }))).toEqual(showing);
  });

  it('shows a finished answer and a streamed answer as they are, and does not end them quietly', () => {
    const streaming = auto({ type: 'delta', text: 'The queue' });
    expect(endsQuietly(streaming, { type: 'error', message: 'x' })).toBe(false);
    expect(endsQuietly(auto(), { type: 'done', done: done() })).toBe(false);
    expect(endsQuietly(auto(), { type: 'delta', text: 'x' })).toBe(false);
    expect(endsQuietly(auto(), null)).toBe(false);
  });

  it('a question the person asked takes the card at once, shows NOT_FOUND and shows errors', () => {
    const manual = askReducer(showing, { type: 'start' });
    expect(hiddenPending(manual)).toBe(false);
    expect(visibleState(manual)).toBe(manual);
    expect(manual.behind).toBeNull();
    expect(endsQuietly(manual, missing)).toBe(false);
    expect(endsQuietly(manual, { type: 'error', message: 'x' })).toBe(false);
  });
});

describe('an answer the provider stopped early', () => {
  it('done carries the cut-short flag into the state', () => {
    expect(
      run({ type: 'start' }, { type: 'delta', text: 'Half' }, { type: 'done', done: done({ cutShort: true }) }),
    ).toMatchObject({ status: 'done', text: 'Final.', cutShort: true });
    expect(run({ type: 'start' }, { type: 'done', done: done() })).toMatchObject({ cutShort: false });
  });

  it('a new answer starts whole', () => {
    const cut = run({ type: 'start' }, { type: 'done', done: done({ cutShort: true }) });
    expect(askReducer(cut, { type: 'start' }).cutShort).toBe(false);
  });

  it('is announced: the live status carries the notice for a cut-short answer only', () => {
    expect(liveStatus('done', null, 1400, true)).toContain(STATUS_CUT_SHORT);
    expect(liveStatus('done', null, 1400, false)).not.toContain(STATUS_CUT_SHORT);
    expect(liveStatus('working', null, null, true)).not.toContain(STATUS_CUT_SHORT);
  });
});

describe('an answer the provider refused', () => {
  const refused = { type: 'error', message: 'p: declined', reason: 'refused' } as const;
  it('drops the text and sources that streamed before it: they are not an answer', () => {
    const s = run({ type: 'start' }, { type: 'delta', text: 'part' }, { type: 'reference', reference: code }, refused);
    expect(s).toMatchObject({ status: 'error', text: '', references: [], error: 'p: declined' });
  });
  it('the reason travels from the event and from the reply of ask:start', () => {
    expect(routeAnswerEvent(5, 'error', { requestId: 5, message: 'm', reason: 'refused' })).toEqual({
      type: 'error',
      message: 'm',
      reason: 'refused',
    });
    expect(settleStart(3, 3, { ok: true, result: { kind: 'error', message: 'nope', reason: 'refused' } })).toEqual({
      type: 'error',
      message: 'nope',
      reason: 'refused',
    });
  });
});
