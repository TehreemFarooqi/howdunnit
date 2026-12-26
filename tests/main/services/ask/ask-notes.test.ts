import { tempDir } from '../../../helpers/temp';
import { RULES_MEETING } from '../../../../src/main/brain/answer/prompt';

import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as PipelineModule from '../../../../src/main/brain/answer/pipeline';
import { prepareAsk } from '../../../../src/main/brain/answer/pipeline';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import type { LlmProvider } from '../../../../src/main/services/llm/provider';
import type { AnswerDone, LlmEvent, LlmRequest, Reference } from '../../../../src/shared/types';
import { createFixtureProject, type Fixture } from '../../../helpers/fixture-project';

vi.mock('../../../../src/main/brain/answer/pipeline', async (orig) => {
  const actual = await orig<typeof PipelineModule>();
  return { ...actual, prepareAsk: vi.fn(actual.prepareAsk) };
});
vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false },
  safeStorage: {},
  dialog: {},
  shell: {},
  ipcMain: { handle: vi.fn() },
  BrowserWindow: class {},
}));

import { MSG_UNKNOWN_PROJECT, askQuestion, type AskDeps, type AskSink } from '../../../../src/main/services/ask/ask';
import { topicSearchForProject } from '../../../../src/main/services/meeting/conversation-search';
import { runAnswer } from '../../../../src/main/services/ask/answer-runner';
import { PREPARE_FIRST } from '../../../../src/main/services/project/consent-text';
import type { Found } from '../../../../src/main/brain/answer/given';
import { setup } from '../../../helpers/meeting-service';

let fx: Fixture;
let dbPath: string;
beforeAll(async () => {
  fx = createFixtureProject(tempDir('ask-notes-'));
  dbPath = join(fx.base, 'index.db');
  await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath, claudeDir: fx.claudeDir });
});

const Q = 'Where do we claim jobs from the queue?';

function seed(o: { consent?: { on: boolean } | null; notes?: boolean } = {}): void {
  const s = new Store(dbPath);
  const tree = new NoteTree(s);
  tree.clear();
  s.meta.set('notes-consent', o.consent ? JSON.stringify({ on: o.consent.on, history: true }) : '');
  if (o.notes !== false) {
    const base = { links: [], related: [], status: 'ok', model: 'm' };
    tree.put(
      {
        id: 'system',
        kind: 'system',
        parent: null,
        title: 'Overview',
        text: '## What it is\nA billing job service.',
        ...base,
      },
      Date.UTC(2026, 10, 1),
    );
    tree.attachChild(
      'system',
      {
        id: 'claiming',
        kind: 'feature',
        title: 'Claiming jobs',
        text: '## What it does\nWorkers claim jobs from the queue with SKIP LOCKED.',
        ...base,
      },
      Date.UTC(2026, 10, 2),
    );
  }
  s.close();
}
afterEach(() => seed({ notes: false, consent: null }));

function stub(
  id: string,
  o: { text?: string; native?: boolean; cite?: string[]; seen?: LlmRequest[] } = {},
): LlmProvider {
  return {
    id,
    displayName: id,
    needsApiKey: false,
    capabilities: {
      nativeCitations: o.native ?? true,
      promptCaching: false,
      streaming: true,
      toolUse: true,
      strictTools: false,
      cachedAgentSteps: false,
      storeOptOut: false,
    },
    listModels: async () => [],
    verify: async () => ({ ok: true }),
    async *stream(req): AsyncIterable<LlmEvent> {
      o.seen?.push(req);
      yield { type: 'delta', text: o.text ?? 'Answer.' };
      if (o.cite) yield { type: 'citation', blockIds: o.cite };
      yield { type: 'usage', inputTokens: 10, outputTokens: 5 };
      yield { type: 'done', end: 'complete' };
    },
  };
}

