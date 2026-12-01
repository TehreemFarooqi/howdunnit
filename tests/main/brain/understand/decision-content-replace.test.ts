import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { emptyQuality, recomputeStatuses, type Decision } from '../../../../src/main/brain/understand/decisions';
import { decisionRecord } from '../../../helpers/decision-mining';
import { REPLACES_SHARE } from '../../../../src/main/brain/understand/decisions/status';
import { contentWords } from '../../../../src/main/brain/understand/decisions/words';

const T = Date.UTC(2026, 0, 10, 12, 0, 0);
const DAY = 86_400_000;
const WORDS = 'rounding the hour value to the nearest hour';

function project(): Store {
  const store = new Store(':memory:');
  const rel = 'src/clock.ts';
  const path = `/p/${rel}`;
  store.fileTable.replaceFileIndex({
    path,
    rel,
    lang: 'ts',
    role: 'code',
    method: 'x',
    lines: 10,
    pathTokens: rel,
    symbolTokens: 'nowStamp',
    symbols: [{ name: 'nowStamp', kind: 'function', startLine: 1, endLine: 5, depth: 0 }],
    imports: [],
  });
  store.docs.replaceSource(path, [
    { kind: 'code', source: path, locator: 'L1-10', ts: T, text: 'export function nowStamp() { return 1; }' },
  ]);
  return store;
}
const rec = (over: Partial<Decision> = {}): Decision =>
  decisionRecord({
    id: 'd',
    episode: 'commit:d',
    title: 'Something',
    statement: 'Something was decided.',
    reason: '',
    alternatives: [],
    kind: 'behaviour',
    anchors: [],
    evidence: [{ ref: 'commit:a1b2c3d', quote: 'We decided something in this change' }],
    decidedAt: T - DAY,
    ...over,
  });
/** An older record made from another episode, whose title and statement hold the words. */
const older = (over: Partial<Decision> = {}): Decision =>
  rec({
    id: 'old',
    episode: 'commit:old',
    title: 'Round Now_stamp to nearest hour',
    statement: 'The value is rounded to the nearest hour.',
    ...over,
  });
const newer = (over: Partial<Decision> = {}): Decision =>
  rec({
    id: 'new',
    episode: 'commit:new',
    title: 'Back to the exact hour',
    statement: 'The clock returns the exact time.',
    decidedAt: T,
    replaces: WORDS,
    replacesQuote: 'back to the exact time, no rounding',
    replacesRef: 'commit:new0000',
    replacesAt: T,
    tentative: false,
    ...over,
  });
const put = (store: Store, d: Decision, files: string[] = []): void =>
  store.decisions.putDecisions({ id: d.episode, hash: `h-${d.id}`, files }, [d]);
const run = async (store: Store): Promise<ReturnType<typeof emptyQuality>> => {
  const q = emptyQuality();
  await recomputeStatuses(store, { prune: false, quality: q });
  return q;
};
const status = (store: Store, id: string): string | undefined => store.decisions.get(id)?.status;

