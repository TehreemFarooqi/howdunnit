import { describe, expect, it, vi } from 'vitest';
import { MeetingContext, nextActive, type TopicHit } from '../../../../src/main/brain/meeting/context';

const A: TopicHit = { id: 'a', title: 'Alpha' };
const B: TopicHit = { id: 'b', title: 'Beta' };
const C: TopicHit = { id: 'c', title: 'Gamma' };
const D: TopicHit = { id: 'd', title: 'Delta' };

/** A context whose search returns whatever `next.hits` holds. */
function make() {
  const next = { hits: [] as TopicHit[] };
  const search = vi.fn((_text: string) => next.hits);
  const ctx = new MeetingContext(search);
  const fin = (hits: TopicHit[], text = 'x') => {
    next.hits = hits;
    ctx.onFinalTurn(text);
  };
  return { ctx, next, search, fin };
}

describe('active topics with a score', () => {
  it('searches the last 6 final turns, joined', () => {
    const { ctx, search } = make();
    for (const t of ['one', 'two', 'three', 'four', 'five', 'six', 'seven']) ctx.onFinalTurn(t);
    expect(search).toHaveBeenLastCalledWith('two three four five six seven');
  });

  it('the best two matches become the topic, best first', () => {
    const { ctx, fin } = make();
    fin([A, B, C]);
    expect(ctx.activeTopic()).toEqual({ ids: ['a', 'b'], titles: ['Alpha', 'Beta'] });
  });

  it('nothing matching gives no topic', () => {
    const { ctx, fin } = make();
    fin([]);
    expect(ctx.activeTopic()).toEqual({ ids: [], titles: [] });
  });

  it('a topic matched once is active at once, stays through three misses and leaves on the fourth', () => {
    const { ctx, fin } = make();
    fin([A]);
    expect(ctx.activeTopic().ids).toEqual(['a']);
    for (let i = 0; i < 3; i++) {
      fin([]);
      expect(ctx.activeTopic().ids).toEqual(['a']);
    }
    fin([]);
    expect(ctx.activeTopic().ids).toEqual([]);
  });

  it('a score never exceeds the cap: six best matches in a row still leave on the fourth miss', () => {
    const { ctx, fin } = make();
    for (let i = 0; i < 6; i++) fin([A]);
    for (let i = 0; i < 3; i++) {
      fin([]);
      expect(ctx.activeTopic().ids).toEqual(['a']);
    }
    fin([]);
    expect(ctx.activeTopic().ids).toEqual([]);
  });

  it('a topic that is second-best twice reaches the cap and no more', () => {
    const { ctx, fin } = make();
    fin([A, B]);
    fin([A, B]); // a and b both capped at 1.0
    fin([C]); // c 1.0, a and b .7 each; uncapped, a would be 1.4 and rank above c
    expect(ctx.activeTopic().ids).toEqual(['c', 'a', 'b']);
  });

  it('a second-best match leaves after two misses', () => {
    const { ctx, fin } = make();
    fin([A, B]);
    fin([A]);
    expect(ctx.activeTopic().ids).toEqual(['a', 'b']);
    fin([A]);
    expect(ctx.activeTopic().ids).toEqual(['a']);
  });

  it('a never-active topic below the entering score stays hidden; an active one stays down to the leaving score', () => {
    expect(nextActive(0.5, false)).toBe(false);
    expect(nextActive(0.6, false)).toBe(true);
    expect(nextActive(0.5, true)).toBe(true);
    expect(nextActive(0.3, true)).toBe(true);
    expect(nextActive(0.29, true)).toBe(false);
    expect(nextActive(0.29, false)).toBe(false);
  });

  it('the set does not change when two topics swap first and second place every turn', () => {
    const { ctx, fin } = make();
    for (let i = 0; i < 10; i++) {
      fin(i % 2 === 0 ? [A, B] : [B, A]);
      expect([...ctx.activeTopic().ids].sort()).toEqual(['a', 'b']);
    }
  });

  it('a new best match is active at once and the old ones stay in their decay', () => {
    const { ctx, fin } = make();
    fin([A, B]);
    fin([C, D]); // a .7, b .42, c 1.0, d .6
    expect(ctx.activeTopic().ids[0]).toBe('c');
    expect(ctx.activeTopic().ids).toContain('a');
  });

  it('shows at most three, highest score first', () => {
    const { ctx, fin } = make();
    fin([A, B]);
    fin([C, D]); // a .7, b .42, c 1.0, d .6
    expect(ctx.activeTopic().ids).toEqual(['c', 'a', 'd']);
  });

  it('ids and titles stay in step', () => {
    const { ctx, fin } = make();
    fin([A, B]);
    fin([C, A]);
    const { ids, titles } = ctx.activeTopic();
    const names: Record<string, string> = { a: 'Alpha', b: 'Beta', c: 'Gamma' };
    expect(titles).toEqual(ids.map((i) => names[i]));
  });

  it('a search that throws changes nothing', () => {
    const { ctx, fin, next, search } = make();
    fin([A]);
    const before = ctx.activeTopic();
    search.mockImplementation(() => {
      throw new Error('boom');
    });
    next.hits = [B];
    expect(() => ctx.onFinalTurn('something new')).not.toThrow();
    expect(ctx.activeTopic()).toEqual(before);
  });
});

