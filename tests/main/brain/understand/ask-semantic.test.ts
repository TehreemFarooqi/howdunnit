import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as PipelineModule from '../../../../src/main/brain/answer/pipeline';
import { prepareAsk } from '../../../../src/main/brain/answer/pipeline';
import type { Embedder } from '../../../../src/main/brain/embed/embedder';
import { Store } from '../../../../src/main/brain/index/store';
import { sectionKey } from '../../../../src/main/brain/retrieve/semantic';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { withoutSpeakerLabel } from '../../../../src/main/brain/meeting/transcript';
import type { Topic } from '../../../../src/main/brain/model/topic';
import { syncSectionVectors } from '../../../../src/main/brain/understand/section-vectors';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { createFixtureProject, type Fixture } from '../../../helpers/fixture-project';
import { fakeEmbedder } from '../../../helpers/fake-embedder';
import { tempDir } from '../../../helpers/temp';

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

import { cancelAnswer, runAnswer } from '../../../../src/main/services/ask/answer-runner';
import {
  SEMANTIC_ASK_MS,
  askQuestion,
  semanticForAsk,
  type AskDeps,
  type AskSink,
} from '../../../../src/main/services/ask/ask';
import { rawSql } from '../../../helpers/raw-sql';

let fx: Fixture;
let dbPath: string;
beforeAll(async () => {
  fx = createFixtureProject(tempDir('ask-semantic-'));
  dbPath = join(fx.base, 'index.db');
  await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath, claudeDir: fx.claudeDir });
});

const Q = 'Where do we claim jobs from the queue?';

