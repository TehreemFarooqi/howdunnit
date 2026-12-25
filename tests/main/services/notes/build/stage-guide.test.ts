import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { StoreCore } from '../../../../../src/main/brain/index/store/core';
import { Store } from '../../../../../src/main/brain/index/store';
import { FactRepo } from '../../../../../src/main/brain/index/store/facts';
import { FileTableRepo } from '../../../../../src/main/brain/index/store/file-table';
import { attachDecisions } from '../../../../../src/main/brain/understand/map';
import { markStaleNotes } from '../../../../../src/main/brain/understand/refresh';
import { chaptersMessage } from '../../../../../src/main/brain/understand/guide/prompts';
import { rebuildWhySections } from '../../../../../src/main/brain/understand/page-why';
import { topicRanking } from '../../../../../src/main/brain/understand/topic-search';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import type { RunAgentOptions, RunAgentResult } from '../../../../../src/main/services/llm/ai-sdk';
import { createBuildContext } from '../../../../../src/main/services/notes/build/context';
import { buildNotes } from '../../../../../src/main/services/notes/build/orchestrator';
import { PageKeys } from '../../../../../src/main/services/notes/build/page-key';
import { runGuideStage, type GuideOptions } from '../../../../../src/main/services/notes/build/stage-guide';
import type { NotesLlm, RunDeps } from '../../../../../src/main/services/notes/build/types';
import { systemPagePending } from '../../../../../src/main/services/notes/build/stored-notes';
import { CONSENT_KEY, notesInUse } from '../../../../../src/main/services/notes/notes-usable';
import { decisionRecord } from '../../../../helpers/decision-mining';
import { outOfDate } from '../../../../helpers/changed';
import { indexedProject } from '../../../../helpers/guide';
import { codeStore, guideAgent, sameReply } from '../../../../helpers/guide-agent';
import { buildDeps } from '../../../../helpers/staged-agent';
import { rawSql } from '../../../../helpers/raw-sql';

const llm: NotesLlm = { provider: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k', pricing: 'known' };
const usage = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCost: 0.01 };
const reply = (text: string, more: Partial<RunAgentResult> = {}): RunAgentResult => ({
  text,
  toolCalls: [],
  usage,
  stoppedAtStepLimit: false,
  ...more,
});

const PARTS = [
  {
    title: 'Sorting parcels',
    says: 'how are parcels sorted; the sorting belt',
    file: 'src/sorter.py',
    name: 'sort_parcels',
  },
  { title: 'Shipping boxes', says: 'when do boxes leave; the vans', file: 'src/shipper.py', name: 'ship_box' },
  { title: 'Billing customers', says: 'what does it cost; the invoice', file: 'src/billing.py', name: 'send_invoice' },
];
const FILES = Object.fromEntries(PARTS.map((p) => [p.file, `def ${p.name}(x):\n    return x\n`]));

const openingText = (parts = PARTS) =>
  `# The whole system\n\nIt moves parcels for hunter2.\n\n# The parts\n\n${parts
    .map((p) => `### ${p.title}\nPeople say: ${p.says}\nIn the code: \`${p.name}\`\nFiles: ${p.file}\n`)
    .join('\n')}`;
const partText = (title: string, note = '') => {
  const p = PARTS.find((x) => x.title === title)!;
  return `## ${title}\n\nWork on ${p.says.split('; ')[1]} is done step by step (\`${p.name}\`, \`${p.file}\`).${note}\n\nNothing else happens here.`;
};
const CHAPTERS = ['What can be set', 'Easily mixed up', 'What it does not do', 'Building, running and releasing'];
const chaptersText = CHAPTERS.map((c) => `## ${c}\n\nAbout ${c} (\`src/sorter.py\`).`).join('\n\n');

