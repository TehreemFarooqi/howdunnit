import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Embedder } from '../../../../src/main/brain/embed/embedder';
import { Store } from '../../../../src/main/brain/index/store';
import type { Topic } from '../../../../src/main/brain/model/topic';
import { syncSectionVectors } from '../../../../src/main/brain/understand/section-vectors';
import { topicHits } from '../../../../src/main/brain/understand/topic-search';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import {
  MEANING_MS,
  topicSearchForProject,
  type TopicSearchDeps,
} from '../../../../src/main/services/meeting/conversation-search';
import { fakeEmbedder } from '../../../helpers/fake-embedder';
import { tempDir } from '../../../helpers/temp';

vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false },
  safeStorage: {},
  dialog: {},
  shell: {},
  ipcMain: { handle: vi.fn() },
  BrowserWindow: class {},
}));

let withVectors: string;
let withoutVectors: string;
let emptyNotes: string;

function makeNotes(path: string): Store {
  const store = new Store(path);
  const tree = new NoteTree(store);
  const base = { links: [], related: [], model: 'm', status: 'ok' };
  tree.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: '## What\nA shop.', ...base });
  tree.attachChild('system', {
    id: 'a',
    kind: 'feature',
    title: 'Invoices',
    text: '## What\nInvoices are posted. alpha',
    ...base,
  });
  tree.attachChild('system', {
    id: 'b',
    kind: 'feature',
    title: 'Shipping',
    text: '## What\nParcels leave the warehouse. beta',
    ...base,
  });
  const topics: Topic[] = ['a', 'b'].map((id) => ({
    id,
    kind: 'functionality',
    parent: null,
    title: id,
    summary: '',
    importance: 3,
    aliases: [],
    depth: 1,
    status: 'written',
    updatedAt: 0,
  }));
  store.topics.replaceMap(topics, [], []);
  return store;
}

beforeAll(async () => {
  const dir = tempDir('conv-meaning-');
  withVectors = join(dir, 'with.db');
  withoutVectors = join(dir, 'without.db');
  emptyNotes = join(dir, 'empty.db');
  new Store(emptyNotes).close();
  const s = makeNotes(withVectors);
  await syncSectionVectors(s, fakeEmbedder());
  s.close();
  makeNotes(withoutVectors).close();
});
afterEach(() => vi.useRealTimers());

function setup(path: string, embedder: Embedder | null, over: Partial<TopicSearchDeps> = {}) {
  const closes = { opened: 0, closed: 0 };
  const warm = vi.fn();
  const deps: TopicSearchDeps = {
    indexPath: () => path,
    exists: () => true,
    open: (p) => {
      const s = new Store(p);
      const close = s.close.bind(s);
      closes.opened++;
      s.close = () => {
        closes.closed++;
        close();
      };
      return s;
    },
    embedder: () => embedder,
    warm,
    ...over,
  };
  return { deps, closes, warm };
}

describe('the tracker search with matching by meaning', () => {
  it('without a loaded embedder it is the synchronous keyword result', () => {
    const { deps, closes } = setup(withVectors, null);
    const r = topicSearchForProject('p', 'invoices posted', deps);
    expect(Array.isArray(r)).toBe(true);
    const store = new Store(withVectors);
    expect(r).toEqual(topicHits(store, 'invoices posted'));
    store.close();
    expect(closes.opened).toBe(closes.closed);
  });

  it('with an embedder and complete vectors it returns the fused result later', async () => {
    const { deps, closes, warm } = setup(withVectors, fakeEmbedder());
    const r = topicSearchForProject('p', 'zzzz beta qqqq', deps);
    expect(r).toBeInstanceOf(Promise);
    // the keywords miss; the meaning (marker 'beta') finds Shipping
    expect(await r).toEqual([{ id: 'b', title: 'Shipping' }]);
    expect(warm).not.toHaveBeenCalled();
    expect(closes.opened).toBe(1);
    expect(closes.closed).toBe(1);
  });

  it('with incomplete vectors it returns the keyword hits and asks for the vectors to be built', async () => {
    const { deps, closes, warm } = setup(withoutVectors, fakeEmbedder());
    const r = await topicSearchForProject('p', 'invoices posted', deps);
    const store = new Store(withoutVectors);
    expect(r).toEqual(topicHits(store, 'invoices posted'));
    store.close();
    expect(warm).toHaveBeenCalledWith('p');
    expect(closes.opened).toBe(closes.closed);
  });

  it('does not ask for vectors when the index has no notes sections to embed', async () => {
    const { deps, warm } = setup(emptyNotes, fakeEmbedder());
    expect(await topicSearchForProject('p', 'invoices posted', deps)).toEqual([]);
    expect(warm).not.toHaveBeenCalled();
  });

  it('falls back to the keyword hits after 500 ms when the embedding never answers, and closes the store', async () => {
    vi.useFakeTimers();
    const stuck: Embedder = {
      model: 'fake-model',
      embed: () => new Promise(() => undefined),
      close: async () => undefined,
    };
    const { deps, closes } = setup(withVectors, stuck);
    const p = topicSearchForProject('p', 'invoices posted', deps);
    await vi.advanceTimersByTimeAsync(MEANING_MS - 1);
    let settled = false;
    void Promise.resolve(p).then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    const hits = await p;
    const store = new Store(withVectors);
    expect(hits).toEqual(topicHits(store, 'invoices posted'));
    store.close();
    expect(closes.opened).toBe(closes.closed);
  });

  it('a late embedding after the time-out is harmless', async () => {
    vi.useFakeTimers();
    let release!: (v: Float32Array) => void;
    const slow: Embedder = {
      model: 'fake-model',
      embed: () => new Promise<Float32Array>((r) => (release = r)),
      close: async () => undefined,
    };
    const { deps, closes } = setup(withVectors, slow);
    const p = topicSearchForProject('p', 'invoices posted', deps);
    await vi.advanceTimersByTimeAsync(MEANING_MS + 1);
    await p;
    release(new Float32Array(384));
    await vi.advanceTimersByTimeAsync(10);
    expect(closes.opened).toBe(closes.closed);
  });

  it('gives [] when the store cannot be opened or the embedder fails inside the search', async () => {
    const boom = setup(withVectors, fakeEmbedder(), {
      open: () => {
        throw new Error('nope');
      },
    });
    expect(await topicSearchForProject('p', 'invoices', boom.deps)).toEqual([]);
    const failing = setup(withVectors, fakeEmbedder({ fail: true }));
    // an embedding that fails is "no meaning": the keyword hits remain
    const store = new Store(withVectors);
    expect(await topicSearchForProject('p', 'invoices posted', failing.deps)).toEqual(
      topicHits(store, 'invoices posted'),
    );
    store.close();
    expect(failing.closes.opened).toBe(failing.closes.closed);
  });

  it('never rejects, even when asking for the embedder throws', () => {
    const { deps } = setup(withVectors, null, {
      embedder: () => {
        throw new Error('x');
      },
    });
    expect(Array.isArray(topicSearchForProject('p', 'invoices', deps))).toBe(true);
  });
});
