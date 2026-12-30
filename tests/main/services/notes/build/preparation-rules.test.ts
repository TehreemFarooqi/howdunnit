import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../../../../../src/main/brain/index/store';
import { EntryRepo } from '../../../../../src/main/brain/index/store/entries';
import { attachDecisions } from '../../../../../src/main/brain/understand/map';
import { importantFiles } from '../../../../../src/main/brain/understand/important-files';
import { loadStaleReasons, saveStaleReasons } from '../../../../../src/main/brain/understand/refresh';
import { WHY_HEADING } from '../../../../../src/main/brain/understand/page-limits';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import { buildNotes } from '../../../../../src/main/services/notes/build/orchestrator';
import type { BuildProgress, NotesBuildDeps, NotesLlm } from '../../../../../src/main/services/notes/build/types';
import { extractModelFor } from '../../../../../src/shared/models';
import { decisionRecord, seed } from '../../../../helpers/decision-mining';
import { fakeEmbedder } from '../../../../helpers/fake-embedder';
import {
  chaptersText,
  codeStore,
  guideAgent,
  openingText,
  partText,
  PARTS,
  sentencesFor,
  type GuideCall,
  type GuideScript,
} from '../../../../helpers/guide-agent';
import { outOfDate } from '../../../../helpers/changed';
import { rawSql } from '../../../../helpers/raw-sql';
import { SECRET_SHAPES } from '../../../../helpers/secret-shapes';
import { buildDeps, instantClock, MODEL } from '../../../../helpers/staged-agent';

// The rules a preparation holds whatever writes the notes: what goes to the provider and into the logs, what is stored
// and how, what a call may spend, what the card shows and where the record of a decision appears.

const stores: Store[] = [];
let store: Store;
beforeEach(() => {
  store = codeStore();
  stores.push(store);
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  vi.restoreAllMocks();
});

async function prepare(script: GuideScript = {}, over: Partial<NotesBuildDeps> = {}, into: Store = store) {
  const agent = guideAgent(script);
  const progress: BuildProgress[] = [];
  const out = await buildNotes(
    buildDeps(into, { run: agent.run, onProgress: (p) => progress.push(structuredClone(p)), ...over }),
  );
  return { out, agent, progress, rows: progress.at(-1)?.rows ?? [] };
}

const tree = (): NoteTree => new NoteTree(store);
const names = (p: BuildProgress): string[] => p.rows.map((r) => r.name);
const refused = (status: number, headers?: Record<string, string>) =>
  Object.assign(new Error('refused'), { statusCode: status, ...(headers ? { responseHeaders: headers } : {}) });