describe('gaps', () => {
  it('counts a gap in total and for each named topic, at most three', () => {
    const { ctx } = make();
    ctx.recordGap({ topicIds: ['a', 'b', 'c', 'd'], reason: 'thin' });
    ctx.recordGap({ topicIds: ['a'], reason: 'none' });
    ctx.recordGap({ topicIds: [], reason: 'not-shown' });
    expect(ctx.gaps()).toEqual({ total: 3, answers: 0, byTopic: { a: 2, b: 1, c: 1 } });
  });

  it('counts answers apart from gaps', () => {
    const { ctx } = make();
    ctx.recordAnswer();
    ctx.recordAnswer();
    ctx.recordGap({ topicIds: ['a'], reason: 'thin' });
    expect(ctx.gaps().answers).toBe(2);
    expect(ctx.gaps().total).toBe(1);
  });

  it('writes and logs nothing', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) =>
      vi.spyOn(console, k).mockImplementation(() => undefined),
    );
    const { ctx, fin } = make();
    fin([A], 'private words about queues');
    ctx.recordGap({ topicIds: ['a'], reason: 'none' });
    ctx.recordAnswer();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe('what is kept and returned', () => {
  it('clear() empties topics and counts', () => {
    const { ctx, fin } = make();
    fin([A], 'billing invoices');
    ctx.recordGap({ topicIds: ['a'], reason: 'thin' });
    ctx.recordAnswer();
    ctx.clear();
    expect(ctx.activeTopic()).toEqual({ ids: [], titles: [] });
    expect(ctx.gaps()).toEqual({ total: 0, answers: 0, byTopic: {} });
  });

  it('holds only the last 6 final turns and gives no turn text out', () => {
    const { ctx, fin, search } = make();
    for (let i = 0; i < 20; i++) fin([], `turn${i}`);
    expect(search).toHaveBeenLastCalledWith('turn14 turn15 turn16 turn17 turn18 turn19');
    const shown = JSON.stringify([ctx.activeTopic(), ctx.gaps()]);
    expect(shown).not.toContain('turn');
  });

  it('one update after 200 tracked updates searches once', () => {
    const { ctx, fin, search } = make();
    for (let i = 0; i < 200; i++) fin(i % 2 ? [A, B] : [C, D], `word${i} thing${i}`);
    search.mockClear();
    ctx.onFinalTurn('one more');
    expect(search).toHaveBeenCalledTimes(1);
  });
});
