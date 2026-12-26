import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { historySupplement, retrieve } from '../../../../src/main/brain/retrieve/retrieve';
import type { DocKind, NewDoc } from '../../../../src/main/brain/types';

const stores: Store[] = [];
afterEach(() => {
  while (stores.length) stores.pop()!.close();
});

const doc = (locator: string, text: string, kind: DocKind = 'message', ts = 1): NewDoc => ({
  kind,
  source: 'h',
  locator,
  ts,
  text,
});

function project(docs: NewDoc[]): Store {
  const s = new Store(':memory:');
  stores.push(s);
  s.docs.replaceSource('h', docs);
  return s;
}

// Short messages that repeat the common words of the question, and a long one that alone holds its rare word.
const common = Array.from({ length: 12 }, (_, i) =>
  doc(`c${i}`, `weekly report, weekly report ${i}: send the weekly report to the team, report weekly`),
);
const unrelated = Array.from({ length: 30 }, (_, i) => doc(`u${i}`, `the parser reads a header ${i}`));
const rare = doc(
  'rare',
  `We looked at many things today. ${'Nothing of note came up in the long meeting. '.repeat(150)}The scorecard will be retired; the weekly report goes on.`,
);
const locators = (hits: Array<{ locator: string }>) => hits.map((h) => h.locator);

describe('history ranked by how much of the rare words a text holds', () => {
  const question = 'what about the weekly report to the team and the send of the scorecard';

  it('puts the message with the rare word first in the supplement', () => {
    expect(locators(historySupplement(project([...common, ...unrelated, rare]), question))[0]).toBe('rare');
  });

  it('puts it first in the history lane of a why question', () => {
    const hits = retrieve(project([...common, ...unrelated, rare]), `why ${question}`, 4, { named: false });
    expect(locators(hits)[0]).toBe('rare');
  });

  it('reaches it though the whole query ranks many others before it', () => {
    const many = Array.from({ length: 100 }, (_, i) => doc(`m${i}`, `weekly report ${i} weekly report`));
    expect(
      locators(
        historySupplement(
          project([
            ...many,
            ...unrelated,
            ...unrelated.map((d) => ({ ...d, locator: `x${d.locator}`, text: `${d.text} too` })),
            ...Array.from({ length: 100 }, (_, i) => doc(`v${i}`, `other ${i}`)),
            rare,
          ]),
          question,
        ),
      ),
    ).toContain('rare');
  });

  it('weighs a word by how rare it is among the kinds that are searched', () => {
    const s = project([
      doc('alone', 'the gondola is ready', 'message', 1),
      ...Array.from({ length: 10 }, (_, i) => doc(`p${i}`, `the pier ${i} is ready`, 'message', 2)),
      ...unrelated,
      ...Array.from({ length: 100 }, (_, i) => doc(`g${i}`, `gondola ${i}`, 'commit')),
    ]);
    expect(locators(historySupplement(s, 'gondola pier', new Set<DocKind>(['message'])))[0]).toBe('alone');
  });

  it('keeps the order of the search when every word is as common in every text', () => {
    const same = [1, 2, 3, 4, 5].map((i) => doc(`s${i}`, `the weekly report number ${i}`, 'message', i));
    const other = [doc('o', 'a different thing')];
    expect(locators(historySupplement(project([...same, ...other]), 'weekly report'))).toEqual([
      's5',
      's4',
      's3',
      's2',
    ]);
  });

  it('keeps kinds, limits and the decision that was replaced out of a question about now', () => {
    const s = project([...common, ...unrelated, rare, doc('d1', 'weekly report scorecard decided', 'decision')]);
    const hits = historySupplement(s, question, new Set<DocKind>(['message']));
    expect(hits).toHaveLength(4);
    expect(new Set(hits.map((h) => h.kind))).toEqual(new Set(['message']));
  });

  it('finds nothing where no word is held, and does not fail on words only', () => {
    const s = project(common);
    expect(historySupplement(s, 'zzzz qqqq')).toEqual([]);
    expect(historySupplement(s, 'the project code')).toEqual([]);
  });

  it('stays quick with a very long question and very long texts', () => {
    const long = Array.from({ length: 200 }, (_, i) =>
      doc(`l${i}`, `weekly report scorecard ${'x '.repeat(20_000)}${i}`),
    );
    const s = project(long);
    const before = performance.now();
    historySupplement(s, `weekly report scorecard ${Array.from({ length: 5_000 }, (_, i) => `w${i}`).join(' ')}`);
    expect(performance.now() - before).toBeLessThan(2_000);
  }, 30_000);
});
