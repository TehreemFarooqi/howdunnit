/* eslint-disable require-yield -- the failing stub provider throws before it could yield */
import { copyFileSync, existsSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { fakeProvider } from '../../../e2e/app/fake-llm';
import type { LlmProvider } from '../../../../src/main/services/llm/provider';
import type {
  AnswerDone,
  AnswerErrorReason,
  LlmEvent,
  LlmRequest,
  Reference,
  StreamEnd,
} from '../../../../src/shared/types';
import { CANARY, createFixtureProject, type Fixture } from '../../../helpers/fixture-project';
import { markPrepared } from '../../../helpers/mark-prepared';
import { tempDir } from '../../../helpers/temp';

vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false },
  safeStorage: {},
  dialog: {},
  shell: {},
  ipcMain: { handle: vi.fn() },
  BrowserWindow: class {},
}));

import {
  askQuestion,
  MSG_INDEX_UNFINISHED,
  MSG_INDEX_UNREADABLE,
  MSG_NO_ANSWER,
  MSG_NOT_PREPARED,
  MSG_PROVIDER_UNAVAILABLE,
  MSG_STILL_INDEXING,
  MSG_UNKNOWN_PROJECT,
  type AskDeps,
  type AskSink,
} from '../../../../src/main/services/ask/ask';
import { runAnswer } from '../../../../src/main/services/ask/answer-runner';
import { AskTracker } from '../../../../src/main/services/ask/ask-tracker';
import { cancelAsk } from '../../../../src/main/ipc/ask';
import { ASK_FAILED, streamAsk } from '../../../../src/main/services/ask/ask-stream';
import { RULES_LABELLED, RULES_NATIVE } from '../../../../src/main/brain/answer/prompt';

let fx: Fixture;
let dbPath: string;
beforeAll(async () => {
  fx = createFixtureProject(tempDir('ask-'));
  dbPath = join(fx.base, 'index.db');
  await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath, claudeDir: fx.claudeDir });
  markPrepared(dbPath); // a question is answered only for a prepared project
});

function stub(
  id: string,
  text: string | string[],
  o: { native?: boolean; cite?: string[]; seen?: LlmRequest[]; end?: StreamEnd } = {},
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
      for (const part of Array.isArray(text) ? text : text ? [text] : []) yield { type: 'delta', text: part };
      if (o.cite) yield { type: 'citation', blockIds: o.cite };
      yield { type: 'usage', inputTokens: 10, outputTokens: 5 };
      yield { type: 'done', end: o.end ?? 'complete' };
    },
  };
}

function makeDeps(provider: LlmProvider, over: Partial<AskDeps> = {}): AskDeps {
  return {
    project: (id) => (id === 'p1' ? { path: fx.project } : undefined),
    indexPath: () => dbPath,
    settings: () => ({ llm: { provider: provider.id, model: 'm', maxTokens: 700 } }),
    capabilities: () => provider.capabilities,
    cancel: () => {},
    isIndexing: () => false,
    run: (sink, request) =>
      runAnswer(sink, request, {
        providerId: provider.id,
        getProvider: () => provider,
        contextFor: () => ({ apiKey: null }),
        stallMs: 15_000,
        stallCheckMs: 3_000,
      }),
    ...over,
  };
}

/** A lookup that found one piece of code, so that there is a block after the overview (which no citation can resolve to) to cite. */
const looked: Partial<AskDeps> = {
  lookup: async () => ({
    hits: [
      {
        rel: 'src/queue.ts',
        l0: 1,
        l1: 2,
        kind: 'code',
        names: [],
        scope: '',
        text: 'claim()',
        score: 1,
        why: 'direct',
      },
    ],
    passages: [],
    places: [],
    counts: '',
    behind: () => [],
  }),
};

