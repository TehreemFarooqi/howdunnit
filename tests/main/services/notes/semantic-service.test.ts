import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { syncSectionVectors, type SyncResult } from '../../../../src/main/brain/understand/section-vectors';
import {
  IDLE_MS,
  loadedEmbedder,
  resetSemanticForTests,
  stopSemanticSync,
  warmSemantic,
  type SemanticDeps,
} from '../../../../src/main/services/notes/semantic';
import { holdIndex } from '../../../../src/main/services/notes/semantic-sync';
import { fakeEmbedder } from '../../../helpers/fake-embedder';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

function deps(
  over: Partial<SemanticDeps> = {},
): SemanticDeps & { stores: Store[]; closed: number[]; clock: { now: number } } {
  const stores: Store[] = [];
  const closed: number[] = [];
  const clock = { now: 1_000 };
  const d: SemanticDeps = {
    now: () => clock.now,
    modelDir: () => 'models/x',
    load: vi.fn(async () => fakeEmbedder()),
    indexPath: (id) => `index-${id}`,
    exists: () => true,
    open: () => {
      const s = new Store(':memory:');
      const close = s.close.bind(s);
      s.close = () => {
        closed.push(stores.indexOf(s));
        close();
      };
      stores.push(s);
      return s;
    },
    notesInUse: () => true,
    sync: vi.fn(async () => ({ embedded: 1, left: 0, stopped: false })),
    ...over,
  };
  return Object.assign(d, { stores, closed, clock });
}

beforeEach(() => resetSemanticForTests());
afterEach(() => vi.restoreAllMocks());

describe('the embedder service', () => {
  it('loads once for many calls, and loadedEmbedder is null until it has loaded, without awaiting', async () => {
    const d = deps();
    expect(loadedEmbedder(d)).toBeNull();
    expect(loadedEmbedder(d)).toBeNull();
    expect(d.load).toHaveBeenCalledTimes(1);
    expect(d.load).toHaveBeenCalledWith('models/x');
    await flush();
    expect(loadedEmbedder(d)).not.toBeNull();
    warmSemantic(null, d);
    expect(d.load).toHaveBeenCalledTimes(1);
  });

  it('remembers a failed load, warns once, and puts no text in the warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const d = deps({ load: vi.fn(async () => Promise.reject(new Error('secret C:\\path\\to\\project text'))) });
    loadedEmbedder(d);
    await flush();
    expect(loadedEmbedder(d)).toBeNull();
    warmSemantic('p1', d);
    await flush();
    expect(d.load).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0].join(' '))).not.toMatch(/secret|project text|path/);
  });
});

describe('warmSemantic', () => {
  it('syncs the project with its own store and closes it', async () => {
    const d = deps();
    warmSemantic('p1', d);
    await flush();
    expect(d.sync).toHaveBeenCalledTimes(1);
    expect(d.stores).toHaveLength(1);
    expect(d.closed).toEqual([0]);
  });

  it('does not sync when the project has no index file or its notes are not in use', async () => {
    const none = deps({ exists: () => false });
    warmSemantic('p1', none);
    await flush();
    expect(none.sync).not.toHaveBeenCalled();
    resetSemanticForTests();
    const off = deps({ notesInUse: () => false });
    warmSemantic('p1', off);
    await flush();
    expect(off.sync).not.toHaveBeenCalled();
    expect(off.closed).toEqual([0]);
  });

  it('runs at most one sync per index path at a time', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // It stores something, so the index is not remembered as having nothing to build.
    const d = deps({ sync: vi.fn(async () => (await gate, { embedded: 1, left: 0, stopped: false })) });
    warmSemantic('p1', d);
    warmSemantic('p1', d);
    await flush();
    expect(d.sync).toHaveBeenCalledTimes(1);
    warmSemantic('p2', d); // another index runs on its own
    await flush();
    expect(d.sync).toHaveBeenCalledTimes(2);
    release();
    await flush();
    warmSemantic('p1', d);
    await flush();
    expect(d.sync).toHaveBeenCalledTimes(3);
  });

  it('never throws or rejects, whatever fails', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const d = deps({
      sync: vi.fn(async () => Promise.reject(new Error('x'))),
      indexPath: () => {
        throw new Error('y');
      },
    });
    expect(() => warmSemantic('p1', d)).not.toThrow();
    const e = deps({ sync: vi.fn(async () => Promise.reject(new Error('x'))) });
    resetSemanticForTests();
    expect(() => warmSemantic('p1', e)).not.toThrow();
    await flush();
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(e.closed).toEqual([0]);
  });

  it('with no project only loads the model', async () => {
    const d = deps();
    warmSemantic(null, d);
    await flush();
    expect(d.load).toHaveBeenCalledTimes(1);
    expect(d.sync).not.toHaveBeenCalled();
  });

  it('skips while the build holds the same index, and syncs once the hold ends', async () => {
    const d = deps();
    const release = holdIndex('index-p1');
    warmSemantic('p1', d);
    await flush();
    expect(d.sync).not.toHaveBeenCalled();
    release();
    warmSemantic('p1', d);
    await flush();
    expect(d.sync).toHaveBeenCalledTimes(1);
  });
});

