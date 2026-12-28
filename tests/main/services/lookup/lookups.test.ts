import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { givenEvidence } from '../../../../src/main/brain/answer/given';
import { EMBED_DIM, EMBED_MODEL, type Embedder } from '../../../../src/main/brain/embed/embedder';
import { Store, textHash } from '../../../../src/main/brain/index/store';
import { pieceText } from '../../../../src/main/brain/model/piece';
import { Lookup } from '../../../../src/main/brain/lookup/lookup';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { AUTO_RELEVANCE_MIN_COS, Lookups } from '../../../../src/main/services/lookup/lookups';
import { tempDir } from '../../../helpers/temp';
import { turns } from '../../../helpers/turns';

let dir: string;
const open: Store[] = [];
beforeEach(() => {
  dir = tempDir('lookups-');
});
afterEach(() => {
  for (const s of open.splice(0)) s.close();
  vi.restoreAllMocks();
});

function write(store: Store, rel: string, text: string): void {
  store.fileTable.replaceFileIndex({
    path: `/p/${rel}`,
    rel,
    lang: 'typescript',
    role: 'code',
    method: 'tree-sitter',
    lines: 10,
    pathTokens: rel,
    symbolTokens: '',
    symbols: [],
    imports: [],
    pieces: [{ ord: 0, l0: 1, l1: 10, kind: 'code', names: [], scope: '', text }],
  });
}

/** An index of a prepared project on disk, and a store open on it as an Ask has one. */
function index(name: string, text: string, o: { consent?: boolean } = {}): { path: string; store: Store } {
  const path = join(dir, `${name}.db`);
  const store = new Store(path);
  open.push(store);
  write(store, `${name}.ts`, text);
  new NoteTree(store).put({
    id: 'system',
    kind: 'system',
    parent: null,
    title: 'Overview',
    text: 'A service.',
    links: [],
    related: [],
    status: 'ok',
    model: 'm',
  });
  store.meta.set('notes-consent', JSON.stringify({ on: o.consent !== false, history: true }));
  return { path, store };
}

const none = () => new Lookups();
/** As an Ask does it: wait until the project is held, ask, and let go. */
const find = async (
  lookups: Lookups,
  at: { path: string; store: Store },
  question: string,
  o: { turns?: string[]; ms?: number; signal?: AbortSignal; embedder?: Embedder } = {},
) => {
  const release = await lookups.ready(at.path, o.signal);
  try {
    return await lookups.find(
      at.path,
      at.store,
      { question, turns: o.turns },
      { embedder: o.embedder ?? null, ms: o.ms ?? 50, signal: o.signal },
    );
  } finally {
    release();
  }
};
const rels = async (found: ReturnType<typeof find>) => (await found)?.hits.map((h) => h.rel);