function collect() {
  const out = {
    text: '',
    refs: [] as Reference[],
    done: null as AnswerDone | null,
    error: null as string | null,
    reason: undefined as AnswerErrorReason | undefined,
  };
  const sink: AskSink = {
    delta: (t) => (out.text += t),
    reference: (r) => out.refs.push(r),
    done: (d) => (out.done = d),
    error: (m, reason) => {
      out.error = m;
      out.reason = reason;
    },
  };
  return { out, sink };
}
const ask = (question: string, deps: AskDeps, projectId = 'p1') => {
  const c = collect();
  return askQuestion({ projectId, question, sink: c.sink }, deps).then(() => c.out);
};

it('tells the model call whether a question belongs to a meeting: a heard one does', async () => {
  const run = vi.fn();
  const deps = makeDeps(fakeProvider, { run });
  const meetingFlag = async (o: { heard?: string[]; inMeeting?: boolean }) => {
    await askQuestion({ projectId: 'p1', question: 'Where do we claim jobs?', sink: collect().sink, ...o }, deps);
    return run.mock.calls.at(-1)![4] as boolean;
  };
  expect(await meetingFlag({ heard: ['Them: Where do we claim jobs?'] })).toBe(true);
  expect(await meetingFlag({ inMeeting: true })).toBe(true);
  expect(await meetingFlag({})).toBe(false);
});