function seed(o: { consent: boolean; notes?: boolean; vectors?: boolean }): void {
  const s = new Store(dbPath);
  const tree = new NoteTree(s);
  tree.clear();
  s.meta.set('notes-consent', o.consent ? JSON.stringify({ on: true, history: true }) : '');
  if (o.notes !== false) {
    const base = { links: [], related: [], status: 'ok', model: 'm' };
    tree.put({
      id: 'system',
      kind: 'system',
      parent: null,
      title: 'Overview',
      text: '## What it is\nA billing job service.',
      ...base,
    });
    tree.attachChild('system', {
      id: 'claiming',
      kind: 'feature',
      title: 'Claiming jobs',
      text: '## What it does\nWorkers claim jobs from the queue. alpha',
      ...base,
    });
    tree.attachChild('system', {
      id: 'billing',
      kind: 'feature',
      title: 'Billing',
      text: '## What it does\nInvoices are produced monthly. beta',
      ...base,
    });
    const topics: Topic[] = ['claiming', 'billing'].map((id) => ({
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
    s.topics.replaceMap(topics, [], []);
  }
  s.close();
}
afterEach(() => {
  seed({ consent: false, notes: false });
  vi.mocked(prepareAsk).mockClear();
});

function make(over: Partial<AskDeps> = {}) {
  const run = vi.fn(async (..._a: unknown[]) => undefined);
  const out = { error: null as string | null, done: 0, delta: 0 };
  const sink: AskSink = {
    delta: () => out.delta++,
    reference: () => {},
    done: () => out.done++,
    error: (m) => (out.error = m),
  };
  const deps: AskDeps = {
    project: () => ({ path: fx.project }),
    indexPath: () => dbPath,
    settings: () => ({ llm: { provider: 'anthropic', model: 'm', maxTokens: 700 } }),
    capabilities: () => ({ nativeCitations: true }),
    cancel: () => {},
    isIndexing: () => false,
    run,
    ...over,
  };
  return { deps, run, out, sink };
}
const notesArg = (): Record<string, unknown> | undefined =>
  (vi.mocked(prepareAsk).mock.calls.at(-1)?.[1] as { notes?: Record<string, unknown> }).notes;

describe('an Ask uses meaning for its page choice', () => {
  it('passes a typed question alone', async () => {
    seed({ consent: true });
    const semantic = vi.fn(async (_s: Store, _p: string, _t: string[]) => null as string[] | null);
    const { deps, sink } = make({ semantic });
    await askQuestion({ projectId: 'p1', question: Q, sink }, deps);
    expect(semantic).toHaveBeenCalledOnce();
    expect(semantic.mock.calls[0][1]).toBe('p1');
    expect(semantic.mock.calls[0][2]).toEqual([Q]);
  });

  it('passes a meeting question alone: the written-out question, not the heard turns', async () => {
    seed({ consent: true });
    const semantic = vi.fn(async (_s: Store, _p: string, _t: string[]) => null as string[] | null);
    const { deps, sink } = make({ semantic });
    const heard = [
      'Others: first one',
      'You: second one',
      'Others: third one',
      'You: fourth one',
      'Others: where do we claim jobs',
    ];
    await askQuestion({ projectId: 'p1', question: 'where do we claim jobs', heard, sink }, deps);
    expect(semantic.mock.calls[0][2]).toEqual(['where do we claim jobs']);
  });

  it('hands the section keys to the choice, and no meaning key for null or empty', async () => {
    seed({ consent: true });
    for (const [result, expected] of [
      [
        ['billing', 'claiming'],
        ['billing', 'claiming'],
      ],
      [null, undefined],
      [[], undefined],
    ] as const) {
      const { deps, sink } = make({ semantic: async () => (result ? [...result] : null) });
      await askQuestion({ projectId: 'p1', question: Q, sink }, deps);
      const notes = notesArg();
      expect(notes).toBeDefined();
      if (expected) expect(notes?.semanticSections).toEqual(expected);
      else expect('semanticSections' in (notes ?? {})).toBe(false);
    }
  });

  it('keeps going on keywords when the semantic step rejects', async () => {
    seed({ consent: true });
    const { deps, sink, run } = make({ semantic: async () => Promise.reject(new Error('x')) });
    await askQuestion({ projectId: 'p1', question: Q, sink }, deps);
    expect(run).toHaveBeenCalledOnce();
    expect('semanticSections' in (notesArg() ?? {})).toBe(false);
  });

  it('embeds nothing when the notes are not in use (no consent, or no notes)', async () => {
    const semantic = vi.fn(async () => null as string[] | null);
    seed({ consent: false });
    await askQuestion({ projectId: 'p1', question: Q, sink: make().sink }, make({ semantic }).deps);
    seed({ consent: true, notes: false });
    await askQuestion({ projectId: 'p1', question: Q, sink: make().sink }, make({ semantic }).deps);
    expect(semantic).not.toHaveBeenCalled();
  });

  it('an Ask replaced while it waited starts no model call and tells no window', async () => {
    seed({ consent: true });
    let cancels = 0;
    let release!: (v: string[] | null) => void;
    const late = new Promise<string[] | null>((r) => (release = r));
    const { deps, sink, run, out } = make({
      cancel: () => void cancels++,
      cancelCount: () => cancels,
      semantic: () => late,
    });
    const onPrepared = vi.fn();
    const first = askQuestion({ projectId: 'p1', question: Q, sink, onPrepared }, deps);
    cancels++; // a newer Ask (or a Stop, or a closed window) ran cancel meanwhile
    release(['claiming']);
    await first;
    expect(run).not.toHaveBeenCalled();
    expect(onPrepared).not.toHaveBeenCalled();
    expect(out).toEqual({ error: null, done: 0, delta: 0 });
  });

  it('with the real cancel, the later of two Asks is the only one that runs', async () => {
    seed({ consent: true });
    const { cancelAnswer, cancelledCount } = await import('../../../../src/main/services/ask/answer-runner');
    let release!: (v: string[] | null) => void;
    const late = new Promise<string[] | null>((r) => (release = r));
    let calls = 0;
    const semantic = (): Promise<string[] | null> => (calls++ === 0 ? late : Promise.resolve(null));
    const a = make({ cancel: cancelAnswer, cancelCount: cancelledCount, semantic });
    const b = make({ cancel: cancelAnswer, cancelCount: cancelledCount, semantic });
    const first = askQuestion({ projectId: 'p1', question: Q, sink: a.sink }, a.deps);
    const second = askQuestion({ projectId: 'p1', question: Q, sink: b.sink }, b.deps);
    release(null);
    await Promise.all([first, second]);
    expect(a.run).not.toHaveBeenCalled();
    expect(b.run).toHaveBeenCalledOnce();
  });

  it('an Ask nobody replaced goes on after the wait', async () => {
    seed({ consent: true });
    let cancels = 0;
    const { deps, sink, run } = make({
      cancel: () => void cancels++,
      cancelCount: () => cancels,
      semantic: async () => ['claiming'],
    });
    await askQuestion({ projectId: 'p1', question: Q, sink }, deps);
    expect(run).toHaveBeenCalledOnce();
  });
});

describe('semanticForAsk', () => {
  const warm = vi.fn();
  afterEach(() => warm.mockReset());

  function vectorStore(complete: boolean): Store {
    seed({ consent: true });
    const s = new Store(dbPath);
    if (complete) return s;
    rawSql(s, 'DELETE FROM note_section_vectors').run();
    return s;
  }

  it('is null without a loaded embedder', async () => {
    const s = vectorStore(true);
    expect(await semanticForAsk(s, 'p1', [Q], { embedder: () => null, warm })).toBeNull();
    s.close();
  });

  it('ranks by meaning when the vectors are complete, and asks for them to be built when they are not', async () => {
    const e = fakeEmbedder();
    const s = vectorStore(true);
    await syncSectionVectors(s, e);
    expect(await semanticForAsk(s, 'p1', ['something beta'], { embedder: () => e, warm })).toEqual([
      sectionKey('billing', 'What it does'),
    ]);
    expect(warm).not.toHaveBeenCalled();
    rawSql(s, 'DELETE FROM note_section_vectors').run();
    expect(await semanticForAsk(s, 'p1', ['something beta'], { embedder: () => e, warm })).toBeNull();
    expect(warm).toHaveBeenCalledWith('p1');
    s.close();
  });

  it('does not ask for vectors when the index has no notes sections to embed', async () => {
    seed({ consent: true, notes: false });
    const s = new Store(dbPath);
    expect(await semanticForAsk(s, 'p1', ['something beta'], { embedder: () => fakeEmbedder(), warm })).toBeNull();
    expect(warm).not.toHaveBeenCalled();
    s.close();
  });

  it('gives null after 150 ms, and a late result on a closed store is harmless', async () => {
    vi.useFakeTimers();
    try {
      const s = vectorStore(true);
      const e = fakeEmbedder();
      await syncSectionVectors(s, e);
      let release!: (v: Float32Array) => void;
      const slow: Embedder = {
        model: e.model,
        embed: () => new Promise<Float32Array>((r) => (release = r)),
        close: async () => undefined,
      };
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      const p = semanticForAsk(s, 'p1', ['something beta'], { embedder: () => slow, warm });
      await vi.advanceTimersByTimeAsync(SEMANTIC_ASK_MS + 1);
      expect(await p).toBeNull();
      s.close(); // askQuestion has closed the store by now
      release(new Float32Array(384));
      await vi.advanceTimersByTimeAsync(20);
      process.off('unhandledRejection', unhandled);
      expect(unhandled).not.toHaveBeenCalled();
      expect(warm).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never rejects, even when the embedder throws when asked for', async () => {
    const s = vectorStore(true);
    expect(
      await semanticForAsk(s, 'p1', [Q], {
        embedder: () => {
          throw new Error('x');
        },
        warm,
      }),
    ).toBeNull();
    s.close();
  });
});

describe('withoutSpeakerLabel', () => {
  it('removes the labels forAsk puts in front and leaves other text alone', () => {
    expect(withoutSpeakerLabel('You: hello')).toBe('hello');
    expect(withoutSpeakerLabel('Others: Others: hi')).toBe('Others: hi');
    expect(withoutSpeakerLabel('Others:no space')).toBe('Others:no space');
    expect(withoutSpeakerLabel('plain')).toBe('plain');
  });
});

describe('an early answer cancels only itself', () => {
  it('cancelled during its lookup while a typed answer is running, it ends quietly and the typed answer keeps running', async () => {
    seed({ consent: true });
    // A typed answer in the runner: a provider that streams nothing and waits for its own signal.
    let typedSignal!: AbortSignal;
    const typedProvider = {
      id: 'p',
      displayName: 'p',
      needsApiKey: false,
      capabilities: { nativeCitations: false, promptCaching: false, streaming: true, toolUse: true },
      listModels: async () => [],
      verify: async () => ({ ok: true }),
      stream: (_req: unknown, ctx: { signal: AbortSignal }) => {
        typedSignal = ctx.signal;
        // eslint-disable-next-line require-yield -- a stub provider that only waits
        return (async function* () {
          await new Promise<void>((resolve) => ctx.signal.addEventListener('abort', () => resolve(), { once: true }));
        })();
      },
    };
    const runnerDeps = {
      providerId: 'p',
      getProvider: () => typedProvider,
      contextFor: () => ({}),
      stallMs: 60_000,
      stallCheckMs: 60_000,
    };
    const typedSink = {
      delta: () => {},
      citation: () => {},
      attempt: () => {},
      reset: () => {},
      done: () => {},
      empty: () => {},
      error: () => {},
    };
    const typed = runAnswer(
      typedSink as never,
      { system: [{ text: 'r' }], messages: [{ role: 'user', content: 'q' }], model: 'm', maxTokens: 10 },
      runnerDeps as never,
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(typedSignal.aborted).toBe(false);

    // The early answer: its lookup waits, the real runner cancel is what a global cancel would call.
    let release!: (v: string[] | null) => void;
    const slow = new Promise<string[] | null>((resolve) => (release = resolve));
    const early = new AbortController();
    const { deps, run, sink } = make({ semantic: () => slow, cancel: cancelAnswer });
    const ended = askQuestion({ projectId: 'p1', question: Q, signal: early.signal, sink }, deps);
    early.abort();
    release(null);
    await ended;
    expect(run).not.toHaveBeenCalled();
    expect(typedSignal.aborted).toBe(false);

    cancelAnswer();
    await typed;
    expect(typedSignal.aborted).toBe(true);
  });

  it('does not replace the answer in flight when it starts, and passes its own signal to the run', async () => {
    seed({ consent: true });
    const cancel = vi.fn();
    const early = new AbortController();
    const { deps, run, sink } = make({ cancel });
    await askQuestion({ projectId: 'p1', question: Q, signal: early.signal, sink }, deps);
    expect(cancel).not.toHaveBeenCalled();
    expect(run.mock.calls[0]?.[3]).toBe(early.signal);
    const typed = make({ cancel });
    await askQuestion({ projectId: 'p1', question: Q, sink: typed.sink }, typed.deps);
    expect(cancel).toHaveBeenCalledOnce();
  });
});