describe('what goes to the provider and to the log', () => {
  it('sends every call with the provider, key and address the person set, and the notes model but for reading', async () => {
    seed(store);
    const llm: NotesLlm = {
      provider: 'openai',
      model: 'm',
      apiKey: 'k',
      baseURL: 'http://example.test',
      pricing: 'unknown',
    };
    const { agent } = await prepare({}, { llm: () => llm, currentProvider: () => 'openai' });
    expect(new Set(agent.kinds())).toEqual(new Set(['files', 'opening', 'parts', 'chapters', 'mining']));
    for (const c of agent.calls) {
      expect(c.opts).toMatchObject({ provider: 'openai', apiKey: 'k', baseURL: 'http://example.test' });
      expect(c.opts.model).toBe(c.kind === 'files' || c.kind === 'mining' ? extractModelFor('openai', 'm') : 'm');
    }
    expect(tree().node('system')?.model).toBe('m');
  });

  it('logs no text of a reply, of a model that fails, or of the provider', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const marker = 'UniqueMarkerZx';
    const embedder = async () => ({
      ...fakeEmbedder(),
      embed: async (): Promise<Float32Array> => {
        throw new Error(`${marker} from the model`);
      },
    });
    await prepare(
      {
        reply: (c) => (c.kind === 'parts' ? `## ${marker}\n\n${marker}` : c.kind === 'files' ? marker : undefined),
      },
      { embedder },
    );
    const other = codeStore();
    stores.push(other);
    await prepare(
      {
        reply: () => {
          throw Object.assign(new Error(`${marker} raw provider text`), { statusCode: 500 });
        },
      },
      {},
      other,
    );
    const logged = spies.flatMap((s) => s.mock.calls).map((c) => c.map(String).join(' '));
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join('\n')).not.toContain(marker);
  });

  it('takes every secret shape out of what it stores, the project name included', async () => {
    const generic = ['Zq8W', 'k3Lp9XvT2mNb', '5RyH7dFc1AeJ4uGs'].join('');
    const shapes = Object.values(SECRET_SHAPES);
    const said = [...shapes.map((s, i) => `Value ${i} is ${s} in use.`), `Setting apiKey = "${generic}" here.`].join(
      '\n',
    );
    const listed = PARTS.map((p, i) => ({ ...p, title: i === 0 ? `${p.title} ${shapes[0]}` : p.title }));
    await prepare(
      {
        parts: listed,
        reply: (c) => {
          if (c.kind === 'files') return sentencesFor(c.message).replace('holds numbered lines', said.split('\n')[0]);
          if (c.kind === 'opening') return openingText(listed).replace('Work comes in', `${said}\n\nWork comes in`);
          if (c.kind === 'parts') return c.titles.map((t) => partText(t, said)).join('\n\n');
          if (c.kind === 'chapters') return chaptersText().replaceAll('\n\nAbout', `\n\n${said}\n\nAbout`);
          return undefined;
        },
      },
      { projectName: `parcels ${shapes[1]}` },
    );
    const tables = rawSql(
      store,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'notes%' OR name LIKE 'note_%' OR name LIKE 'topic%' OR name LIKE 'entries%')",
    ).all() as { name: string }[];
    const dump = tables
      .flatMap((t) => rawSql(store, `SELECT * FROM "${t.name}"`).all() as Record<string, unknown>[])
      .flatMap((row) => Object.values(row).filter((v) => typeof v === 'string'))
      .join('\n');
    expect(tree().node('settings')).toBeDefined();
    expect(dump).toContain('REDACTED');
    for (const s of [...shapes, generic]) expect(dump, s.slice(-20)).not.toContain(s.slice(-20));
  });
});

describe('stops, waits and failures of the stages', () => {
  it.each(['files', 'parts'] as const)(
    'waits as long as the provider asks before the next of the %s calls',
    async (kind) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const clock = instantClock();
      const at: number[] = [];
      let refusedOnce = false;
      const { out } = await prepare(
        {
          reply: (c) => {
            if (c.kind !== kind) return undefined;
            at.push(clock.t);
            if (refusedOnce) return undefined;
            refusedOnce = true;
            throw refused(429, { 'retry-after': '30' });
          },
        },
        { clock },
      );
      expect(out.reason).toBe('finished');
      expect(at.at(-1)! - at[0]).toBeGreaterThanOrEqual(30_000);
    },
  );

  it('stops the guide when the files throw, and throws once both have settled', async () => {
    // Reading the line history from Git would hold the build open too, for as long as Git takes.
    vi.spyOn(store.fileTable, 'anyFile').mockReturnValue(undefined);
    let thrown!: () => void;
    const filesThrew = new Promise<void>((resolve) => (thrown = resolve));
    vi.spyOn(EntryRepo.prototype, 'put').mockImplementation(() => {
      thrown();
      throw new Error('disk full');
    });
    let returned = false;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    let asked!: () => void;
    const openingAsked = new Promise<void>((resolve) => (asked = resolve));
    const agent = guideAgent({
      // The files are answered only while the opening is out: stopped before that, it is never asked for.
      onCall: async (c) => {
        if (c.kind === 'files') await openingAsked;
        if (c.kind !== 'opening') return;
        asked();
        await gate;
      },
    });
    const running = buildNotes(buildDeps(store, { run: agent.run })).finally(() => (returned = true));
    const rejected = expect(running).rejects.toThrow('disk full');
    await filesThrew;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(returned).toBe(false);
    open();
    await rejected;
    expect(agent.kinds()).not.toContain('parts');
    expect(agent.kinds()).not.toContain('chapters');
  });
});

