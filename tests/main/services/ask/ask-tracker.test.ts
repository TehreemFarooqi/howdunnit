import { describe, expect, it } from 'vitest';
import { AskTracker, type AskTarget } from '../../../../src/main/services/ask/ask-tracker';

const win = (): AskTarget & { sent: [string, unknown][]; destroyed: boolean } => ({
  sent: [],
  destroyed: false,
  isDestroyed() {
    return this.destroyed;
  },
  send(channel: string, payload?: unknown) {
    this.sent.push([channel, payload]);
  },
});

describe('AskTracker', () => {
  it('tells the window whose answer is replaced by a question from another window', () => {
    const [a, b, t] = [win(), win(), new AskTracker()];
    t.begin(a, 'answer:error');
    t.begin(b, 'answer:error');
    expect(a.sent).toEqual([['answer:error', 'Replaced by a question from another window.']]);
    expect(b.sent).toEqual([]);
  });
  it('knows whether a window has an answer in flight', () => {
    const [a, b, t] = [win(), win(), new AskTracker()];
    expect(t.hasRequestFrom(a)).toBe(false);
    const token = t.begin(a, 'answer:error');
    expect(t.hasRequestFrom(a)).toBe(true);
    expect(t.hasRequestFrom(b)).toBe(false);
    t.end(token);
    expect(t.hasRequestFrom(a)).toBe(false);
  });
  it('says whether any answer is in flight, for any window', () => {
    const [a, t] = [win(), new AskTracker()];
    expect(t.isBusy()).toBe(false);
    const token = t.begin(a, 'answer:error');
    expect(t.isBusy()).toBe(true);
    t.end(token);
    expect(t.isBusy()).toBe(false);
  });
  it('tags the notice the way the replaced request tags its events', () => {
    const [a, b, t] = [win(), win(), new AskTracker()];
    t.begin(a, 'answer:error', (message) => ({ requestId: 7, message }));
    t.begin(b, 'answer:error');
    expect(a.sent).toEqual([
      ['answer:error', { requestId: 7, message: 'Replaced by a question from another window.' }],
    ]);
  });
  it('says nothing when the same window asks again', () => {
    const [a, t] = [win(), new AskTracker()];
    t.begin(a, 'answer:error');
    t.begin(a, 'answer:error');
    expect(a.sent).toEqual([]);
  });
  it('says nothing to a window whose answer already ended, or that is gone', () => {
    const [a, b, c, t] = [win(), win(), win(), new AskTracker()];
    t.end(t.begin(a, 'answer:error'));
    t.begin(b, 'answer:error');
    b.destroyed = true;
    t.begin(c, 'answer:error');
    expect(a.sent).toEqual([]);
    expect(b.sent).toEqual([]);
  });
  it('a replaced request ending late does not clear the request that replaced it', () => {
    const [a, b, t] = [win(), win(), new AskTracker()];
    const first = t.begin(a, 'answer:error');
    const second = t.begin(a, 'answer:error'); // stop, then ask again in the same window
    t.end(first); // the first request unwinds late
    expect(t.isCurrent(first)).toBe(false);
    expect(t.isCurrent(second)).toBe(true);
    t.begin(b, 'answer:error');
    expect(a.sent).toHaveLength(1); // the second request in a is still told it was replaced
  });
});