const asked = (o: RunAgentOptions) => {
  const m = o.messages[0].content;
  if (m.startsWith('Write the opening')) return { kind: 'opening' as const, titles: [] as string[] };
  if (m.startsWith('The code of some files')) return { kind: 'refresh' as const, titles: [] as string[] };
  const titles = /Now write these parts of the guide: (.+)\. The other parts/.exec(m)?.[1];
  if (titles) return { kind: 'parts' as const, titles: [...titles.matchAll(/"([^"]+)"/g)].map((x) => x[1]) };
  return { kind: 'chapters' as const, titles: [] as string[] };
};
/** A writer that answers every call as asked. */
const writer = (o: RunAgentOptions): RunAgentResult => {
  const a = asked(o);
  if (a.kind === 'opening') return reply(openingText());
  if (a.kind === 'parts') return reply(a.titles.map((t) => partText(t)).join('\n\n'));
  if (a.kind === 'refresh') return reply(sameReply(o.messages[0].content));
  return reply(chaptersText);
};

async function project() {
  const p = await indexedProject(FILES);
  return p;
}

interface Run {
  run?: (o: RunAgentOptions) => Promise<RunAgentResult>;
  llm?: NotesLlm;
  options?: GuideOptions;
  signal?: AbortSignal;
  consent?: RunDeps['consent'];
  redact?: (texts: string[]) => Promise<string[]>;
  /** The requests carry the account's page keys. */
  account?: boolean;
  projectName?: string;
}

async function build<T = undefined>(
  dbPath: string,
  {
    run,
    llm: used = llm,
    options,
    signal,
    consent = () => ({ on: true }),
    redact,
    account,
    projectName = 'p',
  }: Run = {},
  look?: (store: Store) => T | Promise<T>,
) {
  const store = new Store(dbPath);
  let now = 0;
  const calls = vi.fn(run ?? (async (o: RunAgentOptions) => writer(o)));
  const deps: RunDeps = {
    llm: () => used,
    currentProvider: () => used.provider,
    consent,
    isIndexing: () => false,
    meetingActive: () => false,
    run: calls,
    signal,
    redact: redact ?? (async (texts) => texts.map((t) => t.replaceAll('hunter2', '[redacted]'))),
    clock: {
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
      random: () => 0,
    },
  };
  const ctx = createBuildContext(deps, {
    store,
    tree: new NoteTree(store),
    projectName,
    start: { llm: used, provider: used.provider },
  });
  if (account) ctx.pageKeys = new PageKeys(true);
  try {
    const out = await runGuideStage(ctx, options);
    const topics = Object.fromEntries(store.topics.all().map((t) => [t.id, t.status]));
    const seen = await look?.(store);
    return {
      out,
      calls,
      asked: calls.mock.calls.map(([o]) => asked(o)),
      topics,
      category: ctx.errorCategory,
      seen: seen as T,
    };
  } finally {
    ctx.dispose();
    store.close();
  }
}

/** The guide is there, and nothing of it is missing. */
const WHOLE = { parts: [], chapters: [] };
const refusal = (status: number) => Object.assign(new Error('refused'), { statusCode: status });

describe('writing the guide', () => {
  it('writes the opening, then the parts in two calls and the closing chapters, over the same cached code', async () => {
    const p = await project();
    const r = await build(p.dbPath, {}, (s) => ({
      system: s.notes.get('system')!,
      part: s.notes.get('sorting-parcels')!,
      settings: s.notes.get('settings')!,
      topics: s.topics.all(),
      files: s.topics.topicFiles('sorting-parcels'),
      anchors: s.anchors.all(),
      snapshot: new NoteTree(s).snapshot('sorting-parcels'),
    }));
    expect(r.out).toEqual(WHOLE);
    expect(r.asked.map((a) => a.kind).sort()).toEqual(['chapters', 'opening', 'parts', 'parts']);
    expect(r.asked[0].kind).toBe('opening');
    const sent = r.calls.mock.calls.map(([o]) => o);
    for (const o of sent) {
      expect(o).toMatchObject({
        stream: true,
        cache: true,
        maxSteps: 1,
        tools: {},
        model: llm.model,
      });
      expect(o.instructions).toBe(sent[0].instructions);
      // More than a page writer's step: a call writes many parts.
      expect(o.maxOutputTokens).toBeGreaterThan(8000);
    }
    expect(sent[0].instructions).toContain('## src/sorter.py');

    const { system, part, settings, topics, files, anchors, snapshot } = r.seen;
    expect(system).toMatchObject({ kind: 'system', title: 'p', status: 'ok' });
    // Word for word but for what redaction takes out.
    expect(system.text).toBe(openingText().replace('hunter2', '[redacted]').trim());
    expect(topics.map((t) => [t.id, t.status, t.depth, t.importance])).toContainEqual([
      'sorting-parcels',
      'written',
      1,
      3,
    ]);
    expect(topics.find((t) => t.id === 'sorting-parcels')!.aliases).toEqual([
      'how are parcels sorted',
      'the sorting belt',
    ]);
    expect(topics.find((t) => t.id === 'sorting-parcels')!.summary).toContain('is done step by step');
    expect(files).toMatchObject([{ rel: 'src/sorter.py', role: 'entry' }]);
    expect(part).toMatchObject({ kind: 'feature', parent: 'system', title: 'Sorting parcels', status: 'ok' });
    expect(part.text.startsWith('Work on the sorting belt')).toBe(true);
    expect(part.links.map((l) => l.path)).toEqual(['src/sorter.py']);
    expect(snapshot.map((x) => x.rel)).toEqual(['src/sorter.py']);
    expect(settings.title).toBe('Settings and shared ways of working');
    for (const c of CHAPTERS) expect(settings.text).toContain(`## ${c}`);
    // Every paragraph has its anchor; one that names no file rests on the files of its part.
    const of = (id: string) => anchors.filter((a) => a.noteId === id).map((a) => [a.para, a.rel]);
    expect(of('sorting-parcels')).toEqual([
      [0, 'src/sorter.py'],
      [1, 'src/sorter.py'],
    ]);
    expect(of('settings')).toEqual([0, 1, 2, 3].map((i) => [i, 'src/sorter.py']));
    expect(anchors.every((a) => a.hash !== '')).toBe(true);
  });

  it('stores a file the opening names in another case as the index spells it', async () => {
    const p = await project();
    const said = openingText()
      .replace('Files: src/sorter.py', 'Files: `SRC/Sorter.py` (the belt), ./src/Shipper.py, src/no_such.py')
      .replace('hunter2', 'the depot');
    const r = await build(
      p.dbPath,
      { run: async (o) => (asked(o).kind === 'opening' ? reply(said) : writer(o)) },
      (s) => s.notes.get('system')!.text,
    );
    expect(r.seen).toContain('Files: `src/sorter.py` (the belt), src/shipper.py, src/no_such.py');
  });

  // Two files whose paths differ only in case, which a folder on some systems holds.
  it('takes the file a reply names as it is spelled before one spelled in another case', async () => {
    const store = codeStore(':memory:', ['src/app.ts', 'src/App.ts', 'src/queue.ts', 'src/extra.ts']);
    const agent = guideAgent({
      parts: [
        { title: 'Upper', file: 'src/App.ts' },
        { title: 'Lower', file: 'src/app.ts' },
      ],
      reply: (c) =>
        c.kind === 'refresh'
          ? `${sameReply(c.message)}\n=== new part: Middle\nPeople say: the middle\nFiles: src/App.ts, src/app.ts\n\nThe middle is new.`
          : undefined,
    });
    const deps = buildDeps(store, { run: agent.run });
    const filesOfPart = (id: string) => store.topics.topicFiles(id).map((f) => f.rel);
    await buildNotes(deps);
    expect(filesOfPart('upper')).toEqual(['src/App.ts']);
    expect(filesOfPart('lower')).toEqual(['src/app.ts']);
    outOfDate(store, 'upper');
    // A file the guide says nothing about yet: only then is a new part taken.
    store.meta.set('map-seen', '[]');
    await buildNotes(deps);
    expect(agent.of('refresh')).toHaveLength(1);
    expect(filesOfPart('middle').sort()).toEqual(['src/App.ts', 'src/app.ts']);
    store.close();
  });

  it('is read by the readers the app already has', async () => {
    const p = await project();
    await build(p.dbPath, {}, async (s) => {
      expect(topicRanking(s, 'when do the vans leave with the boxes')[0]?.id).toBe('shipping-boxes');
      s.meta.set(CONSENT_KEY, JSON.stringify({ on: true, history: true }));
      expect(notesInUse(s)).toBe(true);
      s.decisions.putDecisions({ id: 'ep', hash: 'h' }, [
        decisionRecord({
          id: 'd1',
          episode: 'commit:d1',
          title: 'Vans',
          statement: 'Vans leave at noon.',
          reason: 'Traffic',
          status: 'implemented',
          evidence: [],
          anchors: ['src/shipper.py'],
        }),
      ]);
      s.topics.replaceDecisionTopics([{ decisionId: 'd1', topicId: 'shipping-boxes' }]);
      await rebuildWhySections(s, new NoteTree(s), { topicIds: ['shipping-boxes'], redact: async (t) => t });
      expect(s.notes.get('shipping-boxes')!.text).toContain('Vans leave at noon.');
    });
    p.write('src/shipper.py', 'def ship_box(x):\n    return [x]\n');
    await p.sync();
    const store = new Store(p.dbPath);
    try {
      expect(markStaleNotes(store).stale.map((x) => x.id)).toContain('shipping-boxes');
      expect(store.notes.get('billing-customers')!.status).toBe('ok');
    } finally {
      store.close();
    }
  });

  it('asks again for the parts that are missing, three times at most, and marks what is still missing failed', async () => {
    const p = await project();
    const r = await build(p.dbPath, {
      run: async (o) => {
        const a = asked(o);
        if (a.kind !== 'parts') return writer(o);
        return reply(
          a.titles
            .filter((t) => t !== 'Billing customers')
            .map((t) => partText(t))
            .join('\n\n'),
        );
      },
    });
    expect(r.out).toEqual({ parts: ['billing-customers'], chapters: [] });
    const forBilling = r.asked.filter((a) => a.titles.includes('Billing customers'));
    expect(forBilling).toHaveLength(4);
    expect(forBilling.at(-1)!.titles).toEqual(['Billing customers']);
    expect(r.topics['billing-customers']).toBe('failed');
    expect(r.topics['sorting-parcels']).toBe('written');

    // The next run writes only what is missing.
    const next = await build(p.dbPath);
    expect(next.asked).toEqual([{ kind: 'parts', titles: ['Billing customers'] }]);
    expect(next.topics['billing-customers']).toBe('written');
  });

  it.each([
    ['names no part', openingText([])],
    ['lacks the heading of the whole system', openingText().replace('# The whole system', '# Intro')],
    ['lacks the heading of the parts', openingText().replace('# The parts', '# Pieces')],
  ])('changes nothing when the opening %s', async (_name, bad) => {
    const p = await project();
    await build(p.dbPath);
    const before = await build(p.dbPath, {}, (s) => [s.notes.get('system')!.text, s.notes.count()]);
    const r = await build(p.dbPath, { options: { fresh: true }, run: async () => reply(bad) }, (s) => [
      s.notes.get('system')!.text,
      s.notes.count(),
    ]);
    expect(r.out).toBe('failed');
    expect(r.calls).toHaveBeenCalledOnce();
    expect(r.seen).toEqual(before.seen);
  });

  it('writes a guide of one part, asks for nothing twice and writes that part again when it is out of date', async () => {
    const p = await project();
    const one = async (o: RunAgentOptions) =>
      asked(o).kind === 'opening' ? reply(openingText(PARTS.slice(0, 1))) : writer(o);
    const first = await build(p.dbPath, { run: one }, (s) => s.notes.catalogue().map((c) => c.id));
    expect(first.out).toEqual(WHOLE);
    expect(first.asked.map((a) => a.kind).sort()).toEqual(['chapters', 'opening', 'parts']);
    expect(first.seen.sort()).toEqual(['settings', 'sorting-parcels', 'system']);
    expect((await build(p.dbPath, { run: one })).asked).toEqual([]);
    const store = new Store(p.dbPath);
    outOfDate(store, 'sorting-parcels');
    store.close();
    // The one part is all of the guide but the chapters' four paragraphs: its own three are few enough to be mended.
    const again = await build(p.dbPath, { run: one });
    expect(again.asked).toEqual([{ kind: 'refresh', titles: [] }]);
  });

  it('writes everything anew when asked, and drops a part the new opening no longer lists', async () => {
    const p = await project();
    await build(p.dbPath);
    const more = [
      ...PARTS.slice(0, 2),
      { title: 'Weighing', says: 'how heavy', file: 'src/sorter.py', name: 'sort_parcels' },
    ];
    const r = await build(
      p.dbPath,
      {
        options: { fresh: true },
        run: async (o) => {
          const a = asked(o);
          if (a.kind === 'opening') return reply(openingText(more));
          if (a.kind === 'parts') return reply(a.titles.map((t) => `## ${t}\n\nNew words about ${t}.`).join('\n\n'));
          return writer(o);
        },
      },
      (s) => [s.notes.get('billing-customers')!.status, s.notes.get('sorting-parcels')!.text],
    );
    expect(r.topics).toMatchObject({
      'billing-customers': 'dropped',
      weighing: 'written',
      'sorting-parcels': 'written',
    });
    expect(r.seen[0]).toBe('dropped');
    expect(r.seen[1]).toContain('New words about Sorting parcels.');
  });

  it('leaves out the parts the caller leaves out, and they stay planned', async () => {
    const p = await project();
    const r = await build(p.dbPath, { options: { parts: (list) => list.slice(0, 2) } });
    expect(r.topics['billing-customers']).toBe('planned');
    expect(r.asked.flatMap((a) => a.titles)).not.toContain('Billing customers');
  });

  it('does not store the last part or chapter of a reply that was cut, and asks for it again', async () => {
    const p = await project();
    let cut = 2;
    const r = await build(p.dbPath, {
      run: async (o) => {
        const a = asked(o);
        const full = writer(o);
        if (a.kind === 'opening' || cut === 0) return full;
        if (a.kind === 'chapters') {
          cut--;
          return { ...full, cutShort: true as const };
        }
        if (a.titles.length > 1) {
          cut--;
          return { ...full, cutShort: true as const };
        }
        return full;
      },
    });
    expect(r.out).toEqual(WHOLE);
    const again = r.asked.slice(4);
    expect(again.map((a) => a.kind).sort()).toEqual(['chapters', 'parts']);
    expect(again.find((a) => a.kind === 'parts')!.titles).toEqual(['Shipping boxes']);
    expect(Object.values(r.topics)).toEqual(['written', 'written', 'written']);
  });

  it('asks once more for an opening that was cut, and is an error if it is cut again', async () => {
    const p = await project();
    const r = await build(p.dbPath, { run: async () => reply(openingText(), { cutShort: true }) }, (s) =>
      s.notes.count(),
    );
    expect(r.out).toBe('failed');
    expect(r.calls).toHaveBeenCalledTimes(2);
    expect(r.seen).toBe(0);
  });

  it('halves the room when the request is refused as too large, and keeps that room for the other calls', async () => {
    const p = await project();
    const big = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [
        `src/big${i}.py`,
        `${`value_${i} = compute(${i}, "a long line of text")\n`.repeat(700)}`,
      ]),
    );
    for (const [rel, text] of Object.entries(big)) p.write(rel, text);
    await p.sync();
    const sizes: number[] = [];
    const r = await build(p.dbPath, {
      run: async (o) => {
        sizes.push(o.instructions!.length);
        if (o.instructions!.length > 600_000) throw refusal(413);
        return writer(o);
      },
    });
    expect(r.out).toEqual(WHOLE);
    expect(sizes[0]).toBeGreaterThan(600_000);
    expect(sizes[1]).toBeLessThanOrEqual(500_000);
    expect(new Set(sizes.slice(1)).size).toBe(1);
  });

  it('halves the room after a second refusal for the rate, never below 125,000 characters and twice at most', async () => {
    const p = await project();
    const sizes: number[] = [];
    for (let i = 0; i < 20; i++)
      p.write(`src/big${i}.py`, `value_${i} = compute(${i}, "a long line of text")\n`.repeat(700));
    await p.sync();
    const r = await build(p.dbPath, {
      llm: { ...llm, provider: 'ollama', pricing: 'unknown' },
      run: async (o) => {
        sizes.push(o.instructions!.length);
        throw refusal(429);
      },
    });
    expect(r.out).toBe('error');
    expect(r.category).toBe('rate limit');
    expect(sizes[1]).toBe(sizes[0]);
    expect(sizes[2]).toBeLessThanOrEqual(125_000);
    expect(new Set(sizes.slice(2)).size).toBe(1);
  });

  /** A project whose code is larger than half of any room. */
  async function large() {
    const p = await project();
    for (let i = 0; i < 40; i++)
      p.write(`src/big${i}.py`, `value_${i} = compute(${i}, "a long line of text")\n`.repeat(700));
    await p.sync();
    return p;
  }
  const sizeOfFirst = async (dbPath: string) => {
    const r = await build(dbPath, { options: { fresh: true } });
    return r.calls.mock.calls[0][0].instructions!.length;
  };

  it('halves the room when a later call is refused as too large, asks again with it and keeps it', async () => {
    const p = await large();
    const sizes: number[] = [];
    const r = await build(p.dbPath, {
      run: async (o) => {
        sizes.push(o.instructions!.length);
        if (asked(o).kind !== 'opening' && o.instructions!.length > 600_000) throw refusal(413);
        return writer(o);
      },
    });
    expect(r.out).toEqual(WHOLE);
    expect(sizes.slice(0, 4).every((n) => n > 600_000)).toBe(true);
    expect(sizes.slice(4).map((n) => n <= 500_000)).toEqual([true, true, true]);
    expect(await sizeOfFirst(p.dbPath)).toBeLessThanOrEqual(500_000);
  });

  it('does not keep for later runs a room halved for the rate', async () => {
    const p = await large();
    let refused = 0;
    const r = await build(p.dbPath, {
      run: async (o) => {
        if (asked(o).kind === 'opening' && ++refused <= 2) throw refusal(429);
        return writer(o);
      },
    });
    expect(r.out).toEqual(WHOLE);
    expect(r.calls.mock.calls[2][0].instructions!.length).toBeLessThanOrEqual(500_000);
    expect(await sizeOfFirst(p.dbPath)).toBeGreaterThan(600_000);
  });

  it('keeps only what the refusals for size took from a room also halved for the rate', async () => {
    const p = await large();
    let refused = 0;
    const r = await build(p.dbPath, {
      run: async (o) => {
        if (asked(o).kind === 'opening' && ++refused <= 3) throw refusal(refused < 3 ? 429 : 413);
        return writer(o);
      },
    });
    expect(r.out).toEqual(WHOLE);
    expect(r.calls.mock.calls[3][0].instructions!.length).toBeLessThanOrEqual(250_000);
    const kept = await sizeOfFirst(p.dbPath);
    expect(kept).toBeLessThanOrEqual(500_000);
    expect(kept).toBeGreaterThan(250_000);
  });

  it('does not shrink the room for a refusal that is about the key or the money', async () => {
    const p = await project();
    for (const err of [refusal(401), Object.assign(refusal(400), { message: 'credit balance is too low' })]) {
      const r = await build(p.dbPath, {
        run: async () => {
          throw err;
        },
      });
      expect(r.out).toBe('error');
      expect(r.calls).toHaveBeenCalledOnce();
    }
  });

  it('stores nothing of an opening when the agreement is taken back while it is written', async () => {
    const p = await project();
    let on = true;
    const r = await build(
      p.dbPath,
      {
        consent: () => ({ on }),
        run: async (o) => {
          on = false;
          return writer(o);
        },
      },
      (s) => ({
        notes: s.notes.count(),
        topics: s.topics.all(),
        held: s.meta.get('guide-held'),
        seen: s.meta.get('map-seen'),
      }),
    );
    expect(r.out).toBe('consent');
    expect(r.seen).toEqual({ notes: 0, topics: [], held: undefined, seen: undefined });
  });

  it('stores no chapter when the agreement is taken back while only the chapters are written', async () => {
    const p = await project();
    let on = true;
    const r = await build(
      p.dbPath,
      {
        consent: () => ({ on }),
        options: { parts: () => [] },
        run: async (o) => {
          if (asked(o).kind === 'chapters') on = false;
          return writer(o);
        },
      },
      (s) => s.meta.get('guide-held')!,
    );
    expect(r.out).toBe('consent');
    expect(r.asked.map((a) => a.kind)).toEqual(['opening', 'chapters']);
    expect(r.seen).not.toContain('About What can be set');
  });

  it('keeps what the calls before a stop wrote', async () => {
    const p = await project();
    const stop = new AbortController();
    const r = await build(p.dbPath, {
      signal: stop.signal,
      run: async (o) => {
        const a = asked(o);
        if (a.kind === 'chapters') {
          await new Promise((done) => setTimeout(done, 50));
          stop.abort();
          throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        }
        return writer(o);
      },
    });
    expect(r.out).toBe('cancelled');
    expect(r.topics['sorting-parcels']).toBe('written');
    const next = await build(p.dbPath);
    expect(next.asked).toEqual([{ kind: 'chapters', titles: [] }]);
  });

  it('redacts every text before it is stored', async () => {
    const p = await project();
    const r = await build(
      p.dbPath,
      {
        run: async (o) => {
          const full = writer(o);
          return {
            ...full,
            text: full.text
              .replaceAll('Nothing else', 'hunter2 and nothing else')
              .replaceAll('About ', 'hunter2 about '),
          };
        },
      },
      (s) => ['system', 'settings', 'sorting-parcels'].map((id) => s.notes.get(id)!.text).join('\n'),
    );
    expect(r.seen).not.toContain('hunter2');
    expect(r.seen).toContain('[redacted]');
  });
});