describe('storing a note and the state of its part', () => {
  const state = () => ({
    notes: (rawSql(store, 'SELECT id, text FROM notes ORDER BY id').all() as object[]).map((r) => ({ ...r })),
    sections: rawSql(store, 'SELECT note_id FROM note_sections_fts ORDER BY note_id').all().length,
    anchors: store.anchors.all().length,
    topics: store.topics.all().map((t) => [t.id, t.status, t.title]),
    held: store.meta.get('guide-held'),
    due: store.meta.get('guide-due'),
  });

  it('leaves no note, no anchor and the old topic state when storing a part fails inside', async () => {
    const real = store.topics.setTopicState.bind(store.topics);
    vi.spyOn(store.topics, 'setTopicState').mockImplementation((id, s) => {
      if (s.status === 'written') throw new Error('disk full');
      real(id, s);
    });
    await expect(prepare()).rejects.toThrow('disk full');
    expect(tree().node('queue')).toBeUndefined();
    expect(tree().node('system')).toBeUndefined();
    expect(rawSql(store, "SELECT 1 FROM note_sections_fts WHERE note_id IN ('queue', 'system')").all()).toEqual([]);
    expect(rawSql(store, "SELECT 1 FROM note_files WHERE note_id IN ('queue', 'system')").all()).toEqual([]);
    expect(store.anchors.all().filter((a) => a.noteId !== 'settings')).toEqual([]);
    expect(store.meta.get('guide-held')).toBeDefined();
    expect(store.topics.all().map((t) => t.status)).toEqual(PARTS.map(() => 'planned'));
  });

  it.each(['a first build', 'a guide written anew'])(
    'changes nothing when storing the opening of %s fails inside',
    async (which) => {
      if (which === 'a guide written anew') {
        await prepare();
        // The next preparation asks for an opening again: the one on record names no part.
        tree().put({ ...tree().node('system')!, text: 'An older overview.' });
      }
      const before = state();
      const real = store.meta.set.bind(store.meta);
      vi.spyOn(store.meta, 'set').mockImplementation((key, value) => {
        if (key === 'guide-due') throw new Error('disk full');
        real(key, value);
      });
      const listed = PARTS.map((p) => ({ ...p, title: `New ${p.title}` }));
      await expect(prepare({ parts: listed })).rejects.toThrow('disk full');
      expect(state()).toEqual(before);
    },
  );
});

describe('what a preparation may spend', () => {
  it('gives every call one step and the output limit of its kind', async () => {
    seed(store);
    const { agent } = await prepare();
    const sent = new Map(agent.calls.map((c) => [c.kind, [c.opts.maxSteps, c.opts.maxOutputTokens]]));
    expect(Object.fromEntries(sent)).toEqual({
      files: [1, 48_000],
      opening: [1, 48_000],
      parts: [1, 48_000],
      chapters: [1, 48_000],
      mining: [1, 4_000],
    });
  });

  it('counts no figure for a call that failed after a step whose cost is not known', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const out = await buildNotes(
      buildDeps(store, {
        run: async (o) => {
          const usage = { inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
          o.onStep?.({ stepNumber: 0, text: '', toolCalls: [], usage: { ...usage, estimatedCost: null } });
          throw refused(401);
        },
      }),
    );
    expect(out.reason).toBe('error');
    expect(Number.isFinite(out.spentUsd)).toBe(false);
  });

  it('hands no call a tool: the model reads what it is given and writes nothing', async () => {
    seed(store);
    const { agent } = await prepare();
    for (const c of agent.calls) expect(c.opts.tools ?? {}).toEqual({});
  });

  it('remembers the important files the guide was written with', async () => {
    await prepare();
    expect(JSON.parse(store.meta.get('map-seen')!)).toEqual(importantFiles(store));
  });

  it.each([
    ['known', null, false, true],
    ['free', null, true, false],
    ['unknown', null, true, false],
    ['known', 0.5, true, true],
  ] as const)('with %s pricing and a call that reports %s as its cost', async (pricing, stepCost, finite, priced) => {
    const { out, progress } = await prepare(
      { stepCost: pricing === 'known' ? stepCost : null },
      { llm: () => ({ provider: 'anthropic', model: MODEL, apiKey: 'k', pricing }) },
    );
    expect(Number.isFinite(out.spentUsd)).toBe(finite);
    if (pricing !== 'known') expect(out.spentUsd).toBe(0);
    expect(progress.every((p) => p.priced === priced)).toBe(true);
  });
});

