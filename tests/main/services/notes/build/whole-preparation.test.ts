import { afterEach, describe, expect, it, vi } from 'vitest';
import { updateLineHistory } from '../../../../../src/main/brain/index/line-history';
import { textHash, type Store } from '../../../../../src/main/brain/index/store';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import { buildNotes } from '../../../../../src/main/services/notes/build/orchestrator';
import { errorText } from '../../../../../src/main/services/notes/build/messages';
import { CHAPTERS } from '../../../../../src/main/services/notes/build/stage-guide';
import { systemPagePending } from '../../../../../src/main/services/notes/build/stored-notes';
import type { BuildProgress, NotesBuildDeps } from '../../../../../src/main/services/notes/build/types';
import { lookups } from '../../../../../src/main/services/lookup/lookups';
import {
  codeStore,
  guideAgent,
  chaptersText,
  giveCode,
  PARTS,
  type GuideScript,
} from '../../../../helpers/guide-agent';
import { outOfDate } from '../../../../helpers/changed';
import { seed, seedMany } from '../../../../helpers/decision-mining';
import { fakeEmbedder } from '../../../../helpers/fake-embedder';
import { buildDeps, FILES } from '../../../../helpers/staged-agent';

vi.mock('../../../../../src/main/brain/index/line-history', () => ({
  updateLineHistory: vi.fn(async () => {}),
}));

const stores: Store[] = [];
const made = (): Store => {
  const store = codeStore();
  stores.push(store);
  return store;
};
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  vi.mocked(updateLineHistory).mockReset();
  vi.restoreAllMocks();
});

const PRODUCT = FILES.filter((f) => !f.startsWith('tests/'));
const TITLES = PARTS.map((p) => p.title);
const refused = (status: number) => Object.assign(new Error('refused'), { statusCode: status });
const lacking = (store: Store): number =>
  store.textVectors.missing('fake-model', [
    ...store.pieces.all().flatMap((p) => (p.kind === 'test' ? [] : [p.hash])),
    ...store.entries.all().flatMap((e) => [e.says, ...e.asks].map(textHash)),
  ]).length;

async function prepare(store: Store, script: GuideScript = {}, over: Partial<NotesBuildDeps> = {}) {
  const agent = guideAgent(script);
  const progress: BuildProgress[] = [];
  const out = await buildNotes(
    buildDeps(store, {
      run: agent.run,
      onProgress: (p) => progress.push(structuredClone(p)),
      embedder: async () => fakeEmbedder(),
      ...over,
    }),
  );
  return { out, agent, progress, rows: progress.at(-1)?.rows ?? [] };
}

/** A promise and what settles it. */
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