describe('what a whole preparation needs of the guide', () => {
  const HEADER = 'x-howdunnit-page';
  const keys = (o: RunAgentOptions): string[] => o.headers?.[HEADER]?.split(',') ?? [];

  it('names every part a call writes to the account, each with its own key, and keeps the key on a retry', async () => {
    const p = await project();
    let refusedOnce = false;
    const r = await build(p.dbPath, {
      account: true,
      run: async (o) => {
        if (!refusedOnce && asked(o).titles.length === 2) {
          refusedOnce = true;
          throw refusal(529);
        }
        return writer(o);
      },
    });
    const sent = r.calls.mock.calls.map(([o]) => ({ ...asked(o), keys: keys(o) }));
    for (const c of sent) {
      expect(c.keys).toHaveLength(c.kind === 'parts' ? c.titles.length : 0);
      for (const k of c.keys) expect(k).toMatch(/^new:[0-9a-f]{32}$/);
    }
    const [first, again] = sent.filter((c) => c.titles.length === 2);
    expect(again.keys).toEqual(first.keys);
    expect(new Set(sent.flatMap((c) => c.keys)).size).toBe(PARTS.length);

    const rewrite = await build(p.dbPath, { account: true, options: { fresh: true } });
    const updated = rewrite.calls.mock.calls.flatMap(([o]) => keys(o));
    expect(updated).toHaveLength(PARTS.length);
    for (const k of updated) expect(k).toMatch(/^update:/);
  });

  it('says when the opening is there and which note it stored, and marks the system page as not final', async () => {
    const p = await project();
    const events: string[] = [];
    await build(
      p.dbPath,
      {
        run: async (o) => {
          events.push(`asked ${asked(o).kind}`);
          return writer(o);
        },
        options: { opened: () => void events.push('opened'), stored: (id) => void events.push(`stored ${id}`) },
      },
      (s) => expect(s.meta.get('overview-final')).toBe('0'),
    );
    expect(events.slice(0, 2)).toEqual(['asked opening', 'opened']);
    expect(events.filter((e) => e.startsWith('stored')).sort()).toEqual([
      'stored billing-customers',
      'stored settings',
      'stored shipping-boxes',
      'stored sorting-parcels',
      'stored system',
    ]);
    // A guide that is there is opened at once, and nothing is stored again.
    const again: string[] = [];
    await build(p.dbPath, { options: { opened: () => void again.push('opened') } });
    expect(again).toEqual(['opened']);
  });

  it('writes a page again that was marked out of date', async () => {
    const p = await project();
    await build(p.dbPath);
    const r = await build(p.dbPath, {}, () => {});
    expect(r.calls).not.toHaveBeenCalled();
    const store = new Store(p.dbPath);
    outOfDate(store, 'shipping-boxes');
    new NoteTree(store).setStatus('settings', 'stale');
    rawSql(store, "UPDATE guide_anchors SET hash = 'before' WHERE note_id = 'settings' AND para = 0").run();
    store.close();
    const again = await build(p.dbPath, {}, (s) => [
      s.notes.get('shipping-boxes')!.status,
      s.notes.get('settings')!.status,
    ]);
    // One call for the paragraphs of both, and no part or chapter written whole.
    expect(again.asked.map((a) => a.kind)).toEqual(['refresh']);
    expect(again.seen).toEqual(['ok', 'ok']);
  });

  it('keeps a settings page out of date until every paragraph was answered, over as many runs as that takes', async () => {
    const p = await project();
    await build(p.dbPath);
    const store = new Store(p.dbPath);
    outOfDate(store, 'settings');
    store.close();
    let answered = false;
    const first = await build(
      p.dbPath,
      {
        run: async (o) => {
          if (asked(o).kind !== 'refresh') return writer(o);
          const text = answered ? 'nothing to say' : '=== 1 new\nIt is newly said so (`src/sorter.py`).';
          answered = true;
          return reply(text);
        },
      },
      (s) => s.notes.get('settings')!.status,
    );
    expect(first.seen).toBe('stale');
    const next = await build(p.dbPath, {}, (s) => [s.notes.get('settings')!.status, s.notes.get('settings')!.text]);
    expect(next.asked.map((a) => a.kind)).toEqual(['refresh']);
    const asks = next.calls.mock.calls[0][0].messages[0].content;
    // Only the three that had no answer are asked again.
    expect(asks.match(/^=== \d+$/gm)).toHaveLength(3);
    expect(next.seen[0]).toBe('ok');
    expect(next.seen[1]).toContain('newly said so');
    expect((await build(p.dbPath)).asked).toEqual([]);
  });

  it('keeps, for a chapter that came before a file changed, what it rested on then', async () => {
    const p = await project();
    await build(p.dbPath, {
      run: async (o) =>
        asked(o).kind === 'chapters' ? reply(`## ${CHAPTERS[0]}\n\nAbout it (\`src/sorter.py\`).`) : writer(o),
    });
    p.write('src/sorter.py', 'def sort_parcels(x):\n    return x + 1\n');
    await p.sync();
    const r = await build(p.dbPath, {}, (s) => s.anchors.ofNote('settings').map((a) => [a.para, a.hash]));
    const hashes = new Map(r.seen as Array<[number, string]>);
    expect(hashes.size).toBe(CHAPTERS.length);
    // The later chapters rest on the file as it is now, the first one does not.
    expect(new Set([...hashes.values()].slice(1)).size).toBe(1);
    expect(hashes.get(0)).not.toBe(hashes.get(1));
  });

  it('keeps an old page marked out of date while the guide is written anew', async () => {
    const p = await project();
    await build(p.dbPath);
    const statuses: string[] = [];
    let store: Store | undefined;
    await build(p.dbPath, {
      options: { fresh: true },
      run: async (o) => {
        if (asked(o).kind === 'parts' && !store) {
          store = new Store(p.dbPath);
          statuses.push(store.notes.get('sorting-parcels')!.status);
          store.close();
        }
        return writer(o);
      },
    });
    expect(statuses).toEqual(['stale']);
  });
});

