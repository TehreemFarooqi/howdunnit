import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chunkFile } from '../../../../src/main/brain/index/chunks';
import { Store } from '../../../../src/main/brain/index/store';
import { DECISION_RULES_VERSION } from '../../../../src/main/brain/understand/decisions';
import { buildEpisodes, episodePlan } from '../../../../src/main/brain/understand/episodes';
import type { Episode } from '../../../../src/main/brain/model/episode';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import {
  MINING_INSTRUCTIONS,
  MINING_MAX_OUTPUT_TOKENS,
  miningMessage,
} from '../../../../src/main/services/notes/decision-mining';
import type { RunAgentOptions, RunAgentResult } from '../../../../src/main/services/llm/ai-sdk';
import { SENTENCES_INSTRUCTIONS } from '../../../../src/main/brain/understand/sentences/prompt';
import { fakeEmbedder } from '../../../helpers/fake-embedder';
import { rawSql } from '../../../helpers/raw-sql';
import { buildNotes } from '../../../../src/main/services/notes/build/orchestrator';
import { historyStopFor } from '../../../../src/main/services/notes/build/messages';
import { realClock } from '../../../../src/main/services/temporary';
import type { BuildProgress, NotesBuildDeps } from '../../../../src/main/services/notes/build/types';
import { buildDeps, newStore, seedMap } from '../../../helpers/staged-agent';
import { codeStore, giveCode, guideAgent, type GuideScript } from '../../../helpers/guide-agent';
import { readSpent } from '../../../../src/main/services/notes/build-record';
import { lookups } from '../../../../src/main/services/lookup/lookups';
import { estimateCost } from '../../../../src/main/services/llm/prices';
import { EXTRACT_MODELS } from '../../../../src/shared/models';

// One pass reads every piece of history there is: it starts beside the guide's parts, and the project is ready without
// waiting for it. Until then it is the decisions stage, after that the history stage. Each test names the rule it protects.

const T = Date.UTC(2026, 0, 10, 12, 0, 0);
const DAY = 86_400_000;
const QUOTE = 'We chose SQLite instead of Redis because it ships with Node.';
const BODY =
  ' The earlier setup needed a separate server process, which made local work slow and hard to repeat.'.repeat(2);
const shaOf = (n: number): string => (n + 0x10000).toString(16).padEnd(40, '0');

const record = (title: string, quote: string, ref: string): Record<string, unknown> => ({
  title,
  statement: quote,
  reason: quote,
  reasonQuote: quote,
  alternatives: [],
  kind: 'architecture',
  anchors: ['src/queue.ts'],
  evidence: [{ ref, quote }],
  replaces: null,
});
const reply = (...records: Array<Record<string, unknown>>): string => JSON.stringify({ decisions: records });

function addCommits(store: Store, n: number): void {
  const list = Array.from({ length: n }, (_, i) => ({
    sha: shaOf(i + 1),
    ts: T + i * DAY,
    text: `Commit ${shaOf(i + 1).slice(0, 7)} (2026-01-10): Change number ${String(i).padStart(4, '0')}\n${QUOTE}${BODY}`,
  }));
  store.docs.replaceSource(
    'git',
    list.map((c) => ({ kind: 'commit' as const, source: 'git', locator: c.sha, ts: c.ts, text: c.text })),
    list.map((c) => ({ sha: c.sha, path: 'src/queue.ts' })),
  );
}
function addSession(store: Store, session: string, ts: number, text = QUOTE): void {
  store.history.replaceExchanges(`/h/${session}.jsonl`, session, [
    {
      seq: 0,
      ts,
      userLocator: `${session}#u0`,
      replyLocator: `${session}#r0`,
      userText: text,
      replyText: 'Either one.',
      progressText: '',
      flags: ['choice'],
    },
  ]);
  store.files.putFile({
    path: `/h/${session}.jsonl`,
    kind: 'session',
    size: 1,
    mtimeMs: 1,
    present: true,
    info: JSON.stringify({ sessionId: session, included: true, firstTs: ts, lastTs: ts }),
  });
}
function addMemory(store: Store, names: string[]): void {
  store.docs.replaceSource(
    'memory',
    names.map((name, i) => ({
      kind: 'memory' as const,
      source: 'memory',
      locator: name,
      ts: T + i * DAY,
      text: `Memory note ${name} (2026-01-10):\n${QUOTE} Note ${name}.`,
    })),
  );
}
const COMMENT = (n: number): string =>
  [
    `// Choice ${n} was made deliberately because the other option would fail on large input`,
    '// and on every retry of the same job, which is why it stays this way for good now.',
    `export const choice${n} = ${n};`,
  ].join('\n');
function addCodeFile(store: Store, rel: string, text: string): void {
  const abs = `/p/${rel}`;
  store.fileTable.replaceFileIndex({
    path: abs,
    rel,
    lang: 'typescript',
    role: 'code',
    method: 'tree-sitter',
    lines: text.split('\n').length,
    pathTokens: rel,
    symbolTokens: '',
    symbols: [],
    imports: [],
  });
  store.docs.replaceSource(abs, chunkFile(rel, text, abs, T));
}

