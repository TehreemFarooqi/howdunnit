import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { pageNotes, savePageRun } from '../../../../src/main/brain/understand/page-run';
import { NoteTree } from '../../../../src/main/brain/understand/tree';

const measures = { markup: 0, readingSentences: 0, identifiers: 0, chars: 1, overTarget: false };
const base = { ms: 1, steps: 1, codeBlocks: 0, unresolvedSources: 0, measures };

let store: Store;
beforeEach(() => {
  store = new Store(':memory:');
  store.topics.replaceMap(
    [
      {
        id: 'queue',
        kind: 'functionality',
        parent: null,
        title: 'Queue',
        summary: 's',
        importance: 3,
        aliases: [],
        depth: 1,
        status: 'written',
        updatedAt: 0,
      },
    ],
    [{ topicId: 'queue', rel: 'src/queue.ts', role: 'entry' }],
    [],
  );
});
afterEach(() => store.close());

describe('the notes a page was written from are kept with the page', () => {
  it('keeps the rendered notes of a traced page, so a wrong page can be traced back to its notes or its writing', () => {
    savePageRun(store, 'queue', {
      ...base,
      trace: {
        notes: 1,
        runs: 1,
        steps: 3,
        singleRun: false,
        text: '1. Retry (src/queue.ts:1-9)\nA 401 retries twice.',
      },
    });
    expect(pageNotes(store, 'queue')).toBe('1. Retry (src/queue.ts:1-9)\nA 401 retries twice.');
  });

  it('drops old notes when the page is written again without notes', () => {
    savePageRun(store, 'queue', { ...base, trace: { notes: 1, runs: 1, steps: 3, singleRun: false, text: 'old' } });
    savePageRun(store, 'queue', base);
    expect(pageNotes(store, 'queue')).toBeNull();
  });

  it('removes the notes with the page and with all the notes', () => {
    const tree = new NoteTree(store);
    tree.put(
      {
        id: 'queue',
        kind: 'feature',
        parent: null,
        title: 'Queue',
        text: 'A page.',
        links: [{ path: 'src/queue.ts', start: 1, end: 3, section: '' }],
        related: [],
        status: 'ok',
        model: 'm',
        history: [],
      },
      1_000,
    );
    savePageRun(store, 'queue', { ...base, trace: { notes: 1, runs: 1, steps: 3, singleRun: false, text: 'n' } });
    tree.remove('queue');
    expect(pageNotes(store, 'queue')).toBeNull();
    savePageRun(store, 'queue', { ...base, trace: { notes: 1, runs: 1, steps: 3, singleRun: false, text: 'n' } });
    tree.clear();
    expect(pageNotes(store, 'queue')).toBeNull();
  });
});