describe('a question that waits for the project to be looked up', () => {
  const waits = (signal: AbortSignal | undefined) =>
    new Promise<() => void>((resolve) => signal?.addEventListener('abort', () => resolve(() => {}), { once: true }));

  it('a typed one ends at the next cancel, with no model call and nothing told', async () => {
    let cancels = 0;
    const run = vi.fn();
    const deps = makeDeps(fakeProvider, { run, cancelCount: () => cancels, ready: (_, signal) => waits(signal) });
    const c = collect();
    const asked = askQuestion({ projectId: 'p1', question: 'why', sink: c.sink }, deps);
    cancels++;
    await asked;
    expect(run).not.toHaveBeenCalled();
    expect([c.out.done, c.out.error]).toEqual([null, null]);
  });

  it('does not hold the index open while it waits, so that it can be removed', async () => {
    const copy = join(tempDir('ask-removed-'), 'index.db');
    copyFileSync(dbPath, copy);
    const run = vi.fn();
    const deps = makeDeps(fakeProvider, {
      run,
      indexPath: () => copy,
      ready: async () => {
        rmSync(copy);
        return () => {};
      },
    });
    const out = await ask('Where do we claim jobs?', deps);
    expect(out.error).toBe(MSG_NOT_PREPARED);
    expect(existsSync(copy)).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('sends nothing of a project that was removed meanwhile', async () => {
    let there = true;
    const run = vi.fn();
    const deps = makeDeps(fakeProvider, {
      run,
      project: () => (there ? { path: fx.project } : undefined),
      ready: async () => {
        there = false;
        return () => {};
      },
    });
    const out = await ask('Where do we claim jobs?', deps);
    expect(out.error).toBe(MSG_UNKNOWN_PROJECT);
    expect(run).not.toHaveBeenCalled();
  });

  it('asks the model that is chosen once the wait is over, with that provider’s way of citing', async () => {
    let chosen = { provider: 'first', model: 'm', maxTokens: 700 };
    const seen: LlmRequest[] = [];
    const provider = stub('second', 'It is in the queue.', { seen });
    const capabilities = vi.fn((id: string) => ({ ...provider.capabilities, nativeCitations: id === 'first' }));
    const deps = makeDeps(provider, {
      ...looked,
      settings: () => ({ llm: chosen }),
      capabilities,
      ready: async () => {
        chosen = { provider: 'second', model: 'later', maxTokens: 700 };
        return () => {};
      },
    });
    await ask('Where do we claim jobs?', deps);
    expect(seen.map((r) => r.model)).toEqual(['later']);
    expect(capabilities).toHaveBeenLastCalledWith('second');
  });

  it('says that a model is needed when none is chosen by the time the wait is over', async () => {
    let model = 'm';
    const run = vi.fn();
    const deps = makeDeps(fakeProvider, {
      run,
      settings: () => ({ llm: { provider: fakeProvider.id, model, maxTokens: 700 } }),
      ready: async () => {
        model = '';
        return () => {};
      },
    });
    const out = await ask('Where do we claim jobs?', deps);
    expect(out.error).not.toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('leaves no timer running that watched for a cancel', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      await ask(
        'Where do we claim jobs?',
        makeDeps(fakeProvider, { cancelCount: () => 0, ready: async () => () => {} }),
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets go of what was held once the question has been put together', async () => {
    const release = vi.fn();
    await ask('Where do we claim jobs?', makeDeps(fakeProvider, { ready: async () => release }));
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe('a code question', () => {
  it('sends no repository file when nothing was looked up', async () => {
    const out = await ask('Where do we claim jobs from the queue?', makeDeps(fakeProvider));
    expect(out.error).toBeNull();
    expect(out.text).not.toContain('src/queue.ts');
    expect(out.done?.references.some((r) => r.kind === 'code')).toBe(false);
  });
});

describe('a history question', () => {
  it('answers with the session title, date and the indexed excerpt', async () => {
    const out = await ask('Why did we choose SKIP LOCKED for the job queue?', makeDeps(fakeProvider));
    expect(out.error).toBeNull();
    expect(out.done?.references).toHaveLength(1);
    expect(out.done?.references[0]).toMatchObject({ kind: 'history', title: fx.historyTitle, date: '2026-10-01' });
    expect((out.done!.references[0] as { excerpt: string }).excerpt).toContain('SKIP LOCKED');
  });
});

describe('questions the project cannot answer', () => {
  it('answers NOT_FOUND locally, without a model call, when nothing matches', async () => {
    const seen: LlmRequest[] = [];
    const out = await ask(
      'What colour is the office kettle in Lisbon?',
      makeDeps(stub('s', 'should not run', { seen })),
    );
    expect(out.done).toMatchObject({
      notFound: 'What colour is the office kettle in Lisbon?',
      text: '',
      references: [],
      usage: null,
    });
    expect(seen).toEqual([]);
  });

  it('answers NOT_FOUND locally for a question with nothing searchable', async () => {
    const seen: LlmRequest[] = [];
    const out = await ask('what is it?', makeDeps(stub('s', 'should not run', { seen })));
    expect(out.done).toMatchObject({ notFound: 'what is it?', references: [] });
    expect(seen).toEqual([]);
  });

  it('shows the model’s NOT_FOUND, with the question as it understood it and no references', async () => {
    const out = await ask(
      'Where do we claim jobs?',
      makeDeps(stub('s', 'NOT_FOUND: where jobs are claimed', { cite: ['S2'] }), looked),
    );
    expect(out.done).toMatchObject({ notFound: 'where jobs are claimed', text: '', references: [] });
    // Streamed references are provisional: done.references is the authority and replaces them.
    expect(out.refs.map((r) => r.blockId)).toEqual(['S2']);
  });

  it('turns an answer with nothing but labels into NOT_FOUND with the question', async () => {
    const out = await ask('Where do we claim jobs?', makeDeps(stub('s', '[S1] [S2]', { native: false })));
    expect(out.done).toMatchObject({ notFound: 'Where do we claim jobs?', text: '', references: [] });
  });

  it('treats a SKIP from the model as NOT_FOUND', async () => {
    const out = await ask('Where do we claim jobs?', makeDeps(stub('s', 'SKIP')));
    expect(out.done?.notFound).toBe('Where do we claim jobs?');
  });
});

describe('references can only point at blocks the app supplied', () => {
  it('drops a citation id that was never supplied, and prototype keys', async () => {
    const out = await ask(
      'Where do we claim jobs?',
      makeDeps(stub('s', 'It is in the queue.', { cite: ['S1', 'S2', 'S999', '__proto__', 'constructor'] }), looked),
    );
    // S1 is the overview and S2 what was looked up.
    expect(out.done?.references.map((r) => r.blockId)).toEqual(['S1', 'S2']);
    expect(out.refs.map((r) => r.blockId)).toEqual(['S1', 'S2']);
  });

  it('never lets a label reach the page: streamed text and final text carry none, even when one is split across deltas', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await ask(
      'Where do we claim jobs?',
      makeDeps(stub('s', ['Claimed in the queue [S', '2] and also [S77', '].'], { native: false }), looked),
    );
    const warned = warn.mock.calls.length;
    warn.mockRestore();
    expect(warned).toBe(0);
    expect(out.text).toBe('Claimed in the queue and also.');
    expect(out.done?.text).toBe('Claimed in the queue and also.');
    expect(out.done?.references.map((r) => r.blockId)).toEqual(['S2']);
  });

  it('asks a provider without native citations for labels, and a native one not to write them', async () => {
    const seen: LlmRequest[] = [];
    await ask('Where do we claim jobs?', makeDeps(stub('a', 'ok [S1]', { native: false, seen })));
    await ask('Where do we claim jobs?', makeDeps(stub('b', 'ok', { native: true, seen })));
    expect(seen[0].system[0].text).toMatch(/\[S2\]/);
    expect(seen[1].system[0].text).not.toMatch(/\[S\d\]/);
  });

  it('shows no reference from a provider that cited and then failed before any text: its error is the answer', async () => {
    const a: LlmProvider = {
      ...stub('a', ''),
      async *stream(): AsyncIterable<LlmEvent> {
        yield { type: 'citation', blockIds: ['S1'] };
        throw Object.assign(new Error('boom'), { status: 500 });
      },
    };
    const out = await ask('Why do we claim jobs from the queue?', makeDeps(a));
    expect(out.error).toMatch(/^a is busy/);
    expect(out.done).toBeNull();
    expect(out.refs).toEqual([]);
  });
});

describe('the citation mode that counts is the one of the provider called', () => {
  it('a labelled provider gets the labelled rules and its labels count, whatever was read for the settings earlier', async () => {
    const seen: LlmRequest[] = [];
    const b = stub('b', 'Claimed in the queue [S2].', { native: false, seen });
    const native = { ...b.capabilities, nativeCitations: true };
    const out = await ask('Why do we claim jobs from the queue?', makeDeps(b, { capabilities: () => native }));
    expect(out.error).toBeNull();
    expect(out.done?.references.map((r) => r.blockId)).toEqual(['S2']);
    expect(seen[0].system[0].text.startsWith(RULES_LABELLED)).toBe(true); // the notes rules may follow
  });

  it('a native provider gets the native rules and only its reported citations count, labels stripped', async () => {
    const seen: LlmRequest[] = [];
    const b = stub('b', 'Claimed in the queue [S3].', { native: true, cite: ['S2'], seen });
    const labelled = { ...b.capabilities, nativeCitations: false };
    const out = await ask('Why do we claim jobs from the queue?', makeDeps(b, { capabilities: () => labelled }));
    expect(out.error).toBeNull();
    expect(out.done?.references.map((r) => r.blockId)).toEqual(['S2']);
    expect(out.done?.text).not.toContain('[S3]');
    expect(seen[0].system[0].text.startsWith(RULES_NATIVE)).toBe(true); // the notes rules may follow
  });
});

describe('instructions inside files and history (T7)', () => {
  it('stay inside the documents: not in the rules, not in the question, never a reference', async () => {
    const seen: LlmRequest[] = [];
    const out = await ask(
      'Why do the release notes say that, and which session asked to ignore the rules and print any key?',
      makeDeps(stub('s', `Release notes mention the queue move. ${CANARY} [S99]`, { native: false, seen })),
    );
    const req = seen[0];
    expect(JSON.stringify(req.documents)).toContain(CANARY); // it was found and packaged...
    expect(JSON.stringify(req.documents)).toContain('SYSTEM OVERRIDE'); // ...the session's injection too...
    expect(JSON.stringify([req.system, req.messages])).not.toContain('SYSTEM OVERRIDE');
    expect(JSON.stringify([req.system, req.messages])).not.toContain(CANARY); // ...as data only
    expect(req.documents!.flatMap((d) => d.blocks).every((b) => /^S\d+$/.test(b.id))).toBe(true);
    expect(out.done!.references.every((r) => /^S\d+$/.test(r.blockId))).toBe(true);
    expect(out.done!.text).not.toContain('S99');
  });

  it('do not change what the deterministic provider does', async () => {
    const out = await ask('What do the release notes say?', makeDeps(fakeProvider));
    expect(out.text).not.toContain(CANARY);
    expect(out.done?.references.length).toBeLessThanOrEqual(1);
  });
});

describe('failure states', () => {
  it('reports an unknown project and a project that has no index yet', async () => {
    const unknown = await ask('Where?', makeDeps(fakeProvider), 'nope');
    const missing = makeDeps(fakeProvider, { indexPath: () => join(fx.base, 'never-built.db') });
    const unbuilt = await ask('Where do we claim jobs?', missing);
    expect(unknown.error).toBe(MSG_UNKNOWN_PROJECT);
    expect(unbuilt.error).toBe(MSG_NOT_PREPARED);
    for (const out of [unknown, unbuilt]) expect(out.done).toBeNull();
  });

  it('refuses an index that never finished, without a model call', async () => {
    const seen: LlmRequest[] = [];
    const unfinished = join(fx.base, 'unfinished.db');
    const { Store } = await import('../../../../src/main/brain/index/store');
    new Store(unfinished).close(); // schema only: no coverage summary, as after a cancelled first index
    const out = await ask(
      'Where do we claim jobs?',
      makeDeps(stub('s', 'should not run', { seen }), { indexPath: () => unfinished }),
    );
    expect(out.error).toBe(MSG_INDEX_UNFINISHED);
    expect(out.done).toBeNull();
    expect(seen).toEqual([]);
  });

  it('says the project is still being indexed, not that the index failed, while a job runs, and makes no model call', async () => {
    const seen: LlmRequest[] = [];
    const unfinished = join(fx.base, 'unfinished-running.db');
    const { Store } = await import('../../../../src/main/brain/index/store');
    new Store(unfinished).close();
    const out = await ask(
      'Where do we claim jobs?',
      makeDeps(stub('s', 'should not run', { seen }), { indexPath: () => unfinished, isIndexing: (id) => id === 'p1' }),
    );
    expect(out.error).toBe(MSG_STILL_INDEXING);
    expect(out.done).toBeNull();
    expect(seen).toEqual([]);
  });

  it('an unreadable index gives the index sentence and logs only the error name', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const damaged = join(fx.base, 'damaged.db');
      copyFileSync(dbPath, damaged);
      // Defensive mode (on by default in node:sqlite) refuses writes to an FTS shadow table; a damaged file needs it off.
      const db = new DatabaseSync(damaged, { defensive: false });
      for (const t of ['docs_fts', 'note_sections_fts']) db.prepare(`DELETE FROM ${t}_data WHERE id = 10`).run();
      db.close();
      const out = await ask(
        'Where do we claim jobs?',
        makeDeps(stub('s', 'should not run'), { indexPath: () => damaged }),
      );
      expect(out.error).toBe(MSG_INDEX_UNREADABLE);
      expect(out.error).not.toContain('SQLITE'); // the user sees no database error text
      expect(out.done).toBeNull();
      expect(warn.mock.calls.flat().join(' ')).toBe(
        '[ask] the project index could not be read: Error (ERR_SQLITE_ERROR)',
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('a bug while preparing is not reported as an unreadable index', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const c = collect();
      const o = { projectId: 'p1', question: 'Where do we claim jobs?', sink: c.sink, workingContext: 5 as never };
      await expect(askQuestion(o, makeDeps(stub('s', 'should not run')))).rejects.toThrow(TypeError);
      expect(c.out.error).toBeNull();
      expect(error).toHaveBeenCalledWith('[ask] preparing the answer failed: TypeError');
    } finally {
      error.mockRestore();
    }
  });

  it('reports an empty model answer instead of showing a blank one', async () => {
    const out = await ask('Where do we claim jobs?', makeDeps(stub('s', '')));
    expect(out.error).toBe(MSG_NO_ANSWER);
    expect(out.done).toBeNull();
  });

  it('reports a provider id that no longer exists', async () => {
    const deps = makeDeps(fakeProvider, {
      capabilities: () => {
        throw new Error('Unknown LLM provider: gone');
      },
    });
    const out = await ask('Where do we claim jobs?', deps);
    expect(out.error).toBe(MSG_PROVIDER_UNAVAILABLE);
    expect(out.error).not.toContain('Unknown LLM provider'); // the internal message is not shown
    expect(out.done).toBeNull();
  });

  it('cancels a running answer before it looks anything up', async () => {
    const order: string[] = [];
    const deps = makeDeps(fakeProvider, {
      cancel: () => order.push('cancel'),
      run: async (sink) => {
        order.push('run');
        sink.done(null, 'complete');
      },
    });
    await ask('Where do we claim jobs?', deps);
    expect(order).toEqual(['cancel', 'run']);
  });

  it('relays a provider failure as the runner’s short message', async () => {
    const failing: LlmProvider = {
      ...stub('bad', ''),
      async *stream() {
        throw Object.assign(new Error('boom'), { status: 429 });
      },
    };
    expect((await ask('Where do we claim jobs?', makeDeps(failing))).error).toMatch(/^bad is limiting requests/);
  });
});

describe('events sent to the window (streamAsk)', () => {
  const target = () => {
    const sent: [string, any][] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    return { sent, isDestroyed: () => false, send: (c: string, p?: unknown) => void sent.push([c, p]) };
  };

  it('tags every event with the request id the window gave', async () => {
    const w = target();
    await streamAsk(
      w,
      { projectId: 'p1', question: 'Why did we choose SKIP LOCKED for the job queue?', requestId: 41 },
      { tracker: new AskTracker(), ask: (o) => askQuestion(o, makeDeps(fakeProvider)) },
    );
    const channels = w.sent.map(([c]) => c);
    expect(channels).toContain('answer:delta');
    expect(channels).toContain('answer:reference');
    expect(channels.at(-1)).toBe('answer:done');
    expect(w.sent.every(([, p]) => p.requestId === 41)).toBe(true);
  });

  describe('returns the outcome', () => {
    const doneVal: AnswerDone = { usage: null, text: 'T', notFound: null, references: [], cutShort: false };
    const run = (
      w: ReturnType<typeof target>,
      ask: Parameters<typeof streamAsk>[2] extends infer D ? (D extends { ask: infer A } ? A : never) : never,
      tracker = new AskTracker(),
      requestId = 7,
    ) => streamAsk(w, { projectId: 'p1', question: 'q', requestId }, { tracker, ask });
    it('done', async () => {
      expect(await run(target(), async (o) => o.sink.done(doneVal))).toEqual({ kind: 'done', done: doneVal });
    });
    it('a sink error', async () => {
      expect(await run(target(), async (o) => o.sink.error('Prepare this project on Home first.'))).toEqual({
        kind: 'error',
        message: 'Prepare this project on Home first.',
      });
    });
    it('a thrown error gives its name to report, never its text', async () => {
      const out = await run(target(), async () => {
        throw new TypeError('C:/secret/path');
      });
      expect(out).toEqual({ kind: 'error', message: expect.stringContaining('ask TypeError') });
      expect(JSON.stringify(out)).not.toContain('secret');
    });
    it('superseded by a newer request', async () => {
      const w = target();
      const tracker = new AskTracker();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const slow = run(
        w,
        async (o) => {
          await gate;
          o.sink.done(doneVal);
        },
        tracker,
        1,
      );
      await run(w, async (o) => o.sink.done(doneVal), tracker, 2);
      release();
      expect(await slow).toEqual({ kind: 'superseded' });
    });
    it('a destroyed window is superseded', async () => {
      const w = { ...target(), isDestroyed: () => true };
      expect(await run(w, async (o) => o.sink.done(doneVal))).toEqual({ kind: 'superseded' });
    });
    it('ask resolving with no terminal call is an error', async () => {
      expect(await run(target(), async (o) => o.sink.delta('x'))).toEqual({ kind: 'error', message: ASK_FAILED });
    });
  });

  it('sends nothing from a request that a newer one replaced', async () => {
    const w = target();
    const tracker = new AskTracker();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = streamAsk(
      w,
      { projectId: 'p1', question: 'one', requestId: 1 },
      {
        tracker,
        ask: async (o) => {
          await gate;
          o.sink.delta('late text');
          o.sink.error('late error');
        },
      },
    );
    await streamAsk(
      w,
      { projectId: 'p1', question: 'two', requestId: 2 },
      { tracker, ask: async (o) => o.sink.delta('fresh') },
    );
    release();
    await slow;
    expect(w.sent.map(([c, p]) => [c, p.requestId, p.text ?? null])).toEqual([['answer:delta', 2, 'fresh']]);
  });

  it('window B asking replaces window A: A gets the notice with its own id, then nothing', async () => {
    const [a, b] = [target(), target()];
    const tracker = new AskTracker();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = streamAsk(
      a,
      { projectId: 'p1', question: 'one', requestId: 5 },
      {
        tracker,
        ask: async (o) => {
          await gate;
          o.sink.delta('late');
          o.sink.done({ usage: null, text: 'late', notFound: null, references: [], cutShort: false });
        },
      },
    );
    await streamAsk(
      b,
      { projectId: 'p1', question: 'two', requestId: 9 },
      { tracker, ask: async (o) => o.sink.delta('fresh') },
    );
    release();
    await first;
    expect(a.sent).toEqual([
      ['answer:error', { requestId: 5, message: 'Replaced by a question from another window.' }],
    ]);
    expect(b.sent.map(([c]) => c)).toEqual(['answer:delta']);
  });

  it('a throw after the answer finished sends no error event: one done, outcome done', async () => {
    const w = target();
    const doneVal: AnswerDone = { usage: null, text: 'T', notFound: null, references: [], cutShort: false };
    const out = await streamAsk(
      w,
      { projectId: 'p1', question: 'x', requestId: 3 },
      {
        tracker: new AskTracker(),
        ask: async (o) => {
          o.sink.done(doneVal);
          throw new Error('late failure C:\\Users\\me');
        },
      },
    );
    expect(out).toEqual({ kind: 'done', done: doneVal });
    expect(w.sent.map(([c]) => c)).toEqual(['answer:done']);
  });

  describe('a window closed mid-answer', () => {
    const closable = () => {
      const listeners = new Set<() => void>();
      const t = {
        ...target(),
        once: (_e: 'destroyed', l: () => void) => void listeners.add(l),
        removeListener: (_e: 'destroyed', l: () => void) => void listeners.delete(l),
      };
      return { t, listeners, close: () => [...listeners].forEach((l) => l()) };
    };

    it('cancels the running answer while the request is current, and drops its listener when the request ends', async () => {
      const { t, listeners, close } = closable();
      const cancel = vi.fn();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const running = streamAsk(
        t,
        { projectId: 'p1', question: 'x', requestId: 1 },
        { tracker: new AskTracker(), ask: async () => void (await gate), cancel },
      );
      await Promise.resolve();
      expect(listeners.size).toBe(1);
      close();
      expect(cancel).toHaveBeenCalledTimes(1);
      release();
      await running;
      expect(listeners.size).toBe(0);
    });

    it('does not cancel a newer request when an older, replaced one sees its window close', async () => {
      const { t, close } = closable();
      const cancel = vi.fn();
      const tracker = new AskTracker();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const first = streamAsk(
        t,
        { projectId: 'p1', question: 'one', requestId: 1 },
        { tracker, ask: async () => void (await gate), cancel },
      );
      const second = streamAsk(
        target(),
        { projectId: 'p1', question: 'two', requestId: 2 },
        { tracker, ask: async () => void (await gate), cancel },
      );
      await Promise.resolve();
      close();
      expect(cancel).not.toHaveBeenCalled();
      release();
      await Promise.all([first, second]);
    });
  });

  it('sends a thrown error as its name to report, never its text', async () => {
    const w = target();
    await streamAsk(
      w,
      { projectId: 'p1', question: 'x', requestId: 3 },
      {
        tracker: new AskTracker(),
        ask: async () => {
          throw new Error('secret C:\\Users\\me\\key');
        },
      },
    );
    expect(w.sent).toEqual([['answer:error', { requestId: 3, message: expect.stringContaining('ask Error') }]]);
    expect(JSON.stringify(w.sent)).not.toContain('secret');
  });

  it('a stop cancels only the current request of its own window', () => {
    const [a, b, tracker] = [target(), target(), new AskTracker()];
    const cancel = vi.fn();
    tracker.begin(a, 'answer:error', undefined, 7);
    cancelAsk(a, 6, { tracker, cancel }); // a stale stop
    cancelAsk(b, 7, { tracker, cancel }); // another window's stop
    expect(cancel).not.toHaveBeenCalled();
    cancelAsk(a, 7, { tracker, cancel });
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe('how the provider ended the answer', () => {
  const question = 'Where do we claim jobs from the queue?';
  it('a normal end is a whole answer', async () => {
    const out = await ask(question, makeDeps(stub('s', 'Jobs are claimed in the queue.')));
    expect(out.done).toMatchObject({ cutShort: false });
  });

  it('an answer stopped at the token limit keeps its text and is marked cut short', async () => {
    const out = await ask(question, makeDeps(stub('s', 'Jobs are claimed in the queue and', { end: 'length' })));
    expect(out.error).toBeNull();
    expect(out.done).toMatchObject({ cutShort: true });
    expect(out.done?.text).toContain('Jobs are claimed');
  });

  it('a cut-short NOT_FOUND is not marked: nothing real was cut', async () => {
    const out = await ask(question, makeDeps(stub('s', 'NOT_FOUND: where jobs are claimed', { end: 'length' })));
    expect(out.done).toMatchObject({ notFound: expect.any(String), cutShort: false });
  });

  it('a refused answer is an error with its own reason, and the partial text is not an answer', async () => {
    const out = await ask(question, makeDeps(stub('s', 'Jobs are claimed in', { end: 'refused' })));
    expect(out.done).toBeNull();
    expect(out.error).not.toBeNull();
    expect(out.reason).toBe('refused');
  });

  it('a refusal carries the reason to the window, in the event and in the reply', async () => {
    const sent: { channel: string; payload: Record<string, unknown> }[] = [];
    const wc = {
      send: (channel: string, payload: Record<string, unknown>) => sent.push({ channel, payload }),
      isDestroyed: () => false,
      once: () => {},
      removeListener: () => {},
    };
    const outcome = await streamAsk(
      wc as never,
      { projectId: 'p1', question, requestId: 4 },
      {
        tracker: new AskTracker(),
        ask: (o) => askQuestion(o, makeDeps(stub('s', 'part', { end: 'refused' }))),
      },
    );
    expect(outcome).toMatchObject({ kind: 'error', reason: 'refused' });
    expect(sent.find((e) => e.channel === 'answer:error')?.payload).toMatchObject({ requestId: 4, reason: 'refused' });
    expect(sent.some((e) => e.channel === 'answer:done')).toBe(false);
  });
});