describe('stopping a warm sync', () => {
  it('a stop request ends a running sync at its next batch and the store is closed', async () => {
    const path = 'index-p1';
    const notesStore = new Store(':memory:');
    const tree = new NoteTree(notesStore);
    const base = { links: [], related: [], model: 'm', status: 'ok' };
    tree.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: '## What\nA shop.', ...base });
    for (let i = 0; i < 40; i++)
      tree.attachChild('system', {
        id: `p${String(i).padStart(2, '0')}`,
        kind: 'feature',
        title: `P${i}`,
        text: `## What\nalpha ${i}.`,
        ...base,
      });
    let closed = 0;
    notesStore.close = ((): void => void closed++) as typeof notesStore.close;
    const inner = fakeEmbedder();
    const embedder = {
      ...inner,
      embed: async (t: string, k: 'query' | 'passage') => {
        stopSemanticSync(path); // the first batch is being embedded when the stop is requested
        return inner.embed(t, k);
      },
    };
    let result: SyncResult | null = null;
    const d = deps({
      load: vi.fn(async () => embedder),
      open: () => notesStore,
      sync: async (store, e, shouldStop) => (result = await syncSectionVectors(store, e, { shouldStop })),
    });
    warmSemantic('p1', d);
    await flush();
    expect(result).toEqual({ embedded: 16, left: 24, stopped: true });
    expect(closed).toBe(1);
  });

  it('a request with no sync running does nothing and does not block a later sync', async () => {
    stopSemanticSync('index-p1');
    const seen: boolean[] = [];
    const d = deps({
      sync: vi.fn(async (_s, _e, shouldStop) => (seen.push(shouldStop()), { embedded: 1, left: 0, stopped: false })),
    });
    warmSemantic('p1', d);
    await flush();
    expect(seen).toEqual([false]);
  });

  it('the request is forgotten when the sync ends', async () => {
    const seen: boolean[] = [];
    let first = true;
    const d = deps({
      sync: vi.fn(async (_s, _e, shouldStop) => {
        if (first) {
          first = false;
          stopSemanticSync('index-p1');
        }
        seen.push(shouldStop());
        return { embedded: 1, left: 0, stopped: false };
      }),
    });
    warmSemantic('p1', d);
    await flush();
    warmSemantic('p1', d);
    await flush();
    expect(seen).toEqual([true, false]);
  });
});

describe('a project with nothing to build', () => {
  it('is not opened again within the idle time after a sync that embedded nothing and left nothing', async () => {
    const d = deps({ sync: vi.fn(async () => ({ embedded: 0, left: 0, stopped: false })) });
    warmSemantic('p1', d);
    await flush();
    expect(d.stores).toHaveLength(1);
    d.clock.now += IDLE_MS - 1;
    warmSemantic('p1', d);
    await flush();
    expect(d.stores).toHaveLength(1);
    warmSemantic('p2', d); // another index is not affected
    await flush();
    expect(d.stores).toHaveLength(2);
    d.clock.now += 1;
    warmSemantic('p1', d);
    await flush();
    expect(d.stores).toHaveLength(3);
  });

  it('is also not opened again after notes that are not in use', async () => {
    const d = deps({ notesInUse: () => false });
    warmSemantic('p1', d);
    await flush();
    warmSemantic('p1', d);
    await flush();
    expect(d.stores).toHaveLength(1);
  });

  it('is tried again at once after a sync that stored something or left something', async () => {
    let n = 0;
    const results: SyncResult[] = [
      { embedded: 3, left: 0, stopped: false },
      { embedded: 0, left: 4, stopped: false },
      { embedded: 0, left: 0, stopped: false },
    ];
    const d = deps({ sync: vi.fn(async () => results[n++]) });
    for (let i = 0; i < 3; i++) {
      warmSemantic('p1', d);
      await flush();
    }
    expect(d.stores).toHaveLength(3);
  });

  it('waits IDLE_MS after a failed sync, and warns once per index path without a path or text', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const d = deps({ sync: vi.fn(async () => ({ embedded: 0, left: 4, stopped: false, failed: true as const })) });
    warmSemantic('p1', d);
    await flush();
    warmSemantic('p1', d);
    await flush();
    expect(d.stores).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0].join(' '))).not.toMatch(/index-p1|path|[\\/]/);
    d.clock.now += IDLE_MS;
    warmSemantic('p1', d);
    await flush();
    expect(d.stores).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1); // the same path is not reported again
    warmSemantic('p2', d); // another index is reported on its own
    await flush();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('does not idle-mark a sync that was stopped', async () => {
    const d = deps({ sync: vi.fn(async () => ({ embedded: 2, left: 5, stopped: true })) });
    warmSemantic('p1', d);
    await flush();
    warmSemantic('p1', d);
    await flush();
    expect(d.stores).toHaveLength(2);
  });

  it('is opened again at once after a build held and released the index', async () => {
    const d = deps({ sync: vi.fn(async () => ({ embedded: 0, left: 0, stopped: false })) });
    warmSemantic('p1', d);
    await flush();
    warmSemantic('p1', d);
    await flush();
    expect(d.stores).toHaveLength(1);
    holdIndex('index-p1')();
    warmSemantic('p1', d);
    await flush();
    expect(d.stores).toHaveLength(2);
  });
});
