import { afterEach, describe, expect, it, vi } from 'vitest';
import { chunkFile } from '../../../../src/main/brain/index/chunks';
import { resolveCalls } from '../../../../src/main/brain/index/calls';
import { extractFacts } from '../../../../src/main/brain/index/facts';
import { Store } from '../../../../src/main/brain/index/store';
import type { Topic, TopicFile } from '../../../../src/main/brain/model/topic';

// The calls of a language the index reads by token scan.

const topic = (id: string): Topic => ({
  id,
  kind: 'functionality',
  parent: null,
  title: `Title of ${id}`,
  summary: 'Planned.',
  importance: 3,
  aliases: [],
  depth: 0,
  status: 'planned',
  updatedAt: 0,
});

const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});

/** A store holding the files, read the way the index reads them (calls resolved, code stored), and the given map. */
async function build(files: Record<string, string>, map: TopicFile[], topics = ['t', 'o']): Promise<Store> {
  const store = new Store(':memory:');
  stores.push(store);
  for (const [rel, src] of Object.entries(files)) {
    const facts = await extractFacts(rel, src);
    const lines = src.split('\n');
    store.fileTable.replaceFileIndex({
      path: `/p/${rel}`,
      rel,
      lang: facts.lang,
      role: facts.role,
      method: facts.method,
      lines: lines.length,
      pathTokens: rel,
      symbolTokens: '',
      symbols: facts.symbols,
      imports: facts.imports,
      uses: facts.uses,
      fnInfo: facts.fnInfo,
      aliases: facts.aliases,
      comments: facts.comments ?? [],
    });
    store.docs.replaceSource(`/p/${rel}`, chunkFile(rel, src, `/p/${rel}`, 1));
  }
  resolveCalls(store);
  store.topics.replaceMap(topics.map(topic), map, []);
  return store;
}

describe('a very common name read by the token scan', () => {
  it('is resolved in work that does not grow with the product of its definitions and its uses', async () => {
    const files: Record<string, string> = {
      'S/Foo.swift': ['class Foo {', '  func run() {', '  }', '}', ''].join('\n'),
    };
    for (let i = 0; i < 600; i++)
      files[`S/d${i % 60}/c${i}.swift`] = [`class C${i} {`, '  func run() {', '    Foo.run()', '  }', '}', ''].join(
        '\n',
      );
    const store = await build(files, [], ['t']);
    // The pool of one name is made once and kept; a pool of the whole list for each use filters the 601 definitions of `run` again for each of the 600 uses (360,600 elements against about 601).
    const original = Array.prototype.filter;
    let listed = 0; // elements of the long lists that were filtered
    const filter = vi.spyOn(Array.prototype, 'filter').mockImplementation(function (
      this: unknown[],
      ...args: Parameters<typeof original>
    ) {
      if (this.length >= 600) listed += this.length;
      return original.apply(this, args);
    });
    try {
      resolveCalls(store);
    } finally {
      filter.mockRestore();
    }
    // No seam in resolveCalls counts pool builds (they are local to it), so the filter spy is the count. The floor keeps it from passing at zero: one pool of the 601 definitions is filtered at least once.
    expect(listed).toBeGreaterThanOrEqual(601);
    expect(listed).toBeLessThanOrEqual(10 * 601);
    expect(store.fileTable.fileIndexRows()).toHaveLength(601);
  });
});