function run(
  provider: LlmProvider,
  heard?: string[],
  question = Q,
  workingContext?: string[],
  over: Partial<AskDeps> = {},
): Promise<{ refs: Reference[]; done: AnswerDone | null; error: string | null }> {
  const out = { refs: [] as Reference[], done: null as AnswerDone | null, error: null as string | null };
  const sink: AskSink = {
    delta: () => {},
    reference: (r) => out.refs.push(r),
    done: (d) => (out.done = d),
    error: (m) => (out.error = m),
  };
  const deps: AskDeps = {
    project: () => ({ path: fx.project }),
    indexPath: () => dbPath,
    settings: () => ({ llm: { provider: provider.id, model: 'm', maxTokens: 700 } }),
    capabilities: () => provider.capabilities,
    cancel: () => {},
    isIndexing: () => false,
    run: (s, request) =>
      runAnswer(s, request, {
        providerId: provider.id,
        getProvider: () => provider,
        contextFor: () => ({ apiKey: null }),
        stallMs: 15_000,
        stallCheckMs: 3_000,
      }),
    ...over,
  };
  return askQuestion(
    { projectId: 'p1', question, sink, ...(heard ? { heard } : {}), ...(workingContext ? { workingContext } : {}) },
    deps,
  ).then(() => out);
}

const noteDocs = (r: LlmRequest) => (r.documents ?? []).filter((d) => d.kind === 'note');
const titles = (r: LlmRequest) => (r.documents ?? []).map((d) => d.title);
const OVERVIEW = expect.stringMatching(/^Overview of /);
const EXPLAINED = 'Explanations that fit the question';
const HISTORY = "From the project's history";

/** What a lookup of the project would give: one explanation and one piece of code. */
const found = (): Found => ({
  hits: [
    {
      rel: 'src/queue.ts',
      l0: 1,
      l1: 3,
      kind: 'code',
      names: [],
      scope: '',
      text: 'claimNextJob()',
      score: 1,
      why: 'direct',
    },
  ],
  passages: [
    {
      noteId: 'claiming',
      chapter: 'Claiming jobs',
      head: 'Claiming jobs',
      text: 'Workers claim.',
      order: 0,
      files: [],
    },
  ],
  places: [],
  counts: '',
  behind: () => [],
});

describe('notes in typed answers: the provider rule', () => {
  it('sends the notes when consent is on and the answering provider is the consented one', async () => {
    seed({ consent: { on: true } });
    const seen: LlmRequest[] = [];
    await run(stub('anthropic', { seen }));
    expect(seen).toHaveLength(1);
    expect(noteDocs(seen[0]).map((d) => d.title)).toEqual([OVERVIEW]);
    expect(seen[0].documents![0].kind).toBe('note');
  });

  it('builds the request once', async () => {
    seed({ consent: { on: true } });
    vi.mocked(prepareAsk).mockClear();
    await run(stub('anthropic'));
    expect(prepareAsk).toHaveBeenCalledTimes(1);
  });

  it('sends the notes to a provider that is not the one named in older consent records', async () => {
    seed({ consent: { on: true } });
    const seen: LlmRequest[] = [];
    await run(stub('openai', { seen }));
    expect(noteDocs(seen[0]).length).toBe(1);
  });

  it('refuses a question, with no model call, when consent is off or missing', async () => {
    for (const consent of [{ on: false }, null]) {
      seed({ consent });
      const seen: LlmRequest[] = [];
      const out = await run(stub('anthropic', { seen }));
      expect(out.error).toBe(PREPARE_FIRST);
      expect(out.done).toBeNull();
      expect(seen).toEqual([]);
    }
  });
});

describe('notes in typed answers: requests and references', () => {
  it('a folder without notes is refused, whether consent is off or on, and no model is called', async () => {
    for (const consent of [null, { on: true }]) {
      seed({ notes: false, consent });
      const seen: LlmRequest[] = [];
      const out = await run(stub('anthropic', { seen }));
      expect(out.error).toBe(PREPARE_FIRST);
      expect(seen).toEqual([]);
    }
  });

  const looked = { lookup: async () => found() };

  it('a native citation of an explanation becomes a note reference', async () => {
    seed({ consent: { on: true } });
    const out = await run(stub('anthropic', { cite: ['S2'] }), undefined, Q, undefined, looked);
    expect(out.done?.references).toEqual([
      { kind: 'note', blockId: 'S2', noteId: 'claiming', title: 'Claiming jobs', updatedAt: Date.UTC(2026, 10, 2) },
    ]);
    expect(out.refs.map((r) => r.kind)).toEqual(['note']);
  });

  it('a labelled [S#] on a note block becomes a note reference for providers without native citations', async () => {
    seed({ consent: { on: true } });
    const provider = stub('anthropic', { native: false, text: 'Workers claim jobs [S2].' });
    const out = await run(provider, undefined, Q, undefined, looked);
    expect(out.done?.references.map((r) => r.kind)).toEqual(['note']);
  });

  it('a meeting question gets the notes too, with the heard text where it was', async () => {
    seed({ consent: { on: true } });
    const seen: LlmRequest[] = [];
    await run(stub('anthropic', { seen }), [Q]);
    expect(noteDocs(seen[0]).length).toBe(1);
    expect(seen[0].messages[0].content).toContain('MEETING TRANSCRIPT');
    expect(seen[0].system[0].text).toContain(RULES_MEETING);
  });
});

