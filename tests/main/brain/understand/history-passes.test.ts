import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chunkFile } from '../../../../src/main/brain/index/chunks';
import { Store } from '../../../../src/main/brain/index/store';
import { DECISION_RULES_VERSION } from '../../../../src/main/brain/understand/decisions';
import {
  allEpisodes,
  buildEpisodes,
  episodePlan,
  FIRST_PASS_KINDS,
  LATER_PASS_KINDS,
  MAX_CODE_EPISODES,
} from '../../../../src/main/brain/understand/episodes';
import type { Episode } from '../../../../src/main/brain/model/episode';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import {
  DEFAULT_MAX_EPISODES,
  mineDecisions,
  MINING_INSTRUCTIONS,
  MINING_MAX_OUTPUT_TOKENS,
  miningMessage,
  type MiningDeps,
} from '../../../../src/main/services/notes/decision-mining';
import type { RunAgentOptions, RunAgentResult } from '../../../../src/main/services/llm/ai-sdk';
import { buildNotes, HISTORY_BUSY } from '../../../../src/main/services/notes/build/orchestrator';
import { planPagesMessage } from '../../../../src/main/services/notes/build/messages';
import type { BuildProgress, NotesBuildDeps } from '../../../../src/main/services/notes/build/types';
import { buildDeps, newStore, seedMap, stagedAgent } from '../../../helpers/staged-agent';
import { estimateCost } from '../../../../src/main/services/llm/prices';
import { EXTRACT_MODELS } from '../../../../src/shared/models';

// The ledger reads what explains the code first: code comments and commit messages before the pages are written (the
// decisions stage), conversations and memory notes after the project is ready (the history stage). Each test names the
// rule it protects.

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

const kindOfMessage = (m: string): Episode['kind'] =>
  m.includes('Discussion in session')
    ? 'discussion'
    : m.includes('[memory:')
      ? 'memory'
      : m.includes('Code comments in')
        ? 'code'
        : 'commit';

