import { describe, expect, it, vi } from 'vitest';
import { MeetingContext, type TopicHit } from '../../../../src/main/brain/meeting/context';

const A: TopicHit = { id: 'a', title: 'Alpha' };
const B: TopicHit = { id: 'b', title: 'Beta' };

interface Deferred {
  text: string;
  resolve(h: TopicHit[]): void;
  reject(e: unknown): void;
}

/** A search that answers later: each call waits until the test settles it. */
function lateSearch() {
  const calls: Deferred[] = [];
  const search = vi.fn(
    (text: string): Promise<TopicHit[]> => new Promise((resolve, reject) => calls.push({ text, resolve, reject })),
  );
  return { search, calls };
}
const say = (ctx: MeetingContext, text: string): void => ctx.onFinalTurn(text);
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('MeetingContext with a search that answers later', () => {
  it('applies a synchronous search at once, as before', () => {
    const ctx = new MeetingContext(() => [A]);
    say(ctx, 'one');
    expect(ctx.activeTopic().ids).toEqual(['a']);
  });

  it('applies an update when its promise resolves', async () => {
    const { search, calls } = lateSearch();
    const ctx = new MeetingContext(search);
    say(ctx, 'one');
    expect(ctx.activeTopic().ids).toEqual([]);
    calls[0].resolve([A]);
    await flush();
    expect(ctx.activeTopic().ids).toEqual(['a']);
  });

  it('keeps arrival order: later turns wait behind the first', async () => {
    const { search, calls } = lateSearch();
    const ctx = new MeetingContext(search);
    say(ctx, 'first question');
    say(ctx, 'second turn');
    expect(search).toHaveBeenCalledTimes(1);
    calls[0].resolve([A]);
    await flush();
    expect(search).toHaveBeenCalledTimes(2);
    // the second search saw the first turn already kept
    expect(calls[1].text).toBe('first question second turn');
    calls[1].resolve([B]);
    await flush();
    expect(ctx.activeTopic().ids).toEqual(['b', 'a']);
  });

  it('a rejected search changes nothing and later updates still apply', async () => {
    const { search, calls } = lateSearch();
    const ctx = new MeetingContext(search);
    say(ctx, 'one');
    say(ctx, 'two');
    calls[0].reject(new Error('boom'));
    await flush();
    expect(ctx.activeTopic().ids).toEqual([]);
    expect(calls).toHaveLength(2);
    expect(calls[1].text).toBe('two'); // the failed turn was not kept
    calls[1].resolve([A]);
    await flush();
    expect(ctx.activeTopic().ids).toEqual(['a']);
  });

  it('settled() resolves at once when idle and after the queue drains', async () => {
    const { search, calls } = lateSearch();
    const ctx = new MeetingContext(search);
    await ctx.settled();
    say(ctx, 'one');
    say(ctx, 'two');
    let done = false;
    void ctx.settled().then(() => (done = true));
    await flush();
    expect(done).toBe(false);
    calls[0].resolve([A]);
    await flush();
    expect(done).toBe(false);
    calls[1].resolve([A]);
    await flush();
    expect(done).toBe(true);
  });

  it('clear() while waiting: a late resolve changes nothing, queued updates are dropped, settled() resolves', async () => {
    const { search, calls } = lateSearch();
    const ctx = new MeetingContext(search);
    say(ctx, 'one');
    say(ctx, 'two');
    let done = false;
    void ctx.settled().then(() => (done = true));
    ctx.clear();
    await flush();
    expect(done).toBe(true);
    calls[0].resolve([A]);
    await flush();
    expect(ctx.activeTopic().ids).toEqual([]);
    expect(search).toHaveBeenCalledTimes(1); // the queued 'two' never ran
    // and the context works for the next meeting
    say(ctx, 'fresh');
    calls[1].resolve([B]);
    await flush();
    expect(ctx.activeTopic().ids).toEqual(['b']);
  });

  it('tells the owner when an update that waited changed the shown topics, and not otherwise', async () => {
    const { search, calls } = lateSearch();
    const changed = vi.fn();
    const ctx = new MeetingContext(search, changed);
    say(ctx, 'one');
    calls[0].resolve([A]);
    await flush();
    expect(changed).toHaveBeenCalledTimes(1);
    say(ctx, 'two');
    calls[1].resolve([A]);
    await flush();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('does not tell the owner after clear()', async () => {
    const { search, calls } = lateSearch();
    const changed = vi.fn();
    const ctx = new MeetingContext(search, changed);
    say(ctx, 'one');
    ctx.clear();
    calls[0].resolve([A]);
    await flush();
    expect(changed).not.toHaveBeenCalled();
  });
});