describe('history lane and total request builder', () => {
  it('a question matching a feature note and a history session gets both, and the plain code lane is skipped', async () => {
    seed({ consent: { on: true } });
    const seen: LlmRequest[] = [];
    await run(stub('anthropic', { seen }), undefined, 'Why do we claim jobs from the queue?');
    const docs = seen[0].documents!;
    expect(docs.some((d) => d.kind === 'note')).toBe(true);
    const past = docs.find((d) => d.title === HISTORY)!;
    expect(past.blocks.some((b) => b.text.includes(fx.historyTitle))).toBe(true);
  });

  it('a question that is not a why question gets history only as a supplement, after every other document', async () => {
    seed({ consent: { on: true } });
    const seen: LlmRequest[] = [];
    await run(stub('anthropic', { seen }));
    const kinds = seen[0].documents!.map((d) => d.kind);
    const firstHistory = kinds.indexOf('history');
    if (firstHistory >= 0) expect(kinds.slice(firstHistory).every((k) => k === 'history')).toBe(true);
  });

  it('a question only a note covers is put to whichever provider answers', async () => {
    seed({ consent: { on: true } });
    const s = new Store(dbPath);
    new NoteTree(s).attachChild('system', {
      id: 'frob',
      kind: 'feature',
      title: 'Frobnication',
      text: '## What\nFrobnicate the widgets.',
      links: [],
      related: [],
      status: 'ok',
      model: 'm',
    });
    s.close();
    const seen: LlmRequest[] = [];
    const lookup = async (): Promise<Found> => ({
      ...found(),
      hits: [],
      passages: [
        {
          noteId: 'frob',
          chapter: 'Frobnication',
          head: 'Frobnication',
          text: 'Frobnicate the widgets.',
          order: 0,
          files: [],
        },
      ],
    });
    const out = await run(stub('openai', { seen }), undefined, 'frobnicate widgets', undefined, { lookup });
    expect(seen).toHaveLength(1);
    expect(noteDocs(seen[0]).map((d) => d.title)).toEqual([OVERVIEW, EXPLAINED]);
    expect(JSON.stringify(noteDocs(seen[0]))).toContain('Frobnicate the widgets.');
    expect(out.done?.notFound).toBeNull();
  });

  it('consent off sends nothing to the provider', async () => {
    seed({ consent: { on: false } });
    const seen: LlmRequest[] = [];
    const out = await run(stub('anthropic', { seen }));
    expect(out.error).toBe(PREPARE_FIRST);
    expect(seen).toEqual([]);
  });

  it('a prepared project is asked even when nothing in the index matches: the notes are always sent, so the model is called', async () => {
    seed({ consent: { on: true } });
    const seen: LlmRequest[] = [];
    const out = await run(stub('anthropic', { seen }), undefined, 'zebra xylophone quartz');
    expect(out.error).toBeNull();
    expect(seen).toHaveLength(1);
    expect(noteDocs(seen[0]).length).toBeGreaterThan(0);
  });
});

