import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';

let open: Store[] = [];
const fresh = (): Store => {
  const s = new Store(':memory:');
  open.push(s);
  return s;
};
afterEach(() => {
  for (const s of open) s.close();
  open = [];
});

describe('search order on equal scores', () => {
  it('documents with the same score and time come back in the order they were stored', () => {
    const s = fresh();
    const doc = (locator: string, word: string) => ({
      kind: 'message' as const,
      source: 's',
      locator,
      ts: 5,
      text: `zebra ${word}`,
    });
    s.docs.replaceSource('s', [doc('c', 'one'), doc('a', 'two'), doc('b', 'six')]);
    expect(s.docs.search('zebra', 5, ['message']).map((h) => h.locator)).toEqual(['c', 'a', 'b']);
  });
});