describe('what the card is told', () => {
  it('lists no row for the history where no model can read it', async () => {
    const { progress } = await prepare(
      {},
      {
        llm: () => ({ provider: 'ollama', model: ' ', apiKey: 'k', pricing: 'free' }),
        currentProvider: () => 'ollama',
      },
    );
    expect(names(progress[0])).toEqual(['map', 'pages', 'files']);
  });

  it('gives times left for a first build, and none for a later one', async () => {
    const first = await prepare();
    expect(first.progress.every((p) => p.estimated === true)).toBe(true);
    tree().setStatus('deploy', 'stale', 5000);
    const again = await prepare();
    expect(again.progress.length).toBeGreaterThan(0);
    expect(again.progress.every((p) => p.estimated === false)).toBe(true);
  });

  it('counts a part that could not be written in its row', async () => {
    const { out, rows } = await prepare({
      reply: (c) =>
        c.kind === 'parts'
          ? c.titles
              .filter((t) => t !== 'Billing')
              .map((t) => partText(t))
              .join('\n\n')
          : undefined,
    });
    expect(out.dropped).toEqual(['billing']);
    expect(rows.find((r) => r.name === 'pages')).toMatchObject({ state: 'done', done: 6, total: 6 });
  });

  it('takes away at ready the rows that never started', async () => {
    await prepare();
    store.meta.set('overview-final', '0');
    const { progress } = await prepare();
    expect(progress[0].rows.find((r) => r.name === 'pages')).toBeDefined();
    const ready = progress.findIndex((p) => p.ready);
    expect(ready).toBeGreaterThan(-1);
    for (const p of progress.slice(ready)) expect(p.rows.some((r) => r.state === 'waiting')).toBe(false);
  });

  it('marks the notes as not final from the moment the files begin', async () => {
    await prepare();
    expect(store.meta.get('overview-final')).toBe('1');
    store.entries.removeOfFile('src/app.ts');
    const seen: Array<string | undefined> = [];
    await prepare({ onCall: (c: GuideCall) => c.kind === 'files' && seen.push(store.meta.get('overview-final')) });
    expect(seen).toEqual(['0']);
  });
});