describe('working context in meeting answers', () => {
  function seedTwo(consent: { on: boolean } | null): void {
    seed({ consent });
    const s = new Store(dbPath);
    new NoteTree(s).attachChild(
      'system',
      {
        id: 'billing',
        kind: 'feature',
        title: 'Billing invoices',
        text: '## What it does\nBilling creates invoices every month.',
        links: [],
        related: [],
        status: 'ok',
        model: 'm',
      },
      Date.UTC(2026, 10, 3),
    );
    s.close();
  }

  it('sends the same overview first whatever the working context (stable for prompt caching)', async () => {
    seedTwo({ on: true });
    const seen: LlmRequest[] = [];
    for (const context of [undefined, ['billing'], ['claiming']])
      await run(stub('anthropic', { seen }), ['we talk about claiming'], Q, context);
    expect(seen).toHaveLength(3);
    for (const r of seen) expect(r.documents![0]).toEqual(seen[0].documents![0]);
    expect(seen[0].documents![0].cacheable).toBe(true);
  });

  it('no consent means no working context reaches any provider: the question is refused', async () => {
    seedTwo(null);
    const seen: LlmRequest[] = [];
    const out = await run(stub('anthropic', { seen }), ['we talk about claiming'], Q, ['billing']);
    expect(out.error).toBe(PREPARE_FIRST);
    expect(seen).toEqual([]);
  });

  it('no notes at all means no working context: the question is refused', async () => {
    seed({ consent: { on: true }, notes: false });
    const seen: LlmRequest[] = [];
    const out = await run(stub('anthropic', { seen }), ['we talk about claiming'], Q, ['billing']);
    expect(out.error).toBe(PREPARE_FIRST);
    expect(seen).toEqual([]);
  });
});

describe('typed answers come from the notes alone', () => {
  async function runWith(question = Q): Promise<{ seen: LlmRequest[]; traces: unknown[] }> {
    seed({ consent: { on: true } });
    const seen: LlmRequest[] = [];
    const traces: unknown[] = [];
    const p = stub('anthropic', { seen });
    const sink: AskSink = { delta: () => {}, reference: () => {}, done: () => {}, error: () => {} };
    await askQuestion(
      { projectId: 'p1', question, sink },
      {
        project: () => ({ path: fx.project }),
        indexPath: () => dbPath,
        settings: () => ({ llm: { provider: 'anthropic', model: 'm', maxTokens: 700 } }),
        capabilities: () => p.capabilities,
        cancel: () => {},
        isIndexing: () => false,
        run: (s, request, trace) => {
          traces.push(trace);
          return runAnswer(s, request, {
            providerId: 'anthropic',
            getProvider: () => p,
            contextFor: () => ({ apiKey: null }),
            stallMs: 15_000,
            stallCheckMs: 3_000,
          });
        },
      },
    );
    return { seen, traces };
  }

  it('sends no repository code and passes the trace to the run', async () => {
    const { seen, traces } = await runWith();
    expect((seen[0].documents ?? []).some((d) => d.kind === 'code')).toBe(false);
    expect((seen[0].documents ?? []).some((d) => d.kind === 'note')).toBe(true);
    expect(traces[0]).toMatchObject({ coverage: 'covered' });
    expect(Object.keys(traces[0] as object)).not.toContain('codeHits');
  });
});

describe('the meeting working context at answer time', () => {
  const REFERENTS = ['claim', 'queue', 'SKIP', 'LOCKED'];

  function ask(
    question: string,
    extra: {
      workingContext?: string[];
      heard?: string[];
      onPrepared?: (p: { coverage: string; topicIds: string[] }) => void;
    },
  ): Promise<LlmRequest[]> {
    const seen: LlmRequest[] = [];
    const p = stub('anthropic', { seen });
    const sink: AskSink = { delta: () => {}, reference: () => {}, done: () => {}, error: () => {} };
    const deps: AskDeps = {
      project: () => ({ path: fx.project }),
      indexPath: () => dbPath,
      settings: () => ({ llm: { provider: 'anthropic', model: 'm', maxTokens: 700 } }),
      capabilities: () => p.capabilities,
      cancel: () => {},
      isIndexing: () => false,
      run: (s, request) =>
        runAnswer(s, request, {
          providerId: 'anthropic',
          getProvider: () => p,
          contextFor: () => ({ apiKey: null }),
          stallMs: 15_000,
          stallCheckMs: 3_000,
        }),
    };
    return askQuestion({ projectId: 'p1', question, sink, ...extra } as never, deps).then(() => seen);
  }

  it('hands no referents to the notes lookup, for a meeting question or a typed one: the question is searched as written', async () => {
    seed({ consent: { on: true } });
    vi.mocked(prepareAsk).mockClear();
    await ask(Q, { heard: [Q], referents: REFERENTS } as never);
    expect(Object.keys(vi.mocked(prepareAsk).mock.calls[0][1].notes!)).not.toContain('referents');
    vi.mocked(prepareAsk).mockClear();
    await ask(Q, {});
    expect(Object.keys(vi.mocked(prepareAsk).mock.calls[0][1].notes!)).not.toContain('referents');
  });

  it('askQuestion adds nothing to a typed request beyond what prepareAsk builds', async () => {
    seed({ consent: { on: true } });
    const seen = await ask(Q, {});
    const s = new Store(dbPath);
    const before = prepareAsk(s, {
      projectDir: fx.project,
      question: Q,
      model: 'm',
      maxTokens: 700,
      nativeCitations: true,
      notes: { workingContext: undefined },
    }).request!;
    s.close();
    expect(JSON.stringify(seen[0])).toBe(JSON.stringify(before));
  });

  it('a whole scripted meeting calls no provider and sends nothing before Ask', async () => {
    seed({ consent: { on: true } });
    // MeetingService has no provider seam: it cannot call a model at all. What this test can prove is that the topics
    // are found locally and that nothing reaches the network.
    const net = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('no network before Ask');
    });
    const real = { indexPath: () => dbPath, exists: () => true, open: (p: string) => new Store(p) };
    const found: Array<unknown> = [];
    let clock = 0;
    const { svc, handlers } = setup({
      overlayId: () => 1,
      now: () => (clock += 400),
      topicSearch: (text) => {
        const hits = topicSearchForProject('p1', text, real);
        found.push(...hits);
        return hits;
      },
    });
    await svc.start(1);
    handlers().onTurn({ kind: 'update', turnIndex: 0, text: 'how do workers claim' });
    handlers().onTurn({ kind: 'update', turnIndex: 0, text: 'how do workers claim jobs from the queue' });
    handlers().onTurn({ kind: 'end', turnIndex: 0, text: 'how do workers claim jobs from the queue' });
    handlers().onTurn({ kind: 'update', turnIndex: 1, text: 'and what about that' });
    svc.stop();
    expect(found.length).toBeGreaterThan(0);
    expect(net).not.toHaveBeenCalled();
  });
});