/** `n` comment blocks in one file the guide's map rests on; five blocks are one piece of history. */
const addComments = (store: Store, n: number): void =>
  addCodeFile(store, 'src/queue.ts', Array.from({ length: n }, (_, i) => COMMENT(i)).join('\n'));

const kindOfMessage = (m: string): Episode['kind'] =>
  m.includes('Discussion in session')
    ? 'discussion'
    : m.includes('[memory:')
      ? 'memory'
      : m.includes('Code comments in')
        ? 'code'
        : 'commit';

describe('the plan of what is read', () => {
  it('holds every piece of history and every code piece, however many, and counts those left out for failing', () => {
    const store = new Store(':memory:');
    for (let i = 0; i < 200; i++) addCodeFile(store, `src/f${String(i).padStart(3, '0')}.ts`, COMMENT(i));
    store.topics.replaceMap(
      [
        {
          id: 'all',
          kind: 'functionality',
          parent: null,
          title: 'all',
          summary: '',
          importance: 5,
          aliases: [],
          depth: 0,
          status: 'planned',
          updatedAt: 0,
        },
      ],
      Array.from({ length: 200 }, (_, i) => ({
        topicId: 'all',
        rel: `src/f${String(i).padStart(3, '0')}.ts`,
        role: 'core' as const,
      })),
      [],
    );
    addCommits(store, 3);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    const all = episodePlan(store).episodes;
    expect(all).toHaveLength(205);
    for (const e of all.filter((x) => x.kind === 'memory' || x.kind === 'discussion')) {
      store.decisions.recordEpisodeFailure(e.id, e.hash, DECISION_RULES_VERSION);
      store.decisions.recordEpisodeFailure(e.id, e.hash, DECISION_RULES_VERSION);
    }
    expect(episodePlan(store).leftOut).toBe(2);
    expect(episodePlan(store).episodes).toHaveLength(203);
  });
});