describe('the lookups held in memory', () => {
  it('holds what was written after a load that was still running when the reload was asked', async () => {
    const at = index('a', 'alpha');
    const lookups = none();
    const first = lookups.warm(at.path, 'active');
    write(at.store, 'late.ts', 'omega');
    await lookups.reload(at.path);
    await first;
    const load = vi.spyOn(Lookup, 'load');
    expect(await rels(find(lookups, at, 'omega'))).toContain('late.ts');
    expect(load).not.toHaveBeenCalled();
  });

  it('loads on the first question and answers from the project asked about, never another', async () => {
    const lookups = none();
    const post = index('post', 'send by zeppelin');
    const port = index('port', 'moor the zeppelin');
    expect(await rels(find(lookups, post, 'zeppelin'))).toEqual(['post.ts']);
    expect(await rels(find(lookups, port, 'zeppelin'))).toEqual(['port.ts']);
    expect(await rels(find(lookups, post, 'zeppelin'))).toEqual(['post.ts']);
  });

  it('loads nothing without the agreement, and drops what it held when the agreement is gone', async () => {
    const lookups = none();
    const at = index('post', 'send by zeppelin', { consent: false });
    await lookups.warm(at.path, 'active');
    expect(lookups.holds(at.path)).toBe(false);
    expect(await find(lookups, at, 'zeppelin')).toBeNull();

    at.store.meta.set('notes-consent', JSON.stringify({ on: true, history: true }));
    await lookups.warm(at.path, 'active');
    expect(lookups.holds(at.path)).toBe(true);
    at.store.meta.set('notes-consent', JSON.stringify({ on: false }));
    await lookups.warm(at.path, 'active');
    expect(lookups.holds(at.path)).toBe(false);
  });

  it('answers at once from what it holds when the index moved on, and from the new one when that is ready', async () => {
    const lookups = none();
    const at = index('post', 'send by zeppelin');
    await lookups.warm(at.path, 'active');
    write(at.store, 'drone.ts', 'send by drone');
    expect(await rels(find(lookups, at, 'drone'))).not.toContain('drone.ts');
    await vi.waitFor(async () => expect(await rels(find(lookups, at, 'drone'))).toContain('drone.ts'));
  });

  it('holds the active project and the meeting’s, and no third', async () => {
    const lookups = none();
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((n) => index(n, 'zeppelin'));
    await lookups.warm(a.path, 'active');
    await lookups.warm(b.path, 'meeting');
    expect([lookups.holds(a.path), lookups.holds(b.path)]).toEqual([true, true]);
    await lookups.warm(c.path, 'active');
    expect([lookups.holds(a.path), lookups.holds(b.path), lookups.holds(c.path)]).toEqual([false, true, true]);
    await find(lookups, b, 'zeppelin');
    // A question of the meeting's project leaves the active one as it is.
    expect(lookups.holds(c.path)).toBe(true);
    await find(lookups, d, 'zeppelin');
    expect([lookups.holds(b.path), lookups.holds(c.path), lookups.holds(d.path)]).toEqual([true, false, true]);
  });

  it('lets the meeting’s project go when the meeting ends, unless it is the active one or a question waits', async () => {
    const lookups = none();
    const [a, b] = ['a', 'b'].map((n) => index(n, 'zeppelin'));
    await lookups.warm(a.path, 'meeting');
    await lookups.warm(b.path, 'active');
    lookups.endMeeting();
    expect([lookups.holds(a.path), lookups.holds(b.path)]).toEqual([false, true]);

    await lookups.warm(b.path, 'meeting');
    lookups.endMeeting();
    expect(lookups.holds(b.path)).toBe(true);

    await lookups.warm(a.path, 'meeting');
    const release = await lookups.ready(a.path);
    lookups.endMeeting();
    expect(lookups.holds(a.path)).toBe(true);
    release();
    expect([lookups.holds(a.path), lookups.holds(b.path)]).toEqual([false, true]);
  });

  it('gives nothing to a question waiting for a project that is dropped, and lets its file go', async () => {
    const lookups = none();
    const at = index('post', 'send by zeppelin');
    const waiting = find(lookups, at, 'zeppelin');
    lookups.drop(at.path);
    expect(await waiting).toBeNull();
    expect(lookups.holds(at.path)).toBe(false);
    open.splice(open.indexOf(at.store), 1);
    at.store.close();
    expect(() => rmSync(at.path)).not.toThrow();
  });

  it('finishes the load for a question that waits when another project becomes the active one', async () => {
    const lookups = none();
    const post = index('post', 'send by zeppelin');
    const port = index('port', 'moor the zeppelin');
    const waiting = lookups.ready(post.path);
    const other = lookups.warm(port.path, 'active');
    const release = await waiting;
    await other;
    const found = await lookups.find(post.path, post.store, { question: 'zeppelin' }, { embedder: null, ms: 10 });
    expect(found?.hits.map((h) => h.rel)).toEqual(['post.ts']);
    release();
    expect([lookups.holds(post.path), lookups.holds(port.path)]).toEqual([false, true]);
  });

  it('ends the wait when the project is dropped, and says nothing about the load that was stopped', async () => {
    const lookups = none();
    const at = index('post', 'send by zeppelin');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Lookup, 'load').mockImplementation(
      (_, o) =>
        new Promise((_, reject) =>
          o!.signal!.addEventListener('abort', () => reject(new Error('torn')), { once: true }),
        ),
    );
    const waiting = lookups.ready(at.path);
    lookups.drop(at.path);
    (await waiting)();
    expect(lookups.holds(at.path)).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it('ends the wait of a stopped question while the load still runs', async () => {
    const lookups = none();
    const at = index('post', 'send by zeppelin');
    vi.spyOn(Lookup, 'load').mockImplementation(
      (_, o) =>
        new Promise((_, reject) =>
          o!.signal!.addEventListener('abort', () => reject(new Error('torn')), { once: true }),
        ),
    );
    const stop = new AbortController();
    const waiting = lookups.ready(at.path, stop.signal);
    stop.abort();
    (await waiting)();
    expect(lookups.holds(at.path)).toBe(false);
    lookups.drop(at.path);
  }, 2_000);

  it('keeps the question’s own vector when that of the talk is late', async () => {
    const lookups = none();
    const at = index('post', 'send by zeppelin');
    const own = new Float32Array(384).fill(0.05);
    const embedder = {
      model: 'm',
      embed: (text: string) => (text === 'zeppelin' ? Promise.resolve(own) : new Promise<Float32Array>(() => {})),
    } as unknown as Embedder;
    const asked = vi.spyOn(Lookup.prototype, 'findInTurns');
    await find(lookups, at, 'zeppelin', { turns: ['You: and the post'], ms: 20, embedder });
    expect(asked.mock.calls[0][0].vector).toBe(own);
    expect(asked.mock.calls[0][0].talk?.vector).toBeNull();
  });

  it('ends the wait when the question is stopped', async () => {
    const lookups = none();
    const at = index('post', 'send by zeppelin');
    const stop = new AbortController();
    const waiting = find(lookups, at, 'zeppelin', { signal: stop.signal });
    stop.abort();
    expect(await waiting).toBeNull();
  });

  it('gives nothing, and logs no path, when a project cannot be loaded', async () => {
    const lookups = none();
    const path = join(dir, 'broken.db');
    writeFileSync(path, 'not a database');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await lookups.warm(path, 'active');
    expect(lookups.holds(path)).toBe(false);
    expect(warn).toHaveBeenCalled();
    for (const args of warn.mock.calls) expect(args.join(' ')).not.toContain(dir);
  });

  it('does not make an index file for a project that has none', async () => {
    const lookups = none();
    const path = join(dir, 'gone.db');
    await lookups.warm(path, 'active');
    expect(existsSync(path)).toBe(false);
  });

  it('looks up what was said before, without the speakers’ labels', async () => {
    const lookups = none();
    const at = index('post', 'send by zeppelin');
    write(at.store, 'others.ts', 'const shelf = 1;');
    expect(await rels(find(lookups, at, 'what about it', { turns: ['Others: the zeppelin'] }))).toEqual(['post.ts']);
  });

  it('asks the loaded embedder for the question and for the talk, and waits no longer than its limit', async () => {
    const asked: string[] = [];
    const embedder = {
      model: 'm',
      embed: (text: string) => {
        asked.push(text);
        return new Promise<Float32Array>(() => {});
      },
    } as unknown as Embedder;
    const lookups = none();
    const at = index('post', 'send by zeppelin');
    expect(await rels(find(lookups, at, 'zeppelin', { turns: ['You: and the post'], ms: 10, embedder }))).toEqual([
      'post.ts',
    ]);
    expect(asked).toEqual(['zeppelin', 'and the post']);
  });

  it('drops the old lookup when loading it again fails, so that the next question waits for a load', async () => {
    const lookups = none();
    const at = index('post', 'send by zeppelin');
    await lookups.warm(at.path, 'active');
    write(at.store, 'drone.ts', 'send by drone');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const load = vi.spyOn(Lookup, 'load').mockRejectedValueOnce(new Error('torn'));
    await lookups.warm(at.path, 'active');
    expect(lookups.holds(at.path)).toBe(false);
    expect(await rels(find(lookups, at, 'drone'))).toContain('drone.ts');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('gives nothing when the agreement or the project goes while it waits for the vectors', async () => {
    const takes: Array<(lookups: Lookups, at: { path: string; store: Store }) => void> = [
      (_, at) => at.store.meta.set('notes-consent', JSON.stringify({ on: false })),
      (lookups, at) => lookups.drop(at.path),
    ];
    for (const [i, take] of takes.entries()) {
      const lookups = none();
      const at = index(`post${i}`, 'send by zeppelin');
      await lookups.warm(at.path, 'active');
      const embedder = {
        model: 'm',
        embed: async () => {
          take(lookups, at);
          return new Float32Array(384);
        },
      } as unknown as Embedder;
      expect(await find(lookups, at, 'zeppelin', { embedder })).toBeNull();
      expect(lookups.holds(at.path)).toBe(false);
    }
  });
});

describe('a question put together on a large project', () => {
  it('gives the loop back between its parts, and gives nothing when the agreement goes in between', async () => {
    const lookups = none();
    const at = index('post', 'send by zeppelin');
    await lookups.warm(at.path, 'active');
    let found: Awaited<ReturnType<typeof find>> | undefined;
    const ask = async (): Promise<void> => {
      found = await find(lookups, at, 'zeppelin');
    };
    expect(await turns(ask)).toBeGreaterThan(0);
    expect(found?.hits.map((h) => h.rel)).toEqual(['post.ts']);

    setImmediate(() => at.store.meta.set('notes-consent', JSON.stringify({ on: false })));
    await turns(ask);
    expect(found).toBeNull();
    expect(lookups.holds(at.path)).toBe(false);
  });
});

describe('from the loaded lookup to the documents of a question', () => {
  const overview = (files: string): string =>
    `# The whole system\n\nThe post is carried by zeppelin.\n\n# The parts\n\n### Posting\nFiles: ${files}\n`;
  const writeOverview = (store: Store, text: string, at: number): void =>
    new NoteTree(store).put(
      {
        id: 'system',
        kind: 'system',
        parent: null,
        title: 'Overview',
        text,
        links: [],
        related: [],
        status: 'ok',
        model: 'm',
      },
      at,
    );

  it('cites no file an index run deleted, keeps the overview for the next question and makes it anew after a catch-up', async () => {
    const at = index('post', 'the zeppelin carries the post');
    write(at.store, 'mooring.ts', 'the zeppelin is moored');
    writeOverview(at.store, overview('post.ts, mooring.ts'), 1_000);
    const lookups = none();
    await lookups.warm(at.path, 'active');
    const asked = vi.spyOn(at.store.lookup, 'holds');
    /** The files under the overview's block for the part, as a question gets them. */
    const cited = async (): Promise<string[] | undefined> => {
      const found = await find(lookups, at, 'how does the zeppelin carry the post?');
      const { documents, references } = givenEvidence(at.store, {
        projectDir: '/p/harbour',
        found,
        history: { documents: [], references: {}, totalChars: 0 },
      });
      const ref = references[documents[0].blocks[1].id];
      return ref.kind === 'note' ? ref.files : undefined;
    };

    expect(await cited()).toEqual(['post.ts', 'mooring.ts']);
    // Kept with the loaded project: nothing is asked of the index about it again.
    expect(asked).not.toHaveBeenCalled();

    at.store.fileTable.deleteFileIndex('/p/mooring.ts');
    expect(await cited()).toEqual(['post.ts']);

    // A catch-up writes the overview again and has the project loaded again.
    write(at.store, 'hangar.ts', 'the zeppelin rests in the hangar');
    writeOverview(at.store, overview('post.ts, hangar.ts'), 2_000);
    await lookups.reload(at.path);
    asked.mockClear();
    expect(await cited()).toEqual(['post.ts', 'hangar.ts']);
    expect(asked).not.toHaveBeenCalled();
  });
});

describe('auto-question relevance check and query vector cache', () => {
  const unit = (axis: number): Float32Array => {
    const v = new Float32Array(EMBED_DIM);
    v[axis] = 1;
    return v;
  };
  const fakeEmbedder = (map: Record<string, Float32Array>): { embedder: Embedder; spy: ReturnType<typeof vi.fn> } => {
    const spy = vi.fn(async (text: string) => map[text] ?? unit(9));
    return { embedder: { model: EMBED_MODEL, embed: spy, close: async () => {} }, spy };
  };

  it('fails open when the project or embedder is not loaded or the index has no vectors', async () => {
    const lookups = none();
    const at = index('post', 'the zeppelin carries the post');
    // Not loaded yet: fail open.
    expect(await lookups.checkAutoRelevance(at.path, 'anything', { embedder: null, ms: 50 })).toEqual({
      relevant: true,
      vector: null,
    });
    // Loaded, but no vectors in index: fail open.
    await lookups.warm(at.path, 'meeting');
    const { embedder } = fakeEmbedder({ anything: unit(0) });
    expect(await lookups.checkAutoRelevance(at.path, 'anything', { embedder, ms: 50 })).toEqual({
      relevant: true,
      vector: unit(0),
    });
  });

  it('accepts matching questions, rejects unrelated ones, and reuses the cached query vector in find', async () => {
    const lookups = none();
    const at = index('post', 'the zeppelin carries the post');
    // Attach a vector to the one piece's hash.
    const piece = at.store.pieces.ofFile('post.ts')[0];
    at.store.textVectors.put(EMBED_MODEL, [{ hash: textHash(pieceText('post.ts', piece)), vec: unit(0) }]);
    await lookups.warm(at.path, 'meeting');

    const near = new Float32Array(EMBED_DIM);
    near[0] = AUTO_RELEVANCE_MIN_COS + 0.1;
    near[1] = Math.sqrt(1 - near[0] * near[0]);
    const far = unit(2);
    const { embedder, spy } = fakeEmbedder({
      'how does the zeppelin work?': near,
      'what is for lunch?': far,
    });

    const ok = await lookups.checkAutoRelevance(at.path, 'how does the zeppelin work?', { embedder, ms: 50 });
    expect(ok.relevant).toBe(true);
    expect(ok.vector).toEqual(near);
    expect(spy).toHaveBeenCalledTimes(1);

    // The immediately following find() for the same question reuses the cached vector without calling embedder again.
    await find(lookups, at, 'how does the zeppelin work?', { embedder });
    expect(spy).toHaveBeenCalledTimes(1);

    const off = await lookups.checkAutoRelevance(at.path, 'what is for lunch?', { embedder, ms: 50 });
    expect(off.relevant).toBe(false);

    // Ending the meeting clears the cached query vectors.
    lookups.endMeeting();
    await lookups.warm(at.path, 'active');
    await find(lookups, at, 'how does the zeppelin work?', { embedder });
    expect(spy).toHaveBeenCalledTimes(3);
  });
});