describe('the opening before any part is stored', () => {
  const ids = (s: Store) => s.notes.catalogue().map((c) => c.id);
  const refuseParts = async (o: RunAgentOptions) => {
    if (asked(o).kind === 'parts') throw refusal(401);
    return writer(o);
  };

  it('is no note yet, is not asked for again, and is stored with the first part', async () => {
    const p = await project();
    const first = await build(
      p.dbPath,
      {
        run: async (o) => {
          if (asked(o).kind !== 'opening') throw refusal(401);
          return writer(o);
        },
      },
      ids,
    );
    expect(first.seen).toEqual([]);
    const next = await build(p.dbPath, {}, (s) => ({ ids: ids(s), system: s.notes.get('system')!.text }));
    expect(next.asked.map((a) => a.kind)).not.toContain('opening');
    expect(next.seen.ids.sort()).toEqual(
      [...PARTS.map((x) => x.title.toLowerCase().replace(' ', '-')), 'settings', 'system'].sort(),
    );
    expect(next.seen.system).toBe(openingText().replace('hunter2', '[redacted]').trim());
    expect(next.out).toEqual(WHOLE);
  });

  it('keeps chapters that came before any part, shows no note with them, and does not ask for them again', async () => {
    const p = await project();
    const noParts = async (o: RunAgentOptions) => (asked(o).kind === 'parts' ? reply('') : writer(o));
    const first = await build(p.dbPath, { run: noParts }, ids);
    expect(first.seen).toEqual([]);
    expect(first.out).toMatchObject({ chapters: [] });
    const next = await build(p.dbPath, {}, (s) => ({
      settings: s.notes.get('settings')!.text,
      anchored: s.anchors.all().some((a) => a.noteId === 'settings'),
    }));
    expect(next.asked.map((a) => a.kind).sort()).toEqual(['parts', 'parts']);
    for (const c of CHAPTERS) expect(next.seen.settings).toContain(`About ${c}`);
    expect(next.seen.anchored).toBe(true);
  });

  it('says it stored the opening when the first part is stored', async () => {
    const p = await project();
    const events: string[] = [];
    await build(p.dbPath, {
      run: async (o) => {
        events.push(`asked ${asked(o).kind}`);
        return writer(o);
      },
      options: { stored: (id) => void events.push(`stored ${id}`) },
    });
    expect(events).toContain('stored system');
    expect(events.indexOf('stored system')).toBeGreaterThan(events.indexOf('asked parts'));
  });

  it('is titled with the project name, redacted', async () => {
    const p = await project();
    const r = await build(p.dbPath, { projectName: 'parcels-hunter2' }, (s) => s.notes.get('system')!.title);
    expect(r.seen).toBe('parcels-[redacted]');
  });

  it('keeps the account’s key of a part that is due, and sends it again when the preparation goes on', async () => {
    const p = await project();
    const keys = (r: Awaited<ReturnType<typeof build>>) =>
      r.calls.mock.calls.flatMap(([o]) => o.headers?.['x-howdunnit-page']?.split(',') ?? []).sort();
    const first = await build(p.dbPath, { account: true, run: refuseParts });
    const next = await build(p.dbPath, { account: true });
    expect(keys(first)).toHaveLength(PARTS.length);
    expect(keys(next)).toEqual(keys(first));
    // Stored since: a part written again is a new write.
    const store = new Store(p.dbPath);
    outOfDate(store, 'sorting-parcels');
    store.close();
    const later = keys(await build(p.dbPath, { account: true }));
    expect(later).toHaveLength(1);
    expect(keys(first)).not.toContain(later[0]);
  });
});