describe('why it is this way', () => {
  const add = (id: string, statement: string): void =>
    store.decisions.putDecisions({ id: `ep-${id}`, hash: id }, [
      decisionRecord({
        id,
        episode: `commit:${id}`,
        title: `Decision ${id}`,
        statement,
        reason: 'It was simpler.',
        alternatives: [],
        anchors: ['src/queue.ts'],
        evidence: [],
        status: 'implemented',
        decidedAt: Date.UTC(2026, 9, 5),
      }),
    ]);
  const why = () => tree().node('queue')!;

  const noReader = {
    llm: () => ({ provider: 'ollama', model: ' ', apiKey: 'k', pricing: 'free' }) as NotesLlm,
    currentProvider: () => 'ollama',
  };

  it.each([
    ['', {}],
    [', also where no model reads the history', noReader],
  ])('is built from the records on hand, which no writer is given%s', async (_name, over) => {
    add('d-early', 'Retries use backoff.');
    const { agent } = await prepare({}, over);
    for (const c of agent.calls)
      expect(`${c.message}${String(c.opts.instructions)}`).not.toContain('Retries use backoff');
    expect(why().text).toContain(
      `## ${WHY_HEADING}\n**Decision d-early** (decided 5 October 2026). Retries use backoff. It was simpler.`,
    );
    expect(why().history).toEqual([{ type: 'decision', id: 'd-early' }]);
    expect(tree().node('app')!.text).not.toContain(WHY_HEADING);
  });

  it('holds at ready a record that came in while its part was being stored', async () => {
    let titled = 0;
    let historyRead = false;
    let atReady: string | undefined;
    await buildNotes(
      buildDeps(store, {
        run: guideAgent().run,
        redact: async (texts) => {
          // The project's name is redacted once for the opening and then by each call that stores parts, after their
          // records were read.
          if (texts.length === 1 && texts[0] === 'example' && ++titled === 2) {
            await vi.waitFor(() => expect(historyRead).toBe(true));
            add('d-late', 'Jobs are claimed one at a time.');
            attachDecisions(store);
          }
          return texts;
        },
        onProgress: (p) => {
          historyRead ||= p.rows.some((r) => r.name === 'decisions' && r.state === 'done');
          if (p.ready) atReady ??= why().text;
        },
      }),
    );
    expect(atReady).toContain('**Decision d-late**');
  });

  it.each(['first', 'later'])(
    'is built again for a part already stored when the %s pass over the history adds a record',
    async (pass) => {
      seed(store);
      // Conversations are read by the later pass, commits by the first.
      store.history.replaceExchanges('/h/late.jsonl', 'late', [
        {
          seq: 0,
          ts: Date.UTC(2026, 9, 6),
          userLocator: 'late#u0',
          replyLocator: 'late#r0',
          userText: 'We keep the xylophone retries in memory because it is simpler than a table for them, we decided.',
          replyText: 'Agreed, in memory.',
          progressText: '',
          flags: ['choice'],
        },
      ]);
      store.files.putFile({
        path: '/h/late.jsonl',
        kind: 'session',
        size: 1,
        mtimeMs: 1,
        present: true,
        info: JSON.stringify({ sessionId: 'late', included: true }),
      });
      let calls = 0;
      let added = false;
      const { out } = await prepare({
        onCall: async (c) => {
          if (c.kind !== 'mining') return;
          calls++;
          const later = c.message.includes('xylophone');
          if (added || (pass === 'later') !== later) return;
          await vi.waitFor(() => expect(tree().node('queue')).toBeDefined());
          added = true;
          add('d-late', 'Jobs are claimed one at a time.');
        },
      });
      expect(out.reason).toBe('finished');
      expect(calls).toBeGreaterThan(0);
      expect(added).toBe(true);
      expect(why().text).toContain('**Decision d-late**');
      expect(why().history).toEqual([{ type: 'decision', id: 'd-late' }]);
    },
  );

  it('forgets why a page was marked out of date once it is written again, part and settings page', async () => {
    await prepare();
    outOfDate(store, 'queue');
    // One chapter's paragraph: all four would be so much of the guide that it is written anew.
    tree().setStatus('settings', 'stale', 5000);
    rawSql(store, "UPDATE guide_anchors SET hash = 'before' WHERE note_id = 'settings' AND para = 0").run();
    saveStaleReasons(store, {
      stale: [
        { id: 'queue', because: ['src/queue.ts changed'] },
        { id: 'settings', because: ['src/app.ts changed'] },
      ],
      dropped: [],
    } as never);
    expect(Object.keys(loadStaleReasons(store))).toEqual(['queue', 'settings']);
    const { out } = await prepare();
    expect(out.reason).toBe('finished');
    expect(loadStaleReasons(store)).toEqual({});
  });
});