describe('what is looked up for a question', () => {
  it('goes with the question, with the heard turns as what was said before', async () => {
    seed({ consent: { on: true } });
    const seen: LlmRequest[] = [];
    const lookup = vi.fn(async () => found());
    await run(stub('anthropic', { seen }), ['Others: the queue', `Others: ${Q}`], Q, undefined, { lookup });
    expect(lookup).toHaveBeenCalledWith(
      dbPath,
      expect.anything(),
      { question: Q, turns: ['Others: the queue', `Others: ${Q}`] },
      undefined,
    );
    expect(titles(seen[0]).slice(0, 3)).toEqual([OVERVIEW, EXPLAINED, 'Code and settings']);
  });

  it('answers from the overview and the history when nothing could be looked up', async () => {
    seed({ consent: { on: true } });
    for (const lookup of [async () => null, async () => Promise.reject(new Error('x'))]) {
      const seen: LlmRequest[] = [];
      await run(stub('anthropic', { seen }), undefined, 'why do we claim jobs from the queue', undefined, { lookup });
      expect(titles(seen[0])).toEqual([OVERVIEW, HISTORY]);
    }
  });

  it('is not asked for without the agreement', async () => {
    seed({ consent: { on: false } });
    const lookup = vi.fn(async () => found());
    await run(stub('anthropic'), undefined, Q, undefined, { lookup });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('sends nothing when the agreement, the project or its index goes while the question waits', async () => {
    const gone: Array<[(deps: { removed: boolean }) => void, string]> = [
      [() => seed({ consent: { on: false } }), PREPARE_FIRST],
      [(d) => (d.removed = true), MSG_UNKNOWN_PROJECT],
    ];
    for (const [take, said] of gone) {
      seed({ consent: { on: true } });
      const state = { removed: false };
      const seen: LlmRequest[] = [];
      const out = await run(stub('anthropic', { seen }), undefined, Q, undefined, {
        project: () => (state.removed ? undefined : { path: fx.project }),
        lookup: async () => {
          take(state);
          return found();
        },
      });
      expect(out.error).toBe(said);
      expect(seen).toEqual([]);
    }
  });

  it('starts nothing when the question was cancelled while it waited', async () => {
    seed({ consent: { on: true } });
    let cancels = 0;
    const seen: LlmRequest[] = [];
    const out = await run(stub('anthropic', { seen }), undefined, Q, undefined, {
      cancelCount: () => cancels,
      lookup: async () => {
        cancels++;
        return found();
      },
    });
    expect([out.done, out.error, seen.length]).toEqual([null, null, 0]);
  });
});