describe('reading the replies of the guide', () => {
  /** A writer whose parts are written as `body` says. */
  const partsAs = (body: (title: string) => string) => async (o: RunAgentOptions) => {
    const a = asked(o);
    return a.kind === 'parts' ? reply(a.titles.map(body).join('\n\n')) : writer(o);
  };
  const textOf = (id: string) => (s: Store) => ({
    text: s.notes.get(id)!.text,
    anchors: s.anchors
      .all()
      .filter((a) => a.noteId === id)
      .map((a) => [a.para, a.rel]),
  });

  it('keeps a heading of its own, and a "# " line in a code block, inside the part they stand in', async () => {
    const p = await project();
    const r = await build(
      p.dbPath,
      {
        run: partsAs(
          (t) =>
            `## ${t}\n\nRun it so:\n\n\`\`\`sh\n# start\n## Billing customers\nrun\n\`\`\`\n\n## What happens when it fails\n\nIt stops.\n\n# Also\n\nIt logs.`,
        ),
      },
      textOf('sorting-parcels'),
    );
    for (const kept of ['# start', '## What happens when it fails', 'It stops.', 'It logs.'])
      expect(r.seen.text).toContain(kept);
    expect(r.calls).toHaveBeenCalledTimes(4);
    expect(Object.values(r.topics)).toEqual(['written', 'written', 'written']);
  });

  it.each([
    ['a block that is never closed', 'Run it so:\n\n```\nrun'],
    ['a line with a mark at both ends', '```run``` does it.'],
  ])('ends %s before the next part that was asked for', async (_name, open) => {
    const p = await project();
    const r = await build(
      p.dbPath,
      {
        run: partsAs((t) =>
          t === 'Shipping boxes' ? `## ${t}\n\nAbout the vans.\n\n\`\`\`\nmore\n\`\`\`` : `## ${t}\n\n${open}`,
        ),
      },
      (s) => [s.notes.get('sorting-parcels')!.text, s.notes.get('shipping-boxes')!.text],
    );
    const [sorting, shipping] = r.seen;
    expect(sorting).not.toContain('About the vans');
    expect(shipping).toContain('About the vans');
    expect(r.calls).toHaveBeenCalledTimes(4);
  });

  it('leaves a comment line of a code block that reads like a heading of the app', async () => {
    const p = await project();
    const r = await build(
      p.dbPath,
      { run: partsAs((t) => `## ${t}\n\n\`\`\`sh\n# gaps in the list are kept\nrun\n\`\`\`\n\n### Gaps\n\nNone.`) },
      textOf('sorting-parcels'),
    );
    expect(r.seen.text).toContain('\n# gaps in the list are kept\n');
    expect(r.seen.text).toContain('\nGaps\n');
    expect(r.seen.text).not.toContain('### Gaps');
  });

  it('gives no part a file the index does not hold, whatever the opening names', async () => {
    const p = await project();
    const named = PARTS.map((x) => ({ ...x, file: `${x.file}, src/nope.py, ../x` }));
    const r = await build(
      p.dbPath,
      { run: async (o) => (asked(o).kind === 'opening' ? reply(openingText(named)) : writer(o)) },
      (s) => s.topics.all().flatMap((t) => s.topics.topicFiles(t.id).map((f) => f.rel)),
    );
    expect([...new Set(r.seen)].sort()).toEqual(PARTS.map((x) => x.file).sort());
  });

  it('reads a title written with marks, in another case or with a full stop, for parts and chapters', async () => {
    const p = await project();
    const r = await build(
      p.dbPath,
      {
        run: async (o) => {
          const a = asked(o);
          if (a.kind === 'parts')
            return reply(a.titles.map((t) => `## **${t.toUpperCase()}.**\n\nAbout it.`).join('\n\n'));
          if (a.kind === 'chapters')
            return reply(CHAPTERS.map((c) => `## \`${c.toLowerCase()}\`:\n\nAbout it.`).join('\n\n'));
          return writer(o);
        },
      },
      (s) => s.notes.get('settings')!.text,
    );
    expect(r.calls).toHaveBeenCalledTimes(4);
    expect(Object.values(r.topics)).toEqual(['written', 'written', 'written']);
    for (const c of CHAPTERS) expect(r.seen).toContain(`## ${c}\n`);
  });

  it('takes the marks off a heading the app would read as its own, and counts its paragraph', async () => {
    const p = await project();
    const r = await build(
      p.dbPath,
      {
        run: partsAs(
          (t) =>
            `## ${t}\n\nFirst.\n\n### Why it is this way\n\nKept (\`src/shipper.py\`).\n\n## Everyday words\n\nLast.`,
        ),
      },
      textOf('sorting-parcels'),
    );
    expect(r.seen.text).not.toMatch(/^#+ *(why it is this way|everyday words)/im);
    expect(r.seen.text).toContain('Kept');
    // Every paragraph of the stored text has its anchor at its own number.
    expect(r.seen.anchors).toEqual([
      [0, 'src/sorter.py'],
      [1, 'src/sorter.py'],
      [2, 'src/shipper.py'],
      [3, 'src/sorter.py'],
      [4, 'src/sorter.py'],
    ]);
  });
});

describe('what a guide holds while it is written anew, and what it says is missing', () => {
  const ANEW = 'Written anew.';
  const anew = async (o: RunAgentOptions) => {
    const full = writer(o);
    return asked(o).kind === 'opening' ? full : reply(full.text.replaceAll('\n\n', `\n\n${ANEW}\n\n`));
  };
  const read = (s: Store) => ({
    notes: Object.fromEntries(s.notes.catalogue().map((c) => [c.id, s.notes.get(c.id)!.text])),
    anchored: [...new Set(s.anchors.all().map((a) => a.noteId))].sort(),
    due: systemPagePending(s),
  });
  /** A run that writes the opening and is stopped at the first call after it. */
  const stopAfterOpening = (parts = PARTS): Run => {
    const stop = new AbortController();
    return {
      options: { fresh: true },
      signal: stop.signal,
      run: async (o) => {
        if (asked(o).kind === 'opening') return reply(openingText(parts));
        stop.abort();
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      },
    };
  };

  it('keeps every old text until its new one is stored, and writes what is still due in the next run', async () => {
    const p = await project();
    const old = await build(p.dbPath, {}, read);
    const r = await build(p.dbPath, stopAfterOpening(), read);
    expect(r.out).toBe('cancelled');
    for (const id of ['sorting-parcels', 'shipping-boxes', 'billing-customers', 'settings'])
      expect(r.seen.notes[id]).toBe(old.seen.notes[id]);
    expect(Object.values(r.topics)).toEqual(['stale', 'stale', 'stale']);
    expect(r.seen.due).toBe(true);

    const next = await build(p.dbPath, { run: anew }, read);
    expect(next.asked.map((a) => a.kind).sort()).toEqual(['chapters', 'parts', 'parts']);
    for (const id of ['sorting-parcels', 'shipping-boxes', 'billing-customers', 'settings'])
      expect(next.seen.notes[id]).toContain(ANEW);
    expect(next.out).toEqual(WHOLE);
    expect((await build(p.dbPath)).asked).toEqual([]);
  });

  it('says which parts and chapters are missing, and asks for them again in the next run', async () => {
    const p = await project();
    await build(p.dbPath);
    const r = await build(p.dbPath, {
      options: { fresh: true },
      run: async (o) =>
        asked(o).kind === 'opening' ? writer(o) : reply('## What can be set\n\nNew.\n\n## Timers\n\nMore.'),
    });
    expect(r.out).toEqual({
      parts: ['sorting-parcels', 'shipping-boxes', 'billing-customers'],
      chapters: CHAPTERS.slice(1),
    });
    expect(Object.values(r.topics)).toEqual(['stale', 'stale', 'stale']);
    const next = await build(p.dbPath);
    expect(next.asked.flatMap((a) => a.titles).sort()).toEqual(PARTS.map((x) => x.title).sort());
    expect(next.asked.map((a) => a.kind)).toContain('chapters');
    expect(next.out).toEqual(WHOLE);
  });

  it('asks only for the chapter a reply left out', async () => {
    const p = await project();
    const sent: string[] = [];
    const r = await build(p.dbPath, {
      run: async (o) => {
        if (asked(o).kind !== 'chapters') return writer(o);
        sent.push(o.messages[0].content);
        return sent.length === 1 ? reply(chaptersText.split('## ' + CHAPTERS[2])[0]) : writer(o);
      },
    });
    expect(r.out).toEqual(WHOLE);
    expect(sent).toHaveLength(3);
    const askedFor = (chapter: string) => {
      const m = chaptersMessage('', chapter);
      return m.slice(m.indexOf('Take the room'));
    };
    for (const [i, c] of CHAPTERS.slice(2).entries()) expect(sent[i + 1].endsWith(askedFor(c))).toBe(true);
  });

  it.each([
    ['is now called otherwise', [{ ...PARTS[0], title: 'Sorting, parcels' }, PARTS[1], PARTS[2]], undefined],
    ['was dropped and comes back', PARTS, PARTS.slice(0, 2).concat({ ...PARTS[0], title: 'Weighing' })],
  ])('removes the old note and anchors of a part that %s', async (_name, parts, between) => {
    const p = await project();
    await build(p.dbPath);
    if (between)
      await build(p.dbPath, {
        options: { fresh: true },
        run: async (o) => (asked(o).kind === 'opening' ? reply(openingText(between)) : writer(o)),
      });
    const id = between ? 'billing-customers' : 'sorting-parcels';
    const r = await build(p.dbPath, stopAfterOpening(parts), read);
    expect(r.seen.notes[id]).toBeUndefined();
    expect(r.seen.anchored).not.toContain(id);
    expect(r.topics[id]).toBe('planned');
  });

  it.each(['opening', 'parts', 'chapters'])(
    'stores nothing of a reply when the agreement is withdrawn while its %s are redacted',
    async (kind) => {
      const p = await project();
      let on = true;
      const marks = { opening: '# The parts', parts: 'is done step by step', chapters: 'About What can be set' };
      const r = await build(
        p.dbPath,
        {
          consent: () => ({ on }),
          redact: async (texts) => {
            if (texts.some((t) => t.includes(marks[kind as keyof typeof marks]))) on = false;
            return texts;
          },
        },
        (s) => s.notes.catalogue().map((c) => c.id),
      );
      expect(r.out).toBe('consent');
      if (kind === 'opening') expect(r.seen).toEqual([]);
      if (kind === 'parts') expect(r.seen.filter((i) => i.endsWith('parcels') || i.endsWith('boxes'))).toEqual([]);
      if (kind === 'chapters') expect(r.seen).not.toContain('settings');
    },
  );

  it('marks the opening out of date for a file its first chapter rests on, and for no other', async () => {
    const p = await project();
    const whole = 'Parcels are sorted first (`src/sorter.py`).';
    await build(
      p.dbPath,
      {
        run: async (o) =>
          asked(o).kind === 'opening'
            ? reply(openingText().replace('It moves parcels for hunter2.', whole))
            : writer(o),
      },
      (s) => {
        expect(s.notes.get('system')!.links.map((l) => l.path)).toEqual(['src/sorter.py']);
        expect(s.anchors.all().filter((a) => a.noteId === 'system')).toMatchObject([{ para: 0, rel: 'src/sorter.py' }]);
      },
    );
    const staleAfter = async (rel: string) => {
      p.write(rel, `def changed_${rel.length}(x):\n    return [x]\n`);
      await p.sync();
      const store = new Store(p.dbPath);
      try {
        return markStaleNotes(store).stale.map((x) => x.id);
      } finally {
        store.close();
      }
    };
    expect(await staleAfter('src/shipper.py')).not.toContain('system');
    expect(await staleAfter('src/sorter.py')).toContain('system');
  });
});

describe('how long the guide holds the main process', () => {
  /** The whole-table reads of one run that writes this many parts. */
  async function scans(count: number) {
    const more = Array.from({ length: count }, (_, i) => ({
      title: `Part ${i}`,
      says: 'how; what',
      file: 'src/sorter.py',
      name: 'sort_parcels',
    }));
    const p = await project();
    const spies = [
      vi.spyOn(FileTableRepo.prototype, 'fileIndexRows'),
      vi.spyOn(FileTableRepo.prototype, 'contentHashes'),
      vi.spyOn(FactRepo.prototype, 'all'),
    ];
    try {
      const r = await build(p.dbPath, {
        run: async (o) => {
          const a = asked(o);
          if (a.kind === 'opening') return reply(openingText(more));
          if (a.kind === 'parts') return reply(a.titles.map((t) => `## ${t}\n\nIn \`src/sorter.py\`.`).join('\n\n'));
          return writer(o);
        },
      });
      expect(r.out).toEqual(WHOLE);
      return spies.map((spy) => spy.mock.calls.length);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  it('asks the file table by path through a database index', async () => {
    const statements = new Set<string>();
    const st = StoreCore.prototype.st;
    const spy = vi.spyOn(StoreCore.prototype, 'st').mockImplementation(function (this: StoreCore, sql: string) {
      statements.add(sql);
      return st.call(this, sql);
    });
    const p = await project();
    try {
      await build(p.dbPath, {}, (s) => s.pieces.ofFile('src/sorter.py'));
    } finally {
      spy.mockRestore();
    }
    const byPath = [...statements].filter((sql) => /\b(?:i|f)?\.?rel = \?/.test(sql) && sql.includes('file_index'));
    expect(byPath.length).toBeGreaterThan(0);
    const db = new DatabaseSync(p.dbPath);
    try {
      for (const sql of byPath) {
        const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>;
        expect(plan.map((r) => r.detail).join('; ')).not.toMatch(/SCAN (file_index|i|f)\b/);
      }
    } finally {
      db.close();
    }
  });

  it('reads no whole table once for each note, and the facts in slices', async () => {
    const few = await scans(3);
    const many = await scans(12);
    expect(many).toEqual(few);
    // The facts are never read whole.
    expect(few[2]).toBe(0);
  });
});

describe('text of the guide that waits for the first part', () => {
  /** A writer whose opening and chapters cite a file, and whose parts cannot be read. */
  const noParts = async (o: RunAgentOptions): Promise<RunAgentResult> => {
    const a = asked(o);
    if (a.kind === 'parts') return reply('I cannot write that.');
    if (a.kind === 'opening')
      return reply(openingText().replace('It moves parcels', 'It moves `src/sorter.py` parcels'));
    return writer(o);
  };
  /** The files change, and the catch-up that follows finds no note yet that rests on them. */
  async function change(p: Awaited<ReturnType<typeof project>>) {
    p.write('src/sorter.py', 'def sort_parcels(x):\n    return [x]\n');
    await p.sync();
    const store = new Store(p.dbPath);
    markStaleNotes(store);
    store.close();
  }
  const outOfDate = (dbPath: string): string[] => {
    const store = new Store(dbPath);
    try {
      return markStaleNotes(store)
        .stale.map((x) => x.id)
        .sort();
    } finally {
      store.close();
    }
  };

  it('counts as written from the files as they were then, not as they are when it is stored', async () => {
    const p = await project();
    await build(p.dbPath, { run: noParts });
    await change(p);
    const r = await build(p.dbPath, {}, (s) => [s.notes.get('system')!.status, s.notes.get('settings')!.status]);
    expect(r.seen).toEqual(['ok', 'ok']);
    expect(outOfDate(p.dbPath)).toEqual(['settings', 'system']);
  });

  it('stays so for chapters that wait, when the others come after the files changed', async () => {
    const p = await project();
    const some = (chapters: string[]) => chapters.map((c) => `## ${c}\n\nAbout ${c} (\`src/sorter.py\`).`).join('\n\n');
    await build(p.dbPath, {
      run: async (o) => (asked(o).kind === 'chapters' ? reply(some(CHAPTERS.slice(0, 2))) : noParts(o)),
    });
    await change(p);
    let stored!: () => void;
    const partsStored = new Promise<void>((resolve) => (stored = resolve));
    await build(p.dbPath, {
      options: { stored: (id) => void (id === 'system' || id === 'settings' || stored()) },
      run: async (o) => {
        if (asked(o).kind !== 'chapters') return writer(o);
        await partsStored;
        return reply(some(CHAPTERS.slice(2)));
      },
    });
    expect(outOfDate(p.dbPath)).toContain('settings');
  });
});

describe('the size of what a model sends', () => {
  const lines = (n: number) => 'More words about it here.\n'.repeat(Math.ceil(n / 26));
  /** A writer whose replies of one kind are the usual ones, changed. */
  const changed =
    (kind: 'opening' | 'parts' | 'chapters', change: (text: string) => string) =>
    async (o: RunAgentOptions): Promise<RunAgentResult> => {
      const full = writer(o);
      return asked(o).kind === kind ? { ...full, text: change(full.text) } : full;
    };

  it('cuts an opening that is too long', async () => {
    const p = await project();
    const r = await build(p.dbPath, { run: changed('opening', (t) => `${t}\n${lines(80_000)}`) }, (s) => [
      s.notes.get('system')!.text.length,
      s.topics.all().length,
    ]);
    expect(r.seen[0]).toBeLessThanOrEqual(40_000);
    expect(r.seen[1]).toBe(PARTS.length);
  });

  it('cuts each part that is too long', async () => {
    const p = await project();
    const long = (t: string) => t.replaceAll('Nothing else happens here.', lines(40_000));
    const r = await build(p.dbPath, { run: changed('parts', long) }, (s) =>
      ['sorting-parcels', 'shipping-boxes', 'billing-customers'].map((id) => s.notes.get(id)!.text.length),
    );
    for (const length of r.seen) expect(length).toBeLessThanOrEqual(16_000);
  });

  it('cuts each chapter that is too long', async () => {
    const p = await project();
    const long = (t: string) => t.replaceAll('(`src/sorter.py`).', `\n${lines(30_000)}`);
    const r = await build(p.dbPath, { run: changed('chapters', long) }, (s) => s.notes.get('settings')!.text);
    const bodies = r.seen.split(/^## .*$/m).slice(1);
    expect(bodies).toHaveLength(CHAPTERS.length);
    for (const body of bodies) expect(body.trim().length).toBeLessThanOrEqual(12_000);
  });

  it('reads no further into a reply of parts than the most one holds', async () => {
    const p = await project();
    const r = await build(p.dbPath, { run: changed('parts', (t) => `${lines(210_000)}\n${t}`) });
    expect(r.out).toEqual({ parts: ['sorting-parcels', 'shipping-boxes', 'billing-customers'], chapters: [] });
  });

  it('hands no more of an opening to the redaction than the most a reply holds', async () => {
    const p = await project();
    let most = 0;
    await build(p.dbPath, {
      run: changed('opening', (t) => `${t}\n${lines(400_000)}`),
      redact: async (texts) => {
        for (const t of texts) most = Math.max(most, t.length);
        return texts;
      },
    });
    expect(most).toBeLessThanOrEqual(200_000);
  });

  it('keeps a bounded number of links of a note', async () => {
    const p = await project();
    const rels = Array.from({ length: 60 }, (_, i) => `src/more${i}.py`);
    for (const [i, rel] of rels.entries()) p.write(rel, `def more_${i}(x):\n    return x\n`);
    await p.sync();
    const paragraphs = [0, 20, 40].map((from) =>
      rels
        .slice(from, from + 20)
        .map((r) => `\`${r}\``)
        .join(' '),
    );
    const r = await build(
      p.dbPath,
      { run: changed('parts', (t) => t.replaceAll('Nothing else happens here.', paragraphs.join('\n\n'))) },
      (s) => s.notes.get('sorting-parcels')!.links.length,
    );
    expect(r.seen).toBe(40);
  });
});

describe('what a new run takes over from an earlier one', () => {
  it('holds a room that was learned for its provider and model only', async () => {
    const p = await project();
    for (let i = 0; i < 40; i++)
      p.write(`src/big${i}.py`, `value_${i} = compute(${i}, "a long line of text")\n`.repeat(700));
    await p.sync();
    const sizeOfFirst = async (used: NotesLlm) =>
      (await build(p.dbPath, { llm: used, options: { fresh: true } })).calls.mock.calls[0][0].instructions!.length;
    await build(p.dbPath, {
      run: async (o) => {
        if (o.instructions!.length > 600_000) throw refusal(413);
        return writer(o);
      },
    });
    expect(await sizeOfFirst(llm)).toBeLessThanOrEqual(500_000);
    expect(await sizeOfFirst({ ...llm, model: 'claude-opus-5-6' })).toBeGreaterThan(600_000);
  });

  it('keeps the page key of a part that a new opening names as before, and makes one for another', async () => {
    const p = await project();
    const keys = async (options?: GuideOptions, parts = PARTS) => {
      const r = await build(p.dbPath, {
        account: true,
        options,
        run: async (o) => {
          if (asked(o).kind === 'parts') return reply('I cannot write that.');
          return asked(o).kind === 'opening' ? reply(openingText(parts)) : writer(o);
        },
      });
      const sent = r.calls.mock.calls.flatMap(([o]) => o.headers?.['x-howdunnit-page']?.split(',') ?? []);
      return [...new Set(sent)].sort();
    };
    const first = await keys();
    expect(first).toHaveLength(PARTS.length);
    expect(await keys()).toEqual(first);
    expect(await keys({ fresh: true })).toEqual(first);
    const renamed = PARTS.map((part, i) => (i === 0 ? { ...part, title: 'Weighing parcels' } : part));
    const anew = await keys({ fresh: true }, renamed);
    expect(anew).toHaveLength(PARTS.length);
    expect(anew.filter((k) => first.includes(k))).toHaveLength(PARTS.length - 1);
  });

  it('does not count the notes as final once a new opening is there', async () => {
    const p = await project();
    await build(p.dbPath, {}, (s) => s.meta.set('overview-final', '1'));
    const r = await build(p.dbPath, { options: { fresh: true, parts: () => [] } }, (s) => s.meta.get('overview-final'));
    expect(r.seen).not.toBe('1');
  });

  it('forgets what the paragraphs of a dropped part rested on', async () => {
    const p = await project();
    const of = (s: Store) => s.anchors.all().filter((a) => a.noteId === 'billing-customers').length;
    expect((await build(p.dbPath, {}, of)).seen).toBeGreaterThan(0);
    const fewer = await build(
      p.dbPath,
      {
        options: { fresh: true },
        run: async (o) => (asked(o).kind === 'opening' ? reply(openingText(PARTS.slice(0, 2))) : writer(o)),
      },
      of,
    );
    expect(fewer.topics['billing-customers']).toBe('dropped');
    expect(fewer.seen).toBe(0);
  });
});

describe('deleting the notes', () => {
  it('takes along what is kept about a guide that is not stored yet, and the next build starts anew', async () => {
    const p = await project();
    const kept = (s: Store) => ['guide-held', 'guide-due', 'guide-keys'].filter((k) => s.meta.get(k) !== undefined);
    const first = await build(
      p.dbPath,
      {
        account: true,
        run: async (o) => (asked(o).kind === 'parts' ? reply('I cannot write that.') : writer(o)),
      },
      kept,
    );
    expect(first.seen).toEqual(['guide-held', 'guide-due', 'guide-keys']);
    const store = new Store(p.dbPath);
    new NoteTree(store).clear();
    expect(kept(store)).toEqual([]);
    store.close();
    const next = await build(p.dbPath);
    expect(next.asked[0].kind).toBe('opening');
  });

  it('hangs recorded decisions on the parts that are there after writing paragraphs anew', async () => {
    const p = await project();
    // Each decision names no file the index holds, so it hangs on the part whose name it speaks of.
    const record = (id: string, title: string) =>
      decisionRecord({
        id,
        episode: 'commit:d1',
        title,
        statement: title,
        status: 'implemented',
        evidence: [],
        anchors: [],
      });
    await build(p.dbPath, {}, (s) => {
      s.decisions.putDecisions({ id: 'ep', hash: 'h' }, [
        record('money', 'Refunding money is done by hand'),
        record('vans', 'Shipping boxes leaves at noon'),
      ]);
      attachDecisions(s);
    });
    rmSync(join(p.dbPath, '..', 'p', 'src/shipper.py'));
    p.write('src/refunds.py', 'def refund(x):\n    return x\n');
    await p.sync();
    const after = await build(
      p.dbPath,
      {
        run: async (o) =>
          asked(o).kind === 'refresh'
            ? reply(
                `${sameReply(String(o.messages[0].content))}\n=== new part: Refunding money\nPeople say: money back\nFiles: src/refunds.py\n\nRefunds start in \`src/refunds.py\`.`,
              )
            : writer(o),
      },
      (s) => Object.fromEntries([...s.topics.decisionTopicIds()].map(([d, t]) => [d, [...t]])),
    );
    expect(after.seen).toEqual({ money: ['refunding-money'] });
  });

  it('takes recorded decisions off a part that left, when nothing else changed the parts', async () => {
    const p = await project();
    await build(p.dbPath, {}, (s) => {
      s.decisions.putDecisions({ id: 'ep', hash: 'h' }, [
        decisionRecord({
          id: 'vans',
          episode: 'commit:d1',
          title: 'Shipping boxes leaves at noon',
          statement: 'Shipping boxes leaves at noon',
          status: 'implemented',
          evidence: [],
          anchors: [],
        }),
      ]);
      attachDecisions(s);
    });
    const hung = (s: Store) => [...s.topics.decisionTopicIds()].flatMap(([, topics]) => [...topics]);
    expect((await build(p.dbPath, {}, hung)).seen).toEqual(['shipping-boxes']);
    rmSync(join(p.dbPath, '..', 'p', 'src/shipper.py'));
    await p.sync();
    expect((await build(p.dbPath, {}, hung)).seen).toEqual([]);
  });
});