describe('the history pass of a build', () => {
  interface Rig {
    /** Every call in order: 'mining:<kind>' for a history call, the staged agent's own names for the rest. */
    order: string[];
    mining: Array<{ kind: Episode['kind']; message: string; cost: number }>;
    run: NonNullable<NotesBuildDeps['run']>;
  }
  /** The staged agent, with history calls answered here: a record for each discussion and memory note, none for the rest. */
  function rig(
    over: {
      stepCost?: number;
      cost?: number | 'bound';
      /** `sent` is the number of calls made by then, of every kind. */
      onMining?: (kind: Episode['kind'], sent: number) => void;
      /** A history call waits for what this returns before it is answered. */
      hold?: (kind: Episode['kind']) => Promise<unknown> | undefined;
      /** A writer call waits for what this returns, by the guide agent's name for it. */
      holdWriter?: (name: string) => Promise<unknown> | undefined;
      recordFor?: (kind: Episode['kind']) => boolean;
      commitRecords?: boolean;
      /** What the writer's calls are scripted to do. */
      script?: GuideScript;
    } = {},
  ): Rig {
    const inner = guideAgent({ ...over.script, ...(over.stepCost === undefined ? {} : { stepCost: over.stepCost }) });
    const order: string[] = [];
    const mining: Rig['mining'] = [];
    const run: Rig['run'] = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      if (opts.instructions === MINING_INSTRUCTIONS) {
        const message = String(opts.messages[0].content);
        const kind = kindOfMessage(message);
        order.push(`mining:${kind}`);
        // 'bound' costs a call what its upper bound says, as a real call may at most.
        const cost =
          over.cost === 'bound'
            ? (estimateCost(
                EXTRACT_MODELS.anthropic,
                Math.ceil((MINING_INSTRUCTIONS.length + message.length) / 2),
                MINING_MAX_OUTPUT_TOKENS,
              ) as number)
            : (over.cost ?? 0);
        mining.push({ kind, message, cost });
        await over.hold?.(kind);
        over.onMining?.(kind, order.length);
        const commitRef = /\[commit:([0-9a-f]+)\]/.exec(message)?.[1];
        const ref =
          kind === 'discussion'
            ? 'exchange:s1#u0'
            : kind === 'memory'
              ? 'memory:a.md'
              : kind === 'commit' && over.commitRecords && commitRef
                ? `commit:${commitRef}`
                : undefined;
        const text =
          ref && (over.recordFor?.(kind) ?? true) ? reply(record(`Choice from ${kind}`, QUOTE, ref)) : reply();
        return {
          text,
          toolCalls: [],
          usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCost: cost },
          stoppedAtStepLimit: false,
        };
      }
      const r = await inner.run(opts);
      const name = inner.kinds().at(-1)!;
      order.push(name);
      await over.holdWriter?.(name);
      return r;
    };
    return { order, mining, run };
  }

  let store: Store;
  beforeEach(() => {
    store = newStore();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    store.close();
  });

  const deps = (r: Rig, over: Parameters<typeof buildDeps>[1] = {}) =>
    buildDeps(store, { run: r.run, redact: async (t) => t, consent: () => ({ on: true }), ...over });

  /** A promise and what settles it. */
  function gate() {
    let open!: () => void;
    const wait = new Promise<void>((resolve) => (open = resolve));
    return { wait, open };
  }
  /** A build whose history calls, or those of `kinds`, are answered only once the project is ready. */
  async function buildHeld(
    over: Parameters<typeof rig>[0] = {},
    extra: Parameters<typeof buildDeps>[1] = {},
    kinds: Array<Episode['kind']> = ['code', 'commit', 'discussion', 'memory'],
  ) {
    const ready = gate();
    const seen: BuildProgress[] = [];
    const r = rig({ ...over, hold: (k) => (kinds.includes(k) ? ready.wait : undefined) });
    const res = await buildNotes(
      deps(r, {
        ...extra,
        onProgress: (p) => {
          seen.push(structuredClone(p));
          if (p.ready) ready.open();
        },
      }),
    );
    return { res, r, seen };
  }

  it('reads every piece in the order of the plan, beside the parts, and starts once the opening is there', async () => {
    seedMap(store); // the comments of a file count once a topic rests on it
    addCodeFile(store, 'src/queue.ts', COMMENT(1));
    addCommits(store, 2);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    const plan = buildEpisodes(store);
    const r = rig();
    const res = await buildNotes(deps(r));
    expect(res.reason).toBe('finished');
    expect(plan).toHaveLength(5);
    expect(r.mining.map((m) => m.message)).toEqual(plan.map(miningMessage));
    expect(r.order[0]).toBe('opening');
    expect(res.historyRemaining).toBe(0);
  });

  it('reads 700 pieces of every kind in one build and ends finished with none left', async () => {
    addComments(store, 500);
    addCommits(store, 400);
    for (let i = 0; i < 100; i++) addSession(store, `s${i}`, T + i * DAY);
    addMemory(
      store,
      Array.from({ length: 100 }, (_, i) => `n${String(i).padStart(3, '0')}.md`),
    );
    const r = rig();
    const res = await buildNotes(deps(r));
    expect(res.reason).toBe('finished');
    expect(r.mining).toHaveLength(700);
    expect(res.historyRemaining).toBe(0);
    expect(res.historyPass).toMatchObject({ episodes: 700, remaining: 0 });
    expect(buildEpisodes(store)).toHaveLength(0);
  });

  it('reads 200 pieces of code comments in one build', async () => {
    addComments(store, 1000);
    const r = rig();
    const res = await buildNotes(deps(r));
    expect(res.reason).toBe('finished');
    expect(r.mining.filter((m) => m.kind === 'code')).toHaveLength(200);
    expect(res.historyRemaining).toBe(0);
  });

  it('is ready while history calls are still open', async () => {
    addCommits(store, 3);
    const { res, r, seen } = await buildHeld();
    // The calls are answered only after the ready report: a build that waited for them would not end.
    expect(res.reason).toBe('finished');
    expect(r.mining).toHaveLength(3);
    expect(seen.find((p) => p.ready)!.rows.find((x) => x.name === 'decisions')).toMatchObject({ state: 'done' });
  });

  it("puts in a part's why section what was found by ready, and then what was found after it", async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    const why = (): string => new NoteTree(store).node('queue')!.text;
    const ready = gate();
    const r = rig({
      commitRecords: true,
      hold: (kind) => (kind === 'discussion' ? ready.wait : undefined),
      // The last writer call ends only once the commit's record is stored, so it is there at ready.
      holdWriter: (name) =>
        name === 'chapters' ? vi.waitFor(() => expect(store.decisions.all()).toHaveLength(1)) : undefined,
    });
    let atReady = '';
    const res = await buildNotes(
      deps(r, {
        onProgress: (p) => {
          if (!p.ready || atReady) return;
          atReady = why();
          ready.open();
        },
      }),
    );
    expect(res.reason).toBe('finished');
    expect(atReady).toContain('Choice from commit');
    expect(atReady).not.toContain('Choice from discussion');
    expect(why()).toContain('Choice from discussion');
  });

  it('attaches the records read after ready to topics, and marks no page stale and rewrites none because of them', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    const { res, r } = await buildHeld({}, {}, ['discussion', 'memory']);
    const titles = store.decisions
      .all()
      .map((d) => d.title)
      .sort();
    expect(titles).toEqual(['Choice from discussion', 'Choice from memory']);
    const attached = store.topics.decisionTopicIds();
    for (const d of store.decisions.all()) expect([...(attached.get(d.id) ?? [])]).toContain('queue');
    // Every page and the overview were written once, and none is out of date after the records came in.
    expect(r.order.filter((o) => !o.startsWith('mining:')).sort()).toEqual(['chapters', 'opening', 'parts', 'parts']);
    const tree = new NoteTree(store);
    for (const n of tree.catalogue()) expect(n.status).toBe('ok');
    for (const t of store.topics.all()) expect(t.status).toBe('written');
    expect(res.written.slice().sort()).toEqual(['app', 'billing', 'deploy', 'extra', 'queue', 'settings', 'system']);
  });

  it.each([
    ['a meeting', 'before'],
    ['a meeting', 'after'],
    ['withdrawn consent', 'before'],
    ['withdrawn consent', 'after'],
  ])('%s %s ready starts no further history call, and the next build reads the rest', async (what, when) => {
    addCommits(store, 40);
    let stopped = false;
    const answers = gate();
    const parts = gate();
    const r = rig({
      hold: () => answers.wait,
      holdWriter: (name) => (when === 'before' && name === 'parts' ? parts.wait : undefined),
    });
    let ready = false;
    const running = buildNotes(
      deps(r, {
        meetingActive: () => stopped && what === 'a meeting',
        consent: () => ({ on: !(stopped && what === 'withdrawn consent') }),
        onProgress: (p) => void (ready ||= p.ready),
      }),
    );
    // No file is read here, so sixteen calls are open at once.
    await vi.waitFor(() => expect(r.mining).toHaveLength(16));
    if (when === 'after') await vi.waitFor(() => expect(ready).toBe(true));
    stopped = true;
    answers.open();
    parts.open();
    const res = await running;
    const code = what === 'a meeting' ? 'meeting' : 'consent';
    // Before ready the build ends for it; a project that is ready stays finished, and says why history is left.
    if (when === 'before') expect(res.reason).toBe(code);
    else expect(res).toMatchObject({ reason: 'finished', historyStop: { code }, historyRemaining: 24 });
    expect(ready).toBe(when === 'after');
    expect(r.mining).toHaveLength(16);
    const again = rig();
    const next = await buildNotes(deps(again));
    expect(next.reason).toBe('finished');
    expect(again.mining).toHaveLength(24);
  });

  it('a stop during the history keeps every page and the overview stored', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    let meeting = false;
    let atStop = 0;
    const { res, r } = await buildHeld(
      {
        onMining: (kind, sent) => {
          if (kind !== 'discussion') return;
          meeting = true;
          atStop = sent;
        },
      },
      { meetingActive: () => meeting },
      ['discussion'],
    );
    // The call the meeting came in during was the last one, so nothing is left to say anything of.
    expect(res.reason).toBe('finished');
    // Nothing more was sent after it: no further piece and no call for a page.
    expect(r.order).toHaveLength(atStop);
    expect(res.historyStop).toBeUndefined();
    const tree = new NoteTree(store);
    expect(
      tree
        .catalogue()
        .map((n) => n.id)
        .sort(),
    ).toEqual(['app', 'billing', 'deploy', 'extra', 'queue', 'settings', 'system']);
    for (const n of tree.catalogue()) expect(n.status).toBe('ok');
    expect(store.topics.all().every((t) => t.status === 'written')).toBe(true);
    expect(res.pages).toEqual({ written: 5, planned: 5 });
  });

  it('an account refused before ready ends the build with that error, and it is never ready', async () => {
    addCommits(store, 1);
    const r = rig();
    const seen: BuildProgress[] = [];
    const run: Rig['run'] = async (opts) => {
      if (opts.instructions === MINING_INSTRUCTIONS) throw Object.assign(new Error('x'), { statusCode: 401 });
      return r.run(opts);
    };
    const res = await buildNotes(deps(r, { run, onProgress: (p) => seen.push(p) }));
    expect(res.reason).toBe('error');
    expect(seen.some((p) => p.ready)).toBe(false);
  });

  it('an account refused while other history calls are still open does not let the project become ready', async () => {
    addCommits(store, 2);
    const open = gate();
    const r = rig({
      hold: () => open.wait,
      // The open call is answered a while after the last thing the project waits for to be ready.
      holdWriter: async (name) => {
        if (name === 'chapters') setTimeout(open.open, 100);
      },
    });
    let refused = false;
    const run: Rig['run'] = async (opts) => {
      if (opts.instructions === MINING_INSTRUCTIONS && !refused) {
        refused = true;
        throw Object.assign(new Error('x'), { statusCode: 401 });
      }
      return r.run(opts);
    };
    const seen: BuildProgress[] = [];
    const res = await buildNotes(deps(r, { run, onProgress: (p) => seen.push(p) }));
    expect(res.reason).toBe('error');
    expect(seen.some((p) => p.ready)).toBe(false);
  });

  /** An error with this HTTP status. */
  const status = (code: number): Error => Object.assign(new Error('x'), { statusCode: code });

  it.each([
    [
      'the provider refuses every part',
      (): string => {
        throw status(400);
      },
    ],
    ['no part can be read', (): string => 'I cannot write that.'],
  ])('a build that ends before ready counts the history calls that were open: %s', async (_name, parts) => {
    addCommits(store, 2);
    const open = gate();
    const r = rig({
      cost: 0.5,
      hold: () => open.wait,
      script: {
        reply: (c) => {
          if (c.kind !== 'parts') return undefined;
          // The history is answered a while after the last part has ended.
          setTimeout(open.open, 100);
          return parts();
        },
      },
    });
    const res = await buildNotes(deps(r));
    expect(res.reason).toBe('error');
    expect(res.stages.find((s) => s.name === 'decisions')).toMatchObject({ steps: 2 });
    expect(res.spentUsd).toBeGreaterThanOrEqual(1);
  });

  it('reads no history when the provider fails the opening', async () => {
    addCommits(store, 2);
    const r = rig();
    const run: Rig['run'] = async (opts) => {
      if (opts.instructions !== MINING_INSTRUCTIONS) throw status(404);
      return r.run(opts);
    };
    const res = await buildNotes(deps(r, { run }));
    expect(res.reason).toBe('error');
    expect(r.mining).toHaveLength(0);
  });

  it('starts no further history call once no part could be stored, and keeps what the open ones found', async () => {
    addCommits(store, 40);
    const open = gate();
    const r = rig({
      commitRecords: true,
      hold: () => open.wait,
      script: {
        reply: (c) => {
          if (c.kind !== 'parts') return undefined;
          setTimeout(open.open, 100);
          return 'I cannot write that.';
        },
      },
    });
    const res = await buildNotes(deps(r));
    expect(res.reason).toBe('error');
    expect(r.mining).toHaveLength(16);
    expect(buildEpisodes(store)).toHaveLength(24);
    expect(store.decisions.all().length).toBeGreaterThan(0);
  });

  it.each([
    ['without an embedding model', false],
    ['with one, while the guide is still being written', true],
  ])('starts no further history call once the files have ended in an error, %s', async (_, embeds) => {
    store.close();
    store = codeStore();
    addCommits(store, 40);
    const open = gate();
    const guide = gate();
    const r: Rig = rig({
      hold: () => open.wait,
      script: {
        // The files are refused once history calls are open, and those are answered a while after that, the guide's parts later still.
        onCall: (c) => {
          if (c.kind === 'files') return vi.waitFor(() => expect(r.mining.length).toBeGreaterThan(0));
          return c.kind === 'parts' && embeds ? guide.wait : undefined;
        },
        reply: (c) => {
          if (c.kind !== 'files') return undefined;
          setTimeout(open.open, 100);
          setTimeout(guide.open, 300);
          throw status(401);
        },
      },
    });
    const res = await buildNotes(deps(r, embeds ? { embedder: async () => fakeEmbedder() } : {}));
    expect(res.reason).toBe('error');
    expect(r.mining).toHaveLength(4);
  });

  it('has at most eight history calls open with a provider at an address of the person', async () => {
    addCommits(store, 40);
    const open = gate();
    const r = rig({ hold: () => open.wait });
    const running = buildNotes(
      deps(r, {
        llm: () => ({
          provider: 'ollama',
          model: 'some-model',
          apiKey: null,
          baseURL: 'http://localhost:11434',
          pricing: 'free',
        }),
        currentProvider: () => 'ollama',
      }),
    );
    await vi.waitFor(() => expect(r.mining.length).toBeGreaterThanOrEqual(8));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(r.mining).toHaveLength(8);
    open.open();
    await running;
    expect(r.mining).toHaveLength(40);
  });

  /**
   * A build whose history calls are answered once it is ready, but for those `later` picks by their number, which wait
   * until `rest` is opened.
   */
  function pausedAfterReady(
    later: (n: number) => boolean,
    over: Parameters<typeof rig>[0] = {},
    atReady: () => void = () => {},
    extra: Parameters<typeof buildDeps>[1] = {},
  ) {
    const ready = gate();
    const rest = gate();
    let n = 0;
    let isReady = false;
    const r = rig({ ...over, hold: () => (later(n++) ? rest.wait : ready.wait) });
    const running = buildNotes(
      deps(r, {
        ...extra,
        onProgress: (p) => {
          if (!p.ready || isReady) return;
          isReady = true;
          atReady();
          ready.open();
        },
      }),
    );
    return { r, rest, running, isReady: () => isReady };
  }

  it('makes decisions found after ready usable while the pass goes on', async () => {
    addCommits(store, 60);
    const reload = vi.spyOn(lookups, 'reload');
    const why = (): string => new NoteTree(store).node('queue')?.text ?? '';
    let reloadsAtReady = 0;
    // A minute passes from the moment the project is ready.
    let later = 0;
    const { rest, running, isReady } = pausedAfterReady(
      (n) => n >= 45,
      { commitRecords: true },
      () => {
        reloadsAtReady = reload.mock.calls.length;
        later = 60_000;
      },
      { clock: { ...realClock, now: () => Date.now() + later } },
    );
    await vi.waitFor(() => expect(isReady()).toBe(true));
    await vi.waitFor(() => expect(why()).toContain('Choice from commit'));
    expect(store.docs.search('SQLite', 5, ['decision']).length).toBeGreaterThan(0);
    await vi.waitFor(() => expect(reload.mock.calls.length).toBeGreaterThan(reloadsAtReady));
    rest.open();
    await running;
  });

  it('builds the why sections again only when a minute has passed as well as forty pieces', async () => {
    addCommits(store, 90);
    const reload = vi.spyOn(lookups, 'reload');
    let later = 0;
    const { r, rest, running, isReady } = pausedAfterReady(
      (n) => n >= 85,
      { commitRecords: true },
      () => {},
      { clock: { ...realClock, now: () => Date.now() + later } },
    );
    await vi.waitFor(() => expect(isReady()).toBe(true));
    const reloadsAtReady = reload.mock.calls.length;
    // The pieces after ready are far more than forty, and all but the held ones are answered.
    await vi.waitFor(() => expect(r.mining.length).toBeGreaterThanOrEqual(90));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reload.mock.calls.length).toBe(reloadsAtReady);
    later = 60_000;
    rest.open();
    await running;
  });

  it('keeps the spend while the pass runs after ready', async () => {
    addCommits(store, 40);
    let later = 0;
    const real = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => real() + later);
    const most = gate();
    const last = gate();
    let n = 0;
    let ready = false;
    const r = rig({ cost: 1, hold: () => (n++ === 39 ? last.wait : most.wait) });
    const running = buildNotes(deps(r, { onProgress: (p) => void (ready ||= p.ready) }));
    await vi.waitFor(() => expect(ready).toBe(true));
    const atReady = readSpent(store);
    later = 60_000;
    most.open();
    // One call is still open, so the pass has not ended.
    await vi.waitFor(() => expect(readSpent(store)).toBeGreaterThan(atReady + 0.5));
    last.open();
    await running;
  });

  const overloaded = (): Error => Object.assign(new Error('high demand'), { statusCode: 503 });
  /** The rig, except that the history calls of these kinds meet an overloaded provider every time. */
  const busyFor =
    (r: Rig, kinds: Array<Episode['kind']>): Rig['run'] =>
    async (opts) => {
      if (opts.instructions === MINING_INSTRUCTIONS && kinds.includes(kindOfMessage(String(opts.messages[0].content))))
        throw overloaded();
      return r.run(opts);
    };

  /** What a build says when the provider stayed busy for the history. */
  const busy = historyStopFor('overloaded', 'anthropic', 'm');

  it('a provider too busy for the conversations leaves the project finished and says so, pages kept', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    const r = rig();
    const res = await buildNotes(deps(r, { run: busyFor(r, ['discussion']) }));
    expect(res.reason).toBe('finished');
    expect(res.historyStop).toEqual(busy);
    expect(res.historyRemaining).toBe(1);
    expect(res.pages).toEqual({ written: 5, planned: 5 });
    expect(new NoteTree(store).node('system')?.status).toBe('ok');
  });

  it('a provider too busy for any of the history leaves the project ready, pages kept, and every piece unread', async () => {
    addCommits(store, 2);
    addSession(store, 's1', T);
    const r = rig();
    const seen: BuildProgress[] = [];
    const res = await buildNotes(
      deps(r, { run: busyFor(r, ['commit', 'discussion']), onProgress: (p) => seen.push(p) }),
    );
    expect(res.reason).toBe('finished');
    expect(res.historyStop).toEqual(busy);
    expect(res.pages).toEqual({ written: 5, planned: 5 });
    expect(res.historyRemaining).toBe(3);
    expect(seen.some((p) => p.ready)).toBe(true);
  });

  /** A reading row in the last report of the build. */
  const rowOf = (seen: BuildProgress[], name: string) => seen.at(-1)!.rows.find((x) => x.name === name);

  it('a pass the provider was too busy for before its first answer is shown with the time it took, not as done at once', async () => {
    addCommits(store, 2);
    const r = rig();
    const seen: BuildProgress[] = [];
    const res = await buildNotes(deps(r, { run: busyFor(r, ['commit']), onProgress: (p) => seen.push(p) }));
    expect(res.historyStop).toEqual(busy);
    expect(res.historyRemaining).toBe(2);
    expect(rowOf(seen, 'decisions')).toMatchObject({ state: 'done' });
    // A row marked done at once carries no time; this pass ran, and pieces are left.
    expect(rowOf(seen, 'decisions')).toHaveProperty('ms');
  });

  it('a pass with nothing to read is shown done at once, with no time against it', async () => {
    const seen: BuildProgress[] = [];
    const res = await buildNotes(deps(rig(), { onProgress: (p) => seen.push(p) }));
    expect(res.reason).toBe('finished');
    expect(rowOf(seen, 'decisions')).toMatchObject({ state: 'done' });
    expect(rowOf(seen, 'decisions')).not.toHaveProperty('ms');
    expect(rowOf(seen, 'history')).toBeUndefined();
  });

  it('the next build reads the pieces the busy provider left', async () => {
    addCommits(store, 2);
    const r = rig();
    const first = await buildNotes(deps(r, { run: busyFor(r, ['commit']) }));
    expect(first.historyStop).toEqual(busy);
    const again = rig();
    const second = await buildNotes(deps(again));
    expect(second.reason).toBe('finished');
    expect(again.mining.filter((m) => m.kind === 'commit')).toHaveLength(2);
    expect(second.historyRemaining).toBe(0);
  });

  it('withdrawing the agreement during the last history call leaves a finished build', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    let withdrawn = false;
    let atStop = 0;
    const { res, r } = await buildHeld(
      {
        onMining: (kind, sent) => {
          if (kind !== 'discussion') return;
          withdrawn = true;
          atStop = sent;
        },
      },
      { consent: () => ({ on: !withdrawn }) },
      ['discussion'],
    );
    // The one call the agreement went during was the last: nothing is left to read, and nothing to say of it.
    expect(res.reason).toBe('finished');
    expect(res.historyStop).toBeUndefined();
    expect(r.order).toHaveLength(atStop);
    expect(new NoteTree(store).node('system')?.status).toBe('ok');
  });

  it.each<[string, string]>([
    ['a meeting', 'meeting'],
    ['Stop', 'cancelled'],
    ['a refused key', 'auth'],
  ])('a usable project with no page due goes on to ready through %s met before it', async (what, code) => {
    addCommits(store, 5);
    const first = rig();
    await buildNotes(deps(first, { run: busyFor(first, ['commit']) }));
    expect(new NoteTree(store).count()).toBeGreaterThan(0);

    let meeting = false;
    const stop = new AbortController();
    const met = gate();
    const r = rig();
    const run: Rig['run'] = async (opts) => {
      expect(opts.instructions).toBe(MINING_INSTRUCTIONS);
      if (what === 'a meeting') meeting = true;
      else if (what === 'Stop') stop.abort();
      setTimeout(met.open, 50);
      if (what === 'a refused key') throw Object.assign(new Error('x'), { statusCode: 401 });
      return r.run(opts);
    };
    const res = await buildNotes(
      deps(r, {
        run,
        meetingActive: () => meeting,
        signal: stop.signal,
        // Asked by the files before the build is ready: it is held there until the first history call has been made.
        embedder: async () => {
          await met.wait;
          return null;
        },
      }),
    );
    expect(res).toMatchObject({ reason: 'finished', historyStop: { code } });
    expect(res.historyRemaining).toBeGreaterThan(0);
  });

  it.each<[string, string]>([
    ['a refused call', 'error'],
    ['a meeting', 'meeting'],
    ['Stop', 'cancelled'],
  ])('a usable project with files left unread ends with its reason through %s in the files', async (what, reason) => {
    addCommits(store, 5);
    giveCode(store, 'src/queue.ts');
    await buildNotes(deps(rig()));
    expect(new NoteTree(store).count()).toBeGreaterThan(0);
    // The files are due to be gone through again, with no page due.
    rawSql(store, 'DELETE FROM entry_files').run();
    addCommits(store, 10);

    let meeting = false;
    const stop = new AbortController();
    const r = rig();
    const run: Rig['run'] = async (opts) => {
      if (opts.instructions !== SENTENCES_INSTRUCTIONS) return r.run(opts);
      if (what === 'a meeting') meeting = true;
      else if (what === 'Stop') stop.abort();
      else throw Object.assign(new Error('x'), { statusCode: 402 });
      return r.run(opts);
    };
    const res = await buildNotes(deps(r, { run, meetingActive: () => meeting, signal: stop.signal }));
    expect(res.reason).toBe(reason);
    expect(res.historyStop).toBeUndefined();
  });

  it('a pass that throws leaves a project that is ready finished, and the next build reads what it left', async () => {
    addCommits(store, 40);
    let answered = 0;
    let boom = false;
    // The pass fails outside the model call (the consent read throws once, between two calls), so it returns no result.
    const consent = () => {
      if (boom) {
        boom = false;
        throw new Error('consent unreadable');
      }
      return { on: true };
    };
    const { res, r } = await buildHeld({ onMining: () => void (boom ||= ++answered === 1) }, { consent });
    expect(res.reason).toBe('finished');
    expect(res.historyStop).toMatchObject({ code: 'app error' });
    expect(res.historyRemaining).toBe(buildEpisodes(store).length);
    expect(r.mining.length).toBeLessThan(40);
    const left = buildEpisodes(store).length;
    expect(left).toBeGreaterThan(0);
    const again = rig();
    await buildNotes(deps(again));
    expect(again.mining).toHaveLength(left);
  });

  it('reports the time until ready without the history read after it, and the total with it', async () => {
    addCommits(store, 2);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    // A clock the test moves: every call advances it by an amount of its own, so nothing depends on how long a call really took.
    let clock = 5_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const ready = gate();
    const inner = rig({ hold: () => ready.wait, onMining: () => void (clock += 1000) });
    const run: Rig['run'] = async (opts) => {
      if (opts.instructions !== MINING_INSTRUCTIONS) clock += 100;
      return inner.run(opts);
    };
    const res = await buildNotes(deps(inner, { run, onProgress: (p) => void (p.ready && ready.open()) }));
    // Four writer calls (the opening, the parts in two, the chapters) at 100; the history is answered after them.
    expect(res.msUntilReady).toBe(4 * 100);
    expect(res.msTotal).toBe(4 * 100 + 4 * 1000);
    expect(res.stages.find((s) => s.name === 'history')!.wallMs).toBe(4000);
  });

  it('gives the counts as they were when the project became ready, apart from those at the end', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    const stored = async (): Promise<void> => {
      await vi.waitFor(() => expect(store.decisions.all()).toHaveLength(1));
    };
    const ready = gate();
    const r = rig({
      recordFor: () => true,
      commitRecords: true,
      hold: (kind) => (kind === 'commit' ? undefined : ready.wait),
      holdWriter: (name) => (name === 'chapters' ? stored() : undefined),
    });
    const res = await buildNotes(deps(r, { onProgress: (p) => void (p.ready && ready.open()) }));
    expect(res.atReady).toBeDefined();
    expect(res.atReady!.piecesReadByKind).toEqual({ code: 0, commit: 1, discussion: 0, memory: 0 });
    // At ready the ledger holds the one record of the commit, counted by its status; the other two records come after.
    const commitRecord = store.decisions.all().find((d) => d.title === 'Choice from commit')!;
    expect(commitRecord).toBeDefined();
    expect(res.atReady!.decisions).toEqual({ total: 1, byStatus: { [commitRecord.status]: 1 } });
    expect(store.decisions.all()).toHaveLength(3);
    expect(res.historyPass!.byKind).toEqual({ code: 0, commit: 1, discussion: 1, memory: 1 });
  });

  it('reports before ready as decisions and after as history, with numbers that go on', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    const { seen } = await buildHeld({}, {}, ['discussion', 'memory']);
    expect(seen.map((p) => p.stage).filter((s, i, a) => a.indexOf(s) === i)).toEqual([
      'map',
      'decisions',
      'pages',
      'history',
    ]);
    const reading = seen.filter((p) => p.stage === 'history' && p.reading);
    expect(reading.every((p) => p.ready)).toBe(true);
    expect(reading[0].reading).toEqual({ done: 1, total: 3 });
    expect(reading.at(-1)!.reading).toEqual({ done: 3, total: 3 });
    expect(reading[0].rows.find((x) => x.name === 'history')).toMatchObject({ state: 'running', done: 1, total: 3 });
    expect(seen.at(-1)!.rows.find((x) => x.name === 'history')).toMatchObject({ state: 'done', done: 3, total: 3 });
  });

  it('the decisions row keeps its done and total in a report that carries no reading', async () => {
    addCommits(store, 1);
    const seen: BuildProgress[] = [];
    await buildNotes(deps(rig(), { onProgress: (p) => seen.push(p) }));
    const withCount = seen.findIndex((p) => p.stage === 'decisions' && p.reading);
    expect(withCount).toBeGreaterThan(-1);
    // The parts are written beside the pass, so reports without a reading come while it runs and after it.
    const later = seen
      .slice(withCount)
      .reverse()
      .find((p) => !p.reading);
    expect(later).toBeDefined();
    expect(later!.rows.find((r) => r.name === 'decisions')).toMatchObject({ done: 1, total: 1 });
  });

  it('a build on complete notes reads the conversations and notes that are still unread, and ends finished', async () => {
    addCommits(store, 1);
    const first = rig();
    const r1 = await buildNotes(deps(first));
    expect(r1.reason).toBe('finished');
    // The project notes are complete. Conversations and memory notes that no build has read yet are read next.
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    const { res: r2, r: second } = await buildHeld();
    expect(r2.reason).toBe('finished');
    expect(second.order.map((o) => (o.startsWith('mining:') ? o : 'writer'))).toEqual([
      'mining:discussion',
      'mining:memory',
    ]);
    expect(r2.stages.map((s) => s.name)).toEqual(['history']);
    expect(
      store.decisions
        .all()
        .map((d) => d.title)
        .sort(),
    ).toEqual(['Choice from discussion', 'Choice from memory']);
    expect(r2.historyRemaining).toBe(0);
  });

  it.each<[string, () => Error]>([
    ['timeout', () => Object.assign(new Error('x'), { name: 'TimeoutError' })],
    ['rate limit', () => Object.assign(new Error('x'), { statusCode: 429 })],
    ['network', () => new TypeError('fetch failed')],
  ])('a ready project says that the history stopped on: %s', async (code, fail) => {
    addCommits(store, 5);
    const r = rig();
    const seen: BuildProgress[] = [];
    let ready = false;
    const run: Rig['run'] = async (opts) => {
      if (opts.instructions !== MINING_INSTRUCTIONS) return r.run(opts);
      await vi.waitFor(() => expect(ready).toBe(true));
      throw fail();
    };
    const res = await buildNotes(
      deps(r, {
        run,
        onProgress: (p) => {
          ready ||= p.ready;
          seen.push(p);
        },
      }),
    );
    expect(res).toMatchObject({ reason: 'finished', historyStop: { code }, historyRemaining: 5 });
    expect(res.pages).toEqual({ written: 5, planned: 5 });
  });
});
