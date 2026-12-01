import { describe, expect, it } from 'vitest';
import { runVectors } from '../../../src/main/brain/cli-vectors';
import type { Embedder } from '../../../src/main/brain/embed/embedder';
import { Store } from '../../../src/main/brain/index/store';
import { NoteTree } from '../../../src/main/brain/understand/tree';

function notesWithTwoSections(): Store {
  const store = new Store(':memory:');
  const tree = new NoteTree(store);
  const base = { links: [], related: [], model: 'm', status: 'ok' };
  tree.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: '## What\nA shop.', ...base });
  tree.attachChild('system', {
    id: 'a',
    kind: 'feature',
    title: 'Invoices',
    text: '## What\nInvoices are posted to the ledger.',
    ...base,
  });
  store.topics.replaceMap(
    [
      {
        id: 'a',
        kind: 'functionality',
        parent: null,
        title: 'Invoices',
        summary: '',
        importance: 3,
        aliases: [],
        depth: 1,
        status: 'written',
        updatedAt: 0,
      },
    ],
    [],
    [],
  );
  return store;
}

const embedder = (embed: Embedder['embed']): Embedder => ({ model: 'test-model', embed, close: async () => {} });

describe('the vectors command', () => {
  it('exits 0 and says what it embedded when every section got a vector', async () => {
    const store = notesWithTwoSections();
    const lines: string[] = [];
    const code = await runVectors(
      store,
      embedder(async () => new Float32Array(384).fill(0.05)),
      (l) => lines.push(l),
      () => {},
    );
    store.close();
    expect(code).toBe(0);
    expect(lines.join('\n')).toMatch(/embedded \d+, left 0/);
  });

  it('exits 1 and names the sections left when the embedder fails', async () => {
    const store = notesWithTwoSections();
    const out: string[] = [];
    const err: string[] = [];
    const code = await runVectors(
      store,
      embedder(async () => {
        throw new Error('model session closed');
      }),
      (l) => out.push(l),
      (l) => err.push(l),
    );
    store.close();
    expect(code).toBe(1);
    expect(err.join('\n')).toContain('1 sections'); // the count left is the inserted part; only the functionality page is listed
  });
});