describe('a whole preparation', () => {
  it('writes the guide and goes through every file, and is ready with all of it', async () => {
    const store = made();
    const reload = vi.spyOn(lookups, 'reload');
    const { out, agent, progress, rows } = await prepare(store);
    expect(out.reason).toBe('finished');
    expect([...agent.kinds()].sort()).toEqual(['chapters', 'files', 'opening', 'parts', 'parts']);
    expect(agent.of('parts').flatMap((c) => c.titles)).toEqual(TITLES);
    const tree = new NoteTree(store);
    for (const id of ['system', 'settings', ...TITLES.map((t) => t.toLowerCase())]) expect(tree.node(id)).toBeDefined();
    expect([...store.entries.fileHashes().keys()].sort()).toEqual([...PRODUCT].sort());
    expect(lacking(store)).toBe(0);
    expect(systemPagePending(store)).toBe(false);
    expect(rows.map((r) => [r.name, r.state])).toEqual([
      ['map', 'done'],
      ['decisions', 'done'],
      ['pages', 'done'],
      ['files', 'done'],
    ]);
    expect(progress.at(-1)!.refresh).toBeUndefined();
    expect(rows.find((r) => r.name === 'pages')).toMatchObject({ done: 6, total: 6 });
    expect(rows.find((r) => r.name === 'files')).toMatchObject({ done: PRODUCT.length, total: PRODUCT.length });
    expect(progress.at(-1)!.ready).toBe(true);
    expect(out.stages.map((s) => s.name)).toEqual(['map', 'pages', 'files']);
    expect(reload).toHaveBeenCalledWith(store.path);
    expect(updateLineHistory).toHaveBeenCalledOnce();
    // Nothing is left to ask a second time.
    const again = await prepare(store);
    expect(again.agent.calls).toEqual([]);
    expect(again.out.reason).toBe('nothing-to-do');
  });

  it('lets go of the vectors of texts that are no longer there, and of no other', async () => {
    const store = made();
    store.textVectors.put('fake-model', [{ hash: 'of-a-text-that-went', vec: new Float32Array([1]) }]);
    const { out } = await prepare(store);
    expect(out.reason).toBe('finished');
    expect(store.textVectors.missing('fake-model', ['of-a-text-that-went'])).toHaveLength(1);
    expect(lacking(store)).toBe(0);
  });

  it.each(['opening', 'parts', 'files', 'refresh'])(
    'stops after three tries of a call whose reply breaks off after it began: %s',
    async (kind) => {
      const sent = new Map<string, number>();
      const store = made();
      // Only a guide that is there has paragraphs to write again.
      if (kind === 'refresh') {
        await prepare(store);
        outOfDate(store, 'queue');
        giveCode(store, 'src/queue.ts', 1);
      }
      const { out } = await prepare(store, {
        reply: (c) => {
          if (c.kind !== kind) return undefined;
          sent.set(c.message, (sent.get(c.message) ?? 0) + 1);
          c.opts.onReply?.();
          throw Object.assign(new Error('terminated'), { code: 'UND_ERR_SOCKET' });
        },
      });
      expect(out).toMatchObject({ reason: 'error', message: expect.stringContaining('could not be reached') });
      expect(Math.max(...sent.values())).toBe(3);
    },
  );

  it('goes on waiting for a provider whose reply never began', async () => {
    let tries = 0;
    const { out } = await prepare(made(), {
      reply: (c) => {
        if (c.kind !== 'parts' || ++tries > 8) return undefined;
        throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
      },
    });
    expect(out.reason).toBe('finished');
  });

  it('goes through the files from the start, beside the opening', async () => {
    const store = made();
    const files = gate();
    const { out, agent } = await prepare(store, {
      onCall: (c) => {
        if (c.kind === 'files') files.open();
        if (c.kind === 'opening') return files.wait;
      },
    });
    expect(out.reason).toBe('finished');
    expect(agent.of('opening')).toHaveLength(1);
  });

  it('is not ready before the files have ended', async () => {
    const store = made();
    const files = gate();
    const progress: BuildProgress[] = [];
    const running = prepare(
      store,
      { onCall: (c) => (c.kind === 'files' ? files.wait : undefined) },
      { onProgress: (p) => progress.push(structuredClone(p)) },
    );
    await vi.waitFor(() => expect(store.notes.get('settings')).toBeDefined());
    await vi.waitFor(() => expect(progress.at(-1)!.rows.find((r) => r.name === 'pages')!.state).toBe('done'));
    expect(progress.some((p) => p.ready)).toBe(false);
    files.open();
    await running;
    expect(progress.at(-1)!.ready).toBe(true);
  });

  it.each([
    ['the sentences about the files', (kind: string) => kind === 'files'],
    ['the guide', (kind: string) => kind !== 'files'],
  ])(
    'keeps the other side’s work when the provider refuses %s, and asks only for the rest',
    async (_name, isRefused) => {
      const store = made();
      const first = await prepare(store, {
        reply: (c) => {
          if (isRefused(c.kind)) throw refused(401);
          return undefined;
        },
      });
      expect(first.out.reason).toBe('error');
      expect(first.out.message).toMatch(/key/i);
      expect(first.progress.some((p) => p.ready)).toBe(false);
      const done = first.agent.kinds().filter((k) => !isRefused(k));
      expect(done.length).toBeGreaterThan(0);
      const next = await prepare(store);
      expect(next.out.reason).toBe('finished');
      expect(next.agent.kinds().filter((k) => !isRefused(k))).toEqual([]);
      expect(next.agent.calls.length).toBeGreaterThan(0);
    },
  );

  it('leaves out a file nothing readable came back about, is final without it, and does not ask again', async () => {
    const store = made();
    const first = await prepare(store, { reply: (c) => (c.files.includes(PRODUCT[0]) ? 'no rows | here' : undefined) });
    expect(first.out.reason).toBe('finished');
    expect(store.entries.leftOutCount()).toBe(1);
    expect(systemPagePending(store)).toBe(false);
    const next = await prepare(store);
    expect(next.agent.calls).toEqual([]);
    expect(next.out.reason).toBe('nothing-to-do');
  });

  it('stops, leaving no file out, when nothing readable comes back about any of them', async () => {
    const store = made();
    const first = await prepare(store, { reply: (c) => (c.kind === 'files' ? 'no rows | here' : undefined) });
    expect(first.out.reason).toBe('error');
    expect(first.out.message).toContain(errorText('unreadable', 'anthropic', 'm').replace(/\.$/, ''));
    expect(store.entries.leftOutCount()).toBe(0);
    expect(errorText('unreadable', 'howdunnit', 'm')).not.toContain('Settings');
  });

  it('says that part of the settings page is missing when chapters never came, and asks for those alone', async () => {
    const store = made();
    const whole = await prepare(made());
    const first = await prepare(store, {
      reply: (c) => (c.kind === 'chapters' ? chaptersText([CHAPTERS[0]]) : undefined),
    });
    expect(first.out.reason).toBe('finished');
    expect(first.out.message).not.toBe(whole.out.message);
    expect(first.out.message).toMatch(/settings page/i);
    expect(systemPagePending(store)).toBe(true);
    const next = await prepare(store);
    // One call for each of the three that are missing, none for the one that is there.
    expect(next.agent.kinds()).toEqual(['chapters', 'chapters', 'chapters']);
    expect(next.agent.of('chapters').flatMap((c) => c.titles)).toEqual(CHAPTERS.slice(1));
    expect(systemPagePending(store)).toBe(false);
  });

  it('names the parts that never came among what could not be written', async () => {
    const store = made();
    const { out } = await prepare(store, {
      reply: (c) => (c.kind === 'parts' && c.titles.includes(TITLES[0]) ? '' : undefined),
    });
    expect(out.reason).toBe('finished');
    expect(out.dropped.length).toBeGreaterThan(0);
    expect(out.message).toContain(`${out.dropped.length} could not be written`);
  });

  it('ends as failed when no part could be read, never ready, and writes them when continued', async () => {
    const store = made();
    const first = await prepare(store, { reply: (c) => (c.kind === 'parts' ? 'I cannot write that.' : undefined) });
    expect(first.out).toMatchObject({
      reason: 'error',
      message: `Wrote 0 pages. 0 of ${PARTS.length} topics have a page. ${PARTS.length} could not be written.`,
      pages: { written: 0, planned: PARTS.length },
    });
    expect(first.progress.some((p) => p.ready)).toBe(false);
    expect(systemPagePending(store)).toBe(false);
    const next = await prepare(store);
    expect(next.out.reason).toBe('finished');
    expect(new Set(next.agent.kinds())).toEqual(new Set(['parts']));
  });

  it('is not final when it was stopped between the sentences and their vectors, and finishes with no model call', async () => {
    const store = made();
    let meeting = false;
    const embedder = fakeEmbedder();
    const embed = embedder.embed.bind(embedder);
    const first = await prepare(
      store,
      {},
      {
        meetingActive: () => meeting,
        embedder: async () => ({
          ...embedder,
          embed: async (text, kind) => {
            // A meeting starts once the guide is stored and a sentence is being embedded.
            if (text.includes('holds numbered lines')) {
              await vi.waitFor(() => expect(store.notes.get('settings')).toBeDefined());
              meeting = true;
            }
            return embed(text, kind);
          },
        }),
      },
    );
    expect(first.out.reason).toBe('meeting');
    expect(lacking(store)).toBeGreaterThan(0);
    expect(systemPagePending(store)).toBe(true);
    const next = await prepare(store);
    expect(next.agent.calls).toEqual([]);
    expect(lacking(store)).toBe(0);
    expect(systemPagePending(store)).toBe(false);
  });

  it('is final without vectors where the model cannot be loaded', async () => {
    const store = made();
    const { out } = await prepare(store, {}, { embedder: async () => null });
    expect(out.reason).toBe('finished');
    expect(systemPagePending(store)).toBe(false);
  });

  it('does not return before the pass over the history has ended, however the guide ended', async () => {
    const store = made();
    seed(store);
    const mining = gate();
    let returned = false;
    const running = prepare(store, {
      onCall: (c) => (c.kind === 'mining' ? mining.wait : undefined),
      reply: (c) => {
        if (c.kind === 'parts') throw refused(401);
        return undefined;
      },
    }).finally(() => (returned = true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(returned).toBe(false);
    mining.open();
    expect((await running).out.reason).toBe('error');
  });

  it('reads which commit changed which lines from the start, is ready without it, and returns after it', async () => {
    const store = made();
    const read = gate();
    let askedAtStart: number | undefined;
    let ready = false;
    let returned = false;
    const model = guideAgent();
    vi.mocked(updateLineHistory).mockImplementation(async () => {
      askedAtStart = model.calls.length;
      await read.wait;
      return undefined as never;
    });
    const running = buildNotes(
      buildDeps(store, { run: model.run, onProgress: (p) => void (ready ||= p.ready === true) }),
    ).finally(() => (returned = true));
    await vi.waitFor(() => expect(ready).toBe(true));
    expect(askedAtStart).toBeLessThanOrEqual(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(returned).toBe(false);
    read.open();
    expect((await running).reason).toBe('finished');
  });

  it('is finished the same when the reading of the lines fails', async () => {
    const store = made();
    vi.mocked(updateLineHistory).mockRejectedValue(new Error('git torn'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { out } = await prepare(store);
    expect(out.reason).toBe('finished');
    expect(log.mock.calls.flat().join(' ')).not.toContain('git torn');
  });

  it('ends the reading of which commit changed which lines when a meeting starts', async () => {
    const store = made();
    let meeting = false;
    const progress: BuildProgress[] = [];
    vi.mocked(updateLineHistory).mockImplementation(async (_store, _dir, o) => {
      await vi.waitFor(() => expect(progress.at(-1)?.ready).toBe(true));
      meeting = true;
      await new Promise<void>((_, reject) => {
        o!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
      return undefined as never;
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { out } = await prepare(
      store,
      {},
      { meetingActive: () => meeting, onProgress: (p) => progress.push(structuredClone(p)) },
    );
    expect(out.reason).toBe('finished');
    expect(log).not.toHaveBeenCalled();
  }, 5_000);

  it('has the lookup loaded again when a build is stopped, after its last write', async () => {
    const store = made();
    const stop = new AbortController();
    let written: number | undefined;
    const reload = vi.spyOn(lookups, 'reload').mockImplementation(async () => {
      written = store.notes.count();
    });
    const { out } = await prepare(
      store,
      {
        onCall: (c) => {
          if (c.kind === 'chapters') stop.abort();
        },
      },
      { signal: stop.signal },
    );
    expect(out.reason).toBe('cancelled');
    expect(reload).toHaveBeenLastCalledWith(store.path);
    expect(written).toBe(store.notes.count());
  });

  it('asks for nothing more once the agreement is taken back', async () => {
    const store = made();
    seed(store);
    let on = true;
    const after: string[] = [];
    const { out } = await prepare(
      store,
      {
        onCall: (c) => {
          if (!on) after.push(c.kind);
          if (c.kind === 'opening') on = false;
        },
      },
      { consent: () => ({ on }) },
    );
    expect(out.reason).toBe('consent');
    expect(after).toEqual([]);
    expect(store.notes.get('system')).toBeUndefined();
  });

  it('has four history calls open at once while the files are read, and more once they have ended', async () => {
    const store = made();
    seedMany(store, 60);
    const files = gate();
    const waiting: Array<() => void> = [];
    let asked = 0;
    const running = prepare(store, {
      onCall: (c) => {
        if (c.kind === 'files') return files.wait;
        if (c.kind !== 'mining') return undefined;
        asked += 1;
        return new Promise<void>((resolve) => waiting.push(resolve));
      },
    });
    const turn = () => new Promise((resolve) => setTimeout(resolve, 20));
    await vi.waitFor(() => expect(waiting).toHaveLength(4));
    for (let i = 0; i < 3; i++) {
      for (const answer of waiting.splice(0)) answer();
      await vi.waitFor(() => expect(waiting.length).toBeGreaterThanOrEqual(4));
      await turn();
      expect(waiting).toHaveLength(4);
    }
    files.open();
    await vi.waitFor(async () => {
      waiting.shift()?.();
      await turn();
      expect(waiting).toHaveLength(16);
    });
    let done = false;
    void running.then(() => (done = true));
    while (!done) {
      for (const answer of waiting.splice(0)) answer();
      await turn();
    }
    expect((await running).out.reason).toBe('finished');
    expect(asked).toBe(60);
  });

  it('keeps saying which pages it is updating while the history is read', async () => {
    const store = made();
    await prepare(store);
    outOfDate(store, 'queue');
    giveCode(store, 'src/queue.ts', 1);
    seed(store);
    const mining = gate();
    const progress: BuildProgress[] = [];
    const running = prepare(
      store,
      { onCall: (c) => (c.kind === 'mining' ? mining.wait : undefined) },
      { onProgress: (p) => progress.push(structuredClone(p)) },
    );
    await vi.waitFor(() => expect(progress.some((p) => p.refresh)).toBe(true));
    mining.open();
    await running;
    const first = progress.findIndex((p) => p.refresh);
    expect(
      progress
        .slice(first)
        .filter((p) => !p.refresh && p.stage !== 'history')
        .map((p) => [p.stage, p.reading, p.ready]),
    ).toEqual([]);
    expect(progress.at(first)!.refresh!.total).toBe(1);
  });
});