describe('a replacement finds the older record by content', () => {
  it('keeps the replacement established over repeated recomputes when the two share only an anchor', async () => {
    const store = project();
    // An anchor the index does not hold, so the two share no file through it.
    put(store, older({ anchors: ['Config.mode'] }), ['other.ts']);
    put(store, newer({ anchors: ['Config.mode'] }), ['third.ts']);
    for (let i = 0; i < 3; i++) {
      await run(store);
      expect(store.decisions.get('old'), `recompute ${i + 1}`).toMatchObject({
        status: 'superseded',
        supersededBy: 'new',
      });
      expect(store.decisions.get('new')?.replaces).toBe('old');
    }
  });

  describe('the share of the words of replaces that the older record holds', () => {
    // `n` distinct content words: none is a stop word, and none changes under stemming.
    const wordList = (n: number): string[] =>
      Array.from(
        { length: n },
        (_, i) => `plum${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}z`,
      );
    const N = 20;
    const needed = Math.ceil(REPLACES_SHARE * N - 1e-9);

    it.each([
      ['does not retire an older record that holds one word short of the share', -1, false],
      ['retires an older record that holds exactly the share', 0, true],
      ['retires an older record that holds one word over the share', 1, true],
    ] as const)('%s', async (_name, over, retires) => {
      const wanted = wordList(N);
      // The words count as N content words, and `needed` is the least count that meets the share.
      expect(contentWords(wanted.join(' ')).size).toBe(N);
      expect(needed / N).toBeGreaterThanOrEqual(REPLACES_SHARE);
      expect((needed - 1) / N).toBeLessThan(REPLACES_SHARE);
      const held = wanted.slice(0, needed + over);
      const store = project();
      const half = Math.ceil(held.length / 2);
      put(store, older({ title: held.slice(0, half).join(' '), statement: `${held.slice(half).join(' ')} only.` }), [
        'src/clock.ts',
      ]);
      put(store, newer({ replaces: wanted.join(' ') }), ['src/clock.ts']);
      await run(store);
      if (retires) {
        expect(store.decisions.get('old')).toMatchObject({ status: 'superseded', supersededBy: 'new' });
      } else {
        expect(status(store, 'old')).not.toBe('superseded');
        expect(store.decisions.get('new')?.replaces).toBe(wanted.join(' '));
      }
    });
  });

  it('matches nothing by content with fewer than two content words', async () => {
    const store = project();
    put(store, older(), ['src/clock.ts']);
    put(store, newer({ replaces: 'rounding' }), ['src/clock.ts']);
    const q = await run(store);
    expect(status(store, 'old')).not.toBe('superseded');
    expect(q.replacementByContent).toBe(0);
  });

  it('does not take a candidate whose own source is later than the replacement source', async () => {
    const store = project();
    put(store, older({ decidedAt: T + DAY }), ['src/clock.ts']);
    put(store, newer(), ['src/clock.ts']);
    await run(store);
    expect(status(store, 'old')).not.toBe('superseded');
  });

  it('falls back to the newer record decidedAt when replacesAt is missing', async () => {
    const store = project();
    put(store, older({ decidedAt: T + DAY }), ['src/clock.ts']);
    put(store, newer({ replacesAt: null }), ['src/clock.ts']);
    await run(store);
    expect(status(store, 'old')).not.toBe('superseded');
    const ok = project();
    put(ok, older({ decidedAt: T - DAY }), ['src/clock.ts']);
    put(ok, newer({ replacesAt: null }), ['src/clock.ts']);
    await run(ok);
    expect(status(ok, 'old')).toBe('superseded');
  });

  describe('one older record, and a sure one', () => {
    const alike = (id: string, over: Partial<Decision> = {}): Decision =>
      older({ id, episode: `commit:${id}`, decidedAt: T - 2 * DAY, ...over });
    const retired = (store: Store, ids: string[]): string[] => ids.filter((id) => status(store, id) === 'superseded');

    it('retires only the best of three look-alike records, and the same one on a second recompute', async () => {
      const store = project();
      for (const id of ['o1', 'o2', 'o3'])
        put(store, alike(id, { decidedAt: T - Number(id.slice(1)) * DAY }), ['src/clock.ts']);
      put(store, newer(), ['src/clock.ts']);
      const q = await run(store);
      expect(retired(store, ['o1', 'o2', 'o3'])).toEqual(['o1']);
      expect(store.decisions.get('new')?.replaces).toBe('o1');
      expect(q.replacementByContent).toBe(1);
      await run(store);
      expect(retired(store, ['o1', 'o2', 'o3'])).toEqual(['o1']);
      expect(store.decisions.get('new')).toMatchObject({ replaces: 'o1' });
      expect(store.decisions.get('o1')).toMatchObject({ supersededBy: 'new' });
    });

    it('takes the highest share of the words in title and statement first, even from the earliest record', async () => {
      const store = project();
      put(store, alike('full', { decidedAt: T - 9 * DAY }), ['src/clock.ts']);
      put(store, alike('three', { title: 'Round Now_stamp', statement: 'The value is nearest.', decidedAt: T - DAY }), [
        'src/clock.ts',
      ]);
      put(store, newer(), ['src/clock.ts']);
      await run(store);
      expect(retired(store, ['full', 'three'])).toEqual(['full']);
    });

    it('then takes the highest share of the words in the title alone', async () => {
      const store = project();
      put(
        store,
        alike('inbody', {
          title: 'A clock helper',
          statement: 'Round the hour value to the nearest hour.',
          decidedAt: T - DAY,
        }),
        ['src/clock.ts'],
      );
      put(
        store,
        alike('intitle', {
          title: 'Round hour value to the nearest hour',
          statement: 'A clock helper.',
          decidedAt: T - 9 * DAY,
        }),
        ['src/clock.ts'],
      );
      put(store, newer(), ['src/clock.ts']);
      await run(store);
      expect(retired(store, ['inbody', 'intitle'])).toEqual(['intitle']);
    });

    it('then takes the latest decidedAt, then the smaller id', async () => {
      const store = project();
      put(store, alike('late', { decidedAt: T - DAY }), ['src/clock.ts']);
      put(store, alike('early', { decidedAt: T - 5 * DAY }), ['src/clock.ts']);
      put(store, newer(), ['src/clock.ts']);
      await run(store);
      expect(retired(store, ['late', 'early'])).toEqual(['late']);
      const ties = project();
      for (const id of ['c4', 'c2', 'c3']) put(ties, alike(id), ['src/clock.ts']);
      put(ties, newer(), ['src/clock.ts']);
      await run(ties);
      expect(retired(ties, ['c4', 'c2', 'c3'])).toEqual(['c2']);
    });

    it('needs every number of replaces in the candidate, a comma or a point in a number counting for nothing', async () => {
      const replaces = 'tolerance set to 25,000 grams per tray';
      const store = project();
      put(store, alike('other', { title: 'Tolerance grams tray', statement: 'The tolerance is 35,000 grams.' }), [
        'src/clock.ts',
      ]);
      put(store, newer({ replaces }), ['src/clock.ts']);
      await run(store);
      expect(status(store, 'other')).not.toBe('superseded');
      expect(store.decisions.get('new')?.replaces).toBe(replaces);
      const same = project();
      put(same, alike('other', { title: 'Tolerance grams tray', statement: 'The tolerance is 35,000 grams.' }), [
        'src/clock.ts',
      ]);
      put(same, alike('right', { title: 'Tolerance grams tray', statement: 'The tolerance is 25000 grams.' }), [
        'src/clock.ts',
      ]);
      put(same, newer({ replaces }), ['src/clock.ts']);
      await run(same);
      expect(retired(same, ['other', 'right'])).toEqual(['right']);
    });

    it('retires nothing for a newer record that restates the older one', async () => {
      const store = project();
      put(
        store,
        older({
          title: 'Back to the exact hour',
          statement: 'The clock returns the exact time, rounding the value to the nearest hour.',
        }),
        ['src/clock.ts'],
      );
      put(store, newer(), ['src/clock.ts']);
      await run(store);
      expect(status(store, 'old')).not.toBe('superseded');
      expect(store.decisions.get('new')?.replaces).toBe(WORDS);
    });

    it('tries no second record when the best one is not established', async () => {
      const store = project();
      put(store, alike('best', { anchors: ['src/clock.ts'], decidedAt: T - DAY }), ['src/clock.ts']);
      put(store, alike('next', { title: 'Round hour', statement: 'The nearest value.', decidedAt: T - 2 * DAY }), [
        'src/clock.ts',
      ]);
      put(store, newer({ anchors: ['nowhere.ts'] }), ['src/clock.ts']);
      await run(store);
      expect(retired(store, ['best', 'next'])).toEqual([]);
    });
  });

  describe('the identifiers and the number of plain words of replaces', () => {
    const stored = (store: Store, id: string): string | null | undefined => store.decisions.get(id)?.replaces;
    it('does not retire a record that shares only plain words with a phrase about an identifier', async () => {
      const store = project();
      put(
        store,
        older({
          id: 'table',
          episode: 'commit:table',
          title: 'Table of step sizes',
          statement: 'Each step has a floor value in the table.',
        }),
        ['src/clock.ts'],
      );
      const replaces = 'Now_stamp floor';
      put(store, newer({ replaces }), ['src/clock.ts']);
      const q = await run(store);
      expect(status(store, 'table')).not.toBe('superseded');
      expect(stored(store, 'new')).toBe(replaces);
      expect(q.replacementByContent).toBe(0);
    });
    it('needs every identifier of replaces in the title, statement or anchors of the candidate, without case', async () => {
      const lacking = project();
      put(lacking, older({ title: 'Round the hour value to the nearest hour', statement: 'A clock helper.' }), [
        'src/clock.ts',
      ]);
      put(lacking, newer({ replaces: 'rounding the hour value to the nearest hour in curveValue()' }), [
        'src/clock.ts',
      ]);
      await run(lacking);
      expect(status(lacking, 'old')).not.toBe('superseded');
      const have = project();
      put(have, older({ title: 'Round the hour value to the nearest hour', statement: 'Done in CURVEVALUE.' }), [
        'src/clock.ts',
      ]);
      put(have, newer({ replaces: 'rounding the hour value to the nearest hour in curveValue()' }), ['src/clock.ts']);
      await run(have);
      expect(status(have, 'old')).toBe('superseded');
      const anchored = project();
      put(
        anchored,
        older({
          title: 'Round the hour value to the nearest hour',
          statement: 'Config mode rounds it.',
          anchors: ['Config.mode'],
        }),
        ['src/clock.ts'],
      );
      put(anchored, newer({ replaces: '"Config.mode," rounding the hour value to the nearest hour.' }), [
        'src/clock.ts',
      ]);
      await run(anchored);
      expect(status(anchored, 'old')).toBe('superseded');
    });
    it('does not take a dotted token of single letters (e.g, i.e, a.m) for an identifier', async () => {
      for (const token of ['e.g.', 'i.e.', 'a.m.']) {
        const store = project();
        put(store, older(), ['src/clock.ts']);
        put(store, newer({ replaces: `${WORDS}, ${token}` }), ['src/clock.ts']);
        await run(store);
        expect(status(store, 'old'), token).toBe('superseded');
      }
    });
    it('takes a token with an underscore, mid-word capital, inner dot or trailing () as an identifier', async () => {
      for (const token of ['Now_stamp', 'curveValue', 'Config.mode', 'flush()']) {
        const store = project();
        put(store, older({ title: 'Round the hour value to the nearest hour', statement: 'A clock helper.' }), [
          'src/clock.ts',
        ]);
        put(store, newer({ replaces: `${token} rounding the hour value to the nearest hour` }), ['src/clock.ts']);
        await run(store);
        expect(status(store, 'old'), token).not.toBe('superseded');
      }
    });
    it('matches nothing by content for two plain words, and matches for three', async () => {
      const store = project();
      put(store, older({ title: 'Round hour value', statement: 'A clock helper.' }), ['src/clock.ts']);
      put(store, newer({ replaces: 'Round hour' }), ['src/clock.ts']);
      await run(store);
      expect(status(store, 'old')).not.toBe('superseded');
      const three = project();
      put(three, older({ title: 'Round hour value', statement: 'A clock helper.' }), ['src/clock.ts']);
      put(three, newer({ replaces: 'Round hour value' }), ['src/clock.ts']);
      await run(three);
      expect(status(three, 'old')).toBe('superseded');
    });
    it('still retires the record when an identifier is in both records', async () => {
      const store = project();
      put(store, older(), ['src/clock.ts']);
      put(store, newer({ replaces: 'rounding Now_stamp to the nearest hour' }), ['src/clock.ts']);
      await run(store);
      expect(store.decisions.get('old')).toMatchObject({ status: 'superseded', supersededBy: 'new' });
    });
  });

  describe('the numbers of replaces', () => {
    it('keeps a version or a decimal as one token with its dots', async () => {
      const wrong = project();
      put(
        wrong,
        older({ id: 'plain', title: 'Tolerance 2006 grams tray', statement: 'The tolerance is 2006 grams.' }),
        ['src/clock.ts'],
      );
      put(wrong, newer({ replaces: 'tolerance grams tray 2.0.0.6' }), ['src/clock.ts']);
      await run(wrong);
      expect(status(wrong, 'plain')).not.toBe('superseded');
      const right = project();
      put(
        right,
        older({ id: 'ver', title: 'Tolerance 2.0.0.6 grams tray', statement: 'The tolerance is 2.0.0.6 grams.' }),
        ['src/clock.ts'],
      );
      put(right, newer({ replaces: 'tolerance grams tray 2.0.0.6' }), ['src/clock.ts']);
      await run(right);
      expect(status(right, 'ver')).toBe('superseded');
      const decimal = project();
      put(decimal, older({ id: 'int', title: 'Tolerance 25 grams tray', statement: 'The tolerance is 25 grams.' }), [
        'src/clock.ts',
      ]);
      put(decimal, newer({ replaces: 'tolerance grams tray 2.5' }), ['src/clock.ts']);
      await run(decimal);
      expect(status(decimal, 'int')).not.toBe('superseded');
    });
    it('still removes only a comma between digits', async () => {
      const store = project();
      put(store, older({ id: 'r', title: 'Tolerance grams tray', statement: 'The tolerance is 25000 grams.' }), [
        'src/clock.ts',
      ]);
      put(store, newer({ replaces: 'tolerance set to 25,000 grams per tray' }), ['src/clock.ts']);
      await run(store);
      expect(status(store, 'r')).toBe('superseded');
    });
  });

  it('still looks by content when an exact title exists but is not of the same component', async () => {
    const store = project();
    put(
      store,
      older({ id: 'titled', episode: 'commit:titled', title: 'Hour clock policy', statement: 'Nothing else.' }),
      ['elsewhere.ts'],
    );
    put(
      store,
      older({
        id: 'near',
        episode: 'commit:near',
        title: 'Hour clock policy for the app',
        statement: 'The policy applies to every hour.',
      }),
      ['src/clock.ts'],
    );
    put(store, newer({ replaces: 'Hour clock policy' }), ['src/clock.ts']);
    // The title names a record of another component, so it resolves to nothing; its words are then looked up.
    const q = await run(store);
    expect(status(store, 'near')).toBe('superseded');
    expect(status(store, 'titled')).not.toBe('superseded');
    expect(q.replacementByContent).toBe(1);
  });

  it('looks by content when an exact title matches more than one record and none of the same component', async () => {
    const store = project();
    put(store, older({ id: 't1', episode: 'commit:t1', title: WORDS }), ['elsewhere.ts']);
    put(store, older({ id: 't2', episode: 'commit:t2', title: WORDS }), ['other.ts']);
    put(
      store,
      older({
        id: 'near',
        episode: 'commit:near',
        title: 'Round Now_stamp to nearest hour',
        statement: 'The value is rounded to the nearest hour.',
      }),
      ['src/clock.ts'],
    );
    put(store, newer(), ['src/clock.ts']);
    const q = await run(store);
    expect(status(store, 'near')).toBe('superseded');
    expect(status(store, 't1')).not.toBe('superseded');
    expect(status(store, 't2')).not.toBe('superseded');
    expect(q.replacementByContent).toBe(1);
  });

  it('does not read an old supersededBy: only the index decides', async () => {
    const store = project();
    put(
      store,
      older({
        id: 'stale',
        episode: 'commit:stale',
        title: 'Unrelated thing',
        statement: 'Nothing to do with it.',
        supersededBy: 'new',
        status: 'superseded',
      }),
      ['src/clock.ts'],
    );
    put(store, older(), ['src/clock.ts']);
    put(store, newer({ replaces: 'old' }), ['src/clock.ts']);
    await run(store);
    expect(status(store, 'old')).toBe('superseded');
    expect(status(store, 'stale')).not.toBe('superseded');
  });

  it('gives the same result after a recompute where the replacement was briefly not established', async () => {
    const store = project();
    for (let i = 1; i <= 2; i++)
      put(store, older({ id: `o${i}`, episode: `commit:o${i}`, decidedAt: T - i * DAY, anchors: ['src/clock.ts'] }), [
        'src/clock.ts',
      ]);
    put(store, newer({ anchors: ['nowhere.ts'] }), ['src/clock.ts']);
    await run(store);
    expect(['o1', 'o2'].map((id) => status(store, id))).not.toContain('superseded');
    put(store, newer({ anchors: [] }), ['src/clock.ts']);
    await run(store);
    expect(['o1', 'o2'].map((id) => status(store, id))).toEqual(['superseded', 'implemented']);
    await run(store);
    expect(['o1', 'o2'].map((id) => status(store, id))).toEqual(['superseded', 'implemented']);
  });

  it('keeps exact-title resolution ahead of content', async () => {
    const store = project();
    put(store, older({ id: 'exact', episode: 'commit:exact', title: 'Hour policy' }), ['src/clock.ts']);
    put(store, older(), ['src/clock.ts']);
    put(store, newer({ replaces: 'Hour policy' }), ['src/clock.ts']);
    const q = await run(store);
    expect(status(store, 'exact')).toBe('superseded');
    expect(status(store, 'old')).not.toBe('superseded');
    expect(q.replacementByContent).toBe(0);
  });
});