describe('episodePlan with a kind filter', () => {
  it('filters after the order and the bound on code pieces, so the order inside a kind is the unfiltered order', () => {
    const store = new Store(':memory:');
    const n = MAX_CODE_EPISODES + 5;
    for (let i = 0; i < n; i++) addCodeFile(store, `src/f${String(i).padStart(3, '0')}.ts`, COMMENT(i));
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
      Array.from({ length: n }, (_, i) => ({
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
    expect(all.filter((e) => e.kind === 'code')).toHaveLength(MAX_CODE_EPISODES);
    const first = episodePlan(store, FIRST_PASS_KINDS).episodes;
    const later = episodePlan(store, LATER_PASS_KINDS).episodes;
    expect(first.map((e) => e.id)).toEqual(
      all.filter((e) => e.kind === 'code' || e.kind === 'commit').map((e) => e.id),
    );
    expect(later.map((e) => e.id)).toEqual(
      all.filter((e) => e.kind === 'discussion' || e.kind === 'memory').map((e) => e.id),
    );
    expect(first).toHaveLength(MAX_CODE_EPISODES + 3);
    expect(later.map((e) => e.kind).sort()).toEqual(['discussion', 'memory']);
    // The two filters together are the whole plan.
    expect(first.length + later.length).toBe(all.length);
  });

  it('counts the pieces left out for failing only in the kinds asked for', () => {
    const store = new Store(':memory:');
    addCommits(store, 1);
    addMemory(store, ['a.md']);
    for (const e of allEpisodes(store)) {
      store.decisions.recordEpisodeFailure(e.id, e.hash, DECISION_RULES_VERSION);
      store.decisions.recordEpisodeFailure(e.id, e.hash, DECISION_RULES_VERSION);
    }
    expect(episodePlan(store).leftOut).toBe(2);
    expect(episodePlan(store, FIRST_PASS_KINDS).leftOut).toBe(1);
    expect(episodePlan(store, LATER_PASS_KINDS).leftOut).toBe(1);
    expect(episodePlan(store, ['discussion']).leftOut).toBe(0);
    expect(episodePlan(store).episodes).toHaveLength(0);
  });
});

describe('mineDecisions with a kind list', () => {
  function mixed(): Store {
    const store = new Store(':memory:');
    addCommits(store, 3);
    addSession(store, 's1', T);
    addSession(store, 's2', T + DAY);
    addMemory(store, ['a.md', 'b.md']);
    return store;
  }
  function recorder() {
    const messages: string[] = [];
    const call: MiningDeps['call'] = async (_i, message) => {
      messages.push(message);
      return { text: reply(), costUsd: 0 };
    };
    return { call, messages };
  }
  const base = (store: Store, call: MiningDeps['call'], over: Partial<MiningDeps> = {}): MiningDeps => ({
    store,
    call,
    model: 'claude-haiku-5-5',
    providerId: 'anthropic',
    shouldStop: () => false,
    redact: async (t) => t,
    ...over,
  });

  it('reads only pieces of the kinds named, each kind in the unchanged order, and the other kinds stay unread', async () => {
    const store = mixed();
    const plan = buildEpisodes(store);
    const a = recorder();
    const r1 = await mineDecisions(base(store, a.call, { kinds: FIRST_PASS_KINDS }));
    expect(a.messages).toEqual(plan.filter((e) => e.kind === 'commit' || e.kind === 'code').map(miningMessage));
    expect(r1).toMatchObject({ episodes: 3, remaining: 0 });
    expect(r1.byKind).toMatchObject({ commit: 3, code: 0, discussion: 0, memory: 0 });
    const b = recorder();
    const r2 = await mineDecisions(base(store, b.call, { kinds: LATER_PASS_KINDS }));
    expect(b.messages).toEqual(plan.filter((e) => e.kind === 'discussion' || e.kind === 'memory').map(miningMessage));
    expect(b.messages.every((m) => kindOfMessage(m) === 'discussion' || kindOfMessage(m) === 'memory')).toBe(true);
    expect(r2).toMatchObject({ episodes: 4, remaining: 0 });
    expect(r2.byKind).toMatchObject({ commit: 0, discussion: 2, memory: 2 });
  });

  it('with no list reads every kind, as before', async () => {
    const store = mixed();
    const plan = buildEpisodes(store);
    const a = recorder();
    const r = await mineDecisions(base(store, a.call));
    expect(r.episodes).toBe(7);
    expect(a.messages).toEqual(plan.map(miningMessage));
  });

  it('reads nothing when the count left is 0 and reports what is left in its kinds', async () => {
    const store = mixed();
    const a = recorder();
    const r = await mineDecisions(base(store, a.call, { kinds: LATER_PASS_KINDS, maxEpisodes: 0 }));
    expect(a.messages).toEqual([]);
    expect(r).toMatchObject({ episodes: 0, remaining: 4, stopped: false });
  });
});

describe('the two passes of a build', () => {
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
      onMining?: (kind: Episode['kind']) => void;
      recordFor?: (kind: Episode['kind']) => boolean;
      commitRecords?: boolean;
      afterWriter?: (name: string) => void;
    } = {},
  ): Rig {
    const inner = stagedAgent(over.stepCost === undefined ? {} : { stepCost: over.stepCost });
    const order: string[] = [];
    const mining: Rig['mining'] = [];
    const run: Rig['run'] = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      if (Object.keys(opts.tools).length === 0) {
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
        over.onMining?.(kind);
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
      // The tracing run of a page takes no note and leaves no record; the single run that follows it is the page's call.
      if ('done_tracing' in opts.tools) return inner.run(opts);
      const before = inner.calls.length;
      const r = await inner.run(opts);
      order.push(inner.kinds()[before]);
      over.afterWriter?.(inner.kinds()[before]);
      return r;
    };
    return { order, mining, run };
  }

  let store: Store;
  beforeEach(() => {
    store = newStore();
    seedMap(store);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    store.close();
  });

  const deps = (r: Rig, over: Parameters<typeof buildDeps>[1] = {}) =>
    buildDeps(store, { run: r.run, redact: async (t) => t, consent: () => ({ on: true }), ...over });

  it('reads code and commit pieces before the pages, conversations and notes after the project is ready', async () => {
    addCodeFile(store, 'src/queue.ts', COMMENT(1));
    addCommits(store, 2);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    const plan = buildEpisodes(store);
    const r = rig();
    const res = await buildNotes(deps(r));
    expect(res.reason).toBe('finished');
    const first = plan.filter((e) => e.kind === 'code' || e.kind === 'commit').map(miningMessage);
    const later = plan.filter((e) => e.kind === 'discussion' || e.kind === 'memory').map(miningMessage);
    expect(first).toHaveLength(3);
    expect(later).toHaveLength(2);
    expect(r.mining.map((m) => m.message)).toEqual([...first, ...later]);
    const names = r.order.map((o) => (o.startsWith('mining:') ? 'mining' : o));
    expect(names).toEqual([
      'mining',
      'mining',
      'mining',
      'page:app',
      'page:queue',
      'page:billing',
      'page:deploy',
      'page:extra',
      'system-final',
      'mining',
      'mining',
    ]);
    expect(res.stages.map((s) => s.name)).toEqual(['decisions', 'pages', 'system', 'history']);
    expect(res.stages.find((s) => s.name === 'decisions')!.steps).toBe(3);
    expect(res.stages.find((s) => s.name === 'history')!.steps).toBe(2);
    expect(res.historyRemaining).toBe(0);
  });

  it('with 150 pieces of code and commits the second pass reads nothing and reports what is left', async () => {
    addCommits(store, DEFAULT_MAX_EPISODES);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    const r = rig();
    const res = await buildNotes(deps(r));
    expect(r.mining).toHaveLength(150);
    expect(r.mining.every((m) => m.kind === 'commit')).toBe(true);
    expect(res.historyRemaining).toBe(2);
    expect(res.historyPass).toMatchObject({ episodes: 150, remaining: 2 });
    expect(res.stages.some((s) => s.name === 'history')).toBe(false);
  });

  it('never reads more than 150 pieces in the two passes together: the second reads what the first left of them', async () => {
    addCommits(store, 60);
    addMemory(
      store,
      Array.from({ length: 100 }, (_, i) => `n${String(i).padStart(3, '0')}.md`),
    );
    const r = rig();
    const res = await buildNotes(deps(r));
    expect(r.mining.filter((m) => m.kind === 'commit')).toHaveLength(60);
    expect(r.mining.filter((m) => m.kind === 'memory')).toHaveLength(90);
    expect(r.mining).toHaveLength(150);
    expect(res.historyRemaining).toBe(10);
    expect(res.historyPass).toMatchObject({ episodes: 150, remaining: 10 });
  });

  it('attaches the records of the second pass to topics, and marks no page stale and rewrites none because of them', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    const r = rig();
    const res = await buildNotes(deps(r));
    const titles = store.decisions
      .all()
      .map((d) => d.title)
      .sort();
    expect(titles).toEqual(['Choice from discussion', 'Choice from memory']);
    const attached = store.topics.decisionTopicIds();
    for (const d of store.decisions.all()) expect([...(attached.get(d.id) ?? [])]).toContain('queue');
    // Every page and the overview were written once, before the second pass, and none is out of date after it.
    const pageCalls = r.order.filter((o) => o.startsWith('page:'));
    expect(pageCalls.slice().sort()).toEqual(['page:app', 'page:billing', 'page:deploy', 'page:extra', 'page:queue']);
    expect(r.order.filter((o) => o === 'system-final')).toHaveLength(1);
    const tree = new NoteTree(store);
    for (const n of tree.catalogue()) expect(n.status).toBe('ok');
    for (const t of store.topics.all()) expect(t.status).toBe('written');
    expect(res.written.slice().sort()).toEqual(['app', 'billing', 'deploy', 'extra', 'queue', 'system']);
  });

  it('a stop during history ends the build with that reason and leaves every page and the overview stored', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    let meeting = false;
    const r = rig({
      onMining: (kind) => {
        if (kind === 'discussion') meeting = true;
      },
    });
    const res = await buildNotes(deps(r, { meetingActive: () => meeting }));
    expect(res.reason).toBe('meeting');
    const tree = new NoteTree(store);
    expect(
      tree
        .catalogue()
        .map((n) => n.id)
        .sort(),
    ).toEqual(['app', 'billing', 'deploy', 'extra', 'queue', 'system']);
    for (const n of tree.catalogue()) expect(n.status).toBe('ok');
    expect(store.topics.all().every((t) => t.status === 'written')).toBe(true);
    expect(res.pages).toEqual({ written: 5, planned: 5 });
  });

  it('a stop that arrives after the overview and before the history stage ends the build with that reason', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    let meeting = false;
    // The meeting starts as the overview run ends, before the next stage is entered.
    const r = rig({
      afterWriter: (name) => {
        if (name === 'system-final') meeting = true;
      },
    });
    const tree = new NoteTree(store);
    const res = await buildNotes(deps(r, { meetingActive: () => meeting }));
    expect(res.reason).toBe('meeting');
    expect(r.mining.map((m) => m.kind)).toEqual(['commit']);
    expect(res.stages.some((s) => s.name === 'history')).toBe(false);
    expect(tree.node('system')?.status).toBe('ok');
  });

  const overloaded = (): Error => Object.assign(new Error('high demand'), { statusCode: 503 });
  /** The rig, except that the history calls of these kinds meet an overloaded provider every time. */
  const busyFor =
    (r: Rig, kinds: Array<Episode['kind']>): Rig['run'] =>
    async (opts) => {
      if (Object.keys(opts.tools).length === 0 && kinds.includes(kindOfMessage(String(opts.messages[0].content))))
        throw overloaded();
      return r.run(opts);
    };

  it('a provider too busy for the conversations ends the build with the history-busy reason, pages kept', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    const r = rig();
    const res = await buildNotes(deps(r, { run: busyFor(r, ['discussion']) }));
    expect(res.reason).toBe('history-busy');
    expect(res.message).toBe(HISTORY_BUSY);
    expect(res.historyRemaining).toBe(1);
    expect(res.pages).toEqual({ written: 5, planned: 5 });
    expect(new NoteTree(store).node('system')?.status).toBe('ok');
  });

  it('pages cut for the plan and a busy history both reach the message, with the number of pages waiting', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    const r = rig();
    const res = await buildNotes(
      deps(r, { run: busyFor(r, ['discussion']), pageRoom: async () => ({ newPages: 3, pageUpdates: 0 }) }),
    );
    expect(res.reason).toBe('history-busy');
    expect(res.message).toContain(HISTORY_BUSY);
    expect(res.message).toContain(planPagesMessage(2)); // five pages, room for three
  });

  it('a first pass the provider was too busy for ends the build with the same reason and does not start the second pass', async () => {
    addCommits(store, 2);
    addSession(store, 's1', T);
    const r = rig();
    const res = await buildNotes(deps(r, { run: busyFor(r, ['commit']) }));
    expect(res.reason).toBe('history-busy');
    expect(res.message).toBe(HISTORY_BUSY);
    expect(res.pages).toEqual({ written: 5, planned: 5 });
    expect(r.mining.some((m) => m.kind === 'discussion')).toBe(false);
    expect(res.historyRemaining).toBe(2);
  });

  /** A reading row in the last report of the build. */
  const rowOf = (seen: BuildProgress[], name: string) => seen.at(-1)!.rows.find((x) => x.name === name);

  it('a first pass the provider was too busy for before its first answer is shown with the time it took, not as done at once', async () => {
    addCommits(store, 2);
    const r = rig();
    const seen: BuildProgress[] = [];
    const res = await buildNotes(deps(r, { run: busyFor(r, ['commit']), onProgress: (p) => seen.push(p) }));
    expect(res.reason).toBe('history-busy');
    expect(res.historyRemaining).toBe(2);
    expect(rowOf(seen, 'decisions')).toMatchObject({ state: 'done' });
    // A row marked done at once carries no time; this pass ran, and pieces are left.
    expect(rowOf(seen, 'decisions')).toHaveProperty('ms');
  });

  it('a first pass with nothing to read is shown done at once, with no time against it', async () => {
    const seen: BuildProgress[] = [];
    const res = await buildNotes(deps(rig(), { onProgress: (p) => seen.push(p) }));
    expect(res.reason).toBe('finished');
    expect(rowOf(seen, 'decisions')).toMatchObject({ state: 'done' });
    expect(rowOf(seen, 'decisions')).not.toHaveProperty('ms');
  });

  it('Continue preparing reads the pieces the busy provider left, and the build then finishes', async () => {
    addCommits(store, 2);
    const r = rig();
    const first = await buildNotes(deps(r, { run: busyFor(r, ['commit']) }));
    expect(first.reason).toBe('history-busy');
    const again = rig();
    const second = await buildNotes(deps(again));
    expect(second.reason).toBe('finished');
    expect(again.mining.filter((m) => m.kind === 'commit')).toHaveLength(2);
    expect(second.historyRemaining).toBe(0);
  });

  it('withdrawing the agreement during the history stage ends the build with the consent reason', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    let withdrawn = false;
    const r = rig({
      onMining: (kind) => {
        if (kind === 'discussion') withdrawn = true;
      },
    });
    const res = await buildNotes(deps(r, { consent: () => ({ on: !withdrawn }) }));
    expect(res.reason).toBe('consent');
    expect(res.message).toBe('This project has no agreement to send it to the AI provider. 5 of 5 topics have a page.');
    expect(r.mining.some((m) => m.kind === 'memory')).toBe(false);
    expect(new NoteTree(store).node('system')?.status).toBe('ok');
  });

  it('when the first pass throws, the second pass still takes the pieces the first reported, so 150 holds', async () => {
    addCommits(store, 140);
    addMemory(
      store,
      Array.from({ length: 100 }, (_, i) => `n${String(i).padStart(3, '0')}.md`),
    );
    let commits = 0;
    let boom = false;
    const r = rig({
      onMining: (kind) => {
        if (kind === 'commit' && ++commits === 130) boom = true;
      },
    });
    // The first pass fails outside the model call (the consent read throws once, between two calls), so it returns no result.
    const consent = () => {
      if (boom) {
        boom = false;
        throw new Error('consent unreadable');
      }
      return { on: true };
    };
    const res = await buildNotes(deps(r, { consent }));
    expect(res.reason).toBe('finished');
    const commitCalls = r.mining.filter((m) => m.kind === 'commit').length;
    expect(commitCalls).toBeGreaterThanOrEqual(130);
    expect(r.mining.filter((m) => m.kind === 'memory').length).toBeGreaterThan(0);
    expect(r.mining.length).toBeLessThanOrEqual(150);
  });

  it('reports the time until ready without the history stage and the total with it', async () => {
    addCommits(store, 2);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    // A clock the test moves: every call advances it by an amount of its own, so nothing depends on how long a call really took.
    let clock = 5_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const inner = rig({
      onMining: (kind) => {
        clock += kind === 'discussion' || kind === 'memory' ? 1000 : 7;
      },
    });
    const run: Rig['run'] = async (opts) => {
      if (Object.keys(opts.tools).length > 0 && !('done_tracing' in opts.tools)) clock += 100;
      return inner.run(opts);
    };
    const res = await buildNotes(deps(inner, { run }));
    // Six writer calls (five pages, the overview) at 100, two commits at 7; then two history calls at 1000.
    expect(res.msUntilReady).toBe(6 * 100 + 2 * 7);
    expect(res.msTotal).toBe(res.msUntilReady + 2 * 1000);
    const history = res.stages.find((s) => s.name === 'history')!;
    expect(history.wallMs).toBe(2000);
    expect(res.stages.find((s) => s.name === 'decisions')!.wallMs).toBe(14);
  });

  it('gives the counts as they were when the project became ready, apart from those at the end', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    const res = await buildNotes(deps(rig({ recordFor: () => true, commitRecords: true })));
    expect(res.atReady).toBeDefined();
    expect(res.atReady!.piecesReadByKind).toEqual({ code: 0, commit: 1, discussion: 0, memory: 0 });
    // At ready the ledger holds the one record of the commit, counted by its status; the two records of the second pass come after.
    const commitRecord = store.decisions.all().find((d) => d.title === 'Choice from commit')!;
    expect(commitRecord).toBeDefined();
    expect(res.atReady!.decisions).toEqual({ total: 1, byStatus: { [commitRecord.status]: 1 } });
    expect(store.decisions.all()).toHaveLength(3);
    expect(res.historyPass!.byKind).toEqual({ code: 0, commit: 1, discussion: 1, memory: 1 });
  });

  it('reports progress for the history stage, with the count of pieces read', async () => {
    addCommits(store, 1);
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    const seen: BuildProgress[] = [];
    await buildNotes(deps(rig(), { onProgress: (p) => seen.push(p) }));
    expect(seen.map((p) => p.stage).filter((s, i, a) => a.indexOf(s) === i)).toEqual([
      'map',
      'decisions',
      'pages',
      'system',
      'history',
    ]);
    const reading = seen.filter((p) => p.stage === 'history' && p.reading).map((p) => p.reading);
    expect(reading.at(-1)).toEqual({ done: 2, total: 2 });
  });

  it('the decisions row keeps its done and total in a report that carries no reading', async () => {
    addCommits(store, 1);
    const seen: BuildProgress[] = [];
    await buildNotes(deps(rig(), { onProgress: (p) => seen.push(p) }));
    const withCount = seen.findIndex((p) => p.stage === 'decisions' && p.reading);
    expect(withCount).toBeGreaterThan(-1);
    const later = seen.slice(withCount).find((p) => !p.reading);
    expect(later).toBeDefined();
    expect(later!.rows.find((r) => r.name === 'decisions')).toMatchObject({ done: 1, total: 1 });
  });

  it('a build on complete notes reads the conversations and notes that are still unread, and ends finished', async () => {
    addCommits(store, 1);
    const first = rig();
    const r1 = await buildNotes(deps(first));
    expect(r1.reason).toBe('finished');
    // The project notes are complete. Conversations and memory notes that no pass has read yet (as in an index built before the two passes) are read next.
    addSession(store, 's1', T);
    addMemory(store, ['a.md']);
    const second = rig();
    const r2 = await buildNotes(deps(second));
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
});
