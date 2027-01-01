import { tempDir } from '../../../helpers/temp';
import { copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { buildEpisodes } from '../../../../src/main/brain/understand/episodes';
import {
  MINING_INSTRUCTIONS,
  MINING_MAX_OUTPUT_TOKENS,
  mineDecisions,
} from '../../../../src/main/services/notes/decision-mining';
import { buildNotes } from '../../../../src/main/services/notes/build/orchestrator';
import type { NotesBuildDeps } from '../../../../src/main/services/notes/build/types';
import { runAgent, type RunAgentOptions, type RunAgentResult } from '../../../../src/main/services/llm/ai-sdk';
import { EXTRACT_MODELS } from '../../../../src/shared/models';
import { createFixtureProject, type Fixture } from '../../../helpers/fixture-project';
import { guideAgent } from '../../../helpers/guide-agent';
import {
  SHA1,
  SHA2,
  SHA3,
  SHA4,
  SHA5,
  SHA6,
  T,
  QUOTE1,
  QUOTE2,
  commitDoc,
  seed,
  record,
  reply,
  ref,
  scriptedCall,
  noRedact,
  deps,
  shaOf,
  seedMany,
} from '../../../helpers/decision-mining';

describe('buildNotes with mining', () => {
  let fx: Fixture;
  let base: string;
  let n = 0;
  beforeAll(async () => {
    fx = createFixtureProject(tempDir('hd-mine-'));
    base = join(fx.base, 'index.db');
    await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath: base, claudeDir: fx.claudeDir });
  });
  afterAll(() => rmSync(fx.base, { recursive: true, force: true }));

  function openStore(seeded = 1): Store {
    const p = join(fx.base, `copy-${n++}.db`);
    copyFileSync(base, p);
    const s = new Store(p);
    new NoteTree(s).clear();
    if (seeded > 6) seedMany(s, seeded);
    else seed(s, seeded);
    // The fixture's own history is already mined, so the seeded commits are the only pieces left to read.
    const shas =
      seeded > 6
        ? Array.from({ length: seeded }, (_, i) => shaOf(i + 1))
        : [SHA1, SHA2, SHA3, SHA4, SHA5, SHA6].slice(0, seeded);
    const left = new Set(shas.map((h) => `commit:${h}`));
    for (const e of buildEpisodes(s)) if (!left.has(e.id)) s.decisions.putDecisions({ id: e.id, hash: e.hash }, []);
    return s;
  }

  const MODEL = 'claude-sonnet-5-5';
  interface Log {
    mining: RunAgentOptions[];
    writer: RunAgentOptions[];
    order: string[];
  }
  const usage = (cost: number) => ({
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    estimatedCost: cost,
  });
  /** The stand-in model: `writer` holds the calls that write the guide, `mining` those that read the history. */
  function fake(log: Log, miningCost = 0.02, writerCost = 0.02): NonNullable<NotesBuildDeps['run']> {
    const agent = guideAgent({
      parts: [
        { title: 'Queue', file: 'src/queue.ts' },
        { title: 'Billing', file: 'src/billing.ts' },
        { title: 'Releases', file: 'src/notes.ts' },
      ],
      stepCost: writerCost,
    });
    return async (opts) => {
      if (opts.instructions === MINING_INSTRUCTIONS) {
        log.mining.push(opts);
        log.order.push('mining');
        return {
          text: reply(record('Use SQLite for the queue', QUOTE1, ref(SHA1))),
          toolCalls: [],
          usage: usage(miningCost),
          stoppedAtStepLimit: false,
        } satisfies RunAgentResult;
      }
      log.writer.push(opts);
      log.order.push('writer');
      return agent.run(opts);
    };
  }
  function bdeps(store: Store, over: Partial<NotesBuildDeps>): NotesBuildDeps {
    return {
      store,
      projectName: 'example',
      llm: () => ({ provider: 'anthropic', model: MODEL, apiKey: 'test-key-value', pricing: 'known' }),
      currentProvider: () => 'anthropic',
      consent: () => ({ on: true }),
      isIndexing: () => false,
      meetingActive: () => false,
      redact: noRedact,
      ...over,
    };
  }

  it('mines after the map stage, with no tools, one step, the extract model and no temperature', async () => {
    const store = openStore();
    const log: Log = { mining: [], writer: [], order: [] };
    const reading: Array<{ done: number; total: number }> = [];
    const r = await buildNotes(
      bdeps(store, { run: fake(log), onProgress: (p) => p.reading && reading.push(p.reading) }),
    );
    // The opening is asked for first; the history is read beside the parts.
    expect(log.order[0]).toBe('writer');
    expect(log.order.filter((c) => c === 'mining')).toHaveLength(1);
    expect(log.mining[0]).toMatchObject({ model: EXTRACT_MODELS.anthropic, maxSteps: 1, tools: {} });
    expect(log.mining[0].instructions).toBe(MINING_INSTRUCTIONS);
    for (const o of [...log.mining, ...log.writer]) expect(JSON.stringify(o)).not.toContain('temperature');
    expect(store.decisions.all().map((d) => d.title)).toEqual(['Use SQLite for the queue']);
    expect(reading.filter((x) => x.total > 0).at(-1)).toEqual({ done: 1, total: 1 }); // the later pass reports nothing to read
    expect(r.spentUsd).toBeCloseTo(0.02 * log.order.length, 10); // every call once
    store.close();
  });

  it('records the mining pass as the stage after the map in the build result, counted once', async () => {
    const store = openStore();
    const log: Log = { mining: [], writer: [], order: [] };
    const r = await buildNotes(bdeps(store, { run: fake(log) }));
    const names = r.stages.map((st) => st.name);
    expect(names.indexOf('decisions')).toBeGreaterThan(names.indexOf('map'));
    expect(names.filter((n) => n === 'decisions')).toHaveLength(1);
    const second = r.stages.find((st) => st.name === 'decisions')!;
    expect(second).toMatchObject({ name: 'decisions', steps: 1, inputTokens: 100, outputTokens: 50 });
    expect(second.costUsd).toBeCloseTo(0.02, 10);
    expect(second.ms).toBeGreaterThanOrEqual(0);
    expect(r.spentUsd).toBeCloseTo(
      r.stages.reduce((a, st) => a + st.costUsd, 0),
      10,
    );
    store.close();
  });

  it('mines with the agreement alone', async () => {
    const mined = openStore();
    const minedLog: Log = { mining: [], writer: [], order: [] };
    await buildNotes(bdeps(mined, { run: fake(minedLog), consent: () => ({ on: true }) }));
    expect(minedLog.mining).toHaveLength(1);
    expect(mined.decisions.all()).toHaveLength(1);
    mined.close();
  });

  it('counts the mining spend toward the build spend', async () => {
    const store = openStore(3);
    const log: Log = { mining: [], writer: [], order: [] };
    const r = await buildNotes(bdeps(store, { run: fake(log, 0.02), consent: () => ({ on: true }) }));
    expect(log.mining).toHaveLength(3);
    // Every call spent 0.02, the three mining calls among them.
    expect(r.spentUsd).toBeCloseTo(0.02 * log.order.length, 10);
    expect(r.stages.find((st) => st.name === 'decisions')!.costUsd).toBeCloseTo(0.06, 10);
    store.close();
  });

  it('stops the whole build when consent is turned off during mining', async () => {
    const store = openStore();
    const log: Log = { mining: [], writer: [], order: [] };
    let on = true;
    let asked = 0;
    const run = fake(log);
    const r = await buildNotes(
      bdeps(store, {
        consent: () => ({ on }),
        run: async (o) => {
          const out = await run(o);
          if (o.instructions === MINING_INSTRUCTIONS) {
            on = false;
            asked = log.order.length;
          }
          return out;
        },
      }),
    );
    expect(r.reason).toBe('consent');
    expect(log.order).toHaveLength(asked); // nothing is asked once the agreement is off
    store.close();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('sends no temperature in any request that reaches the provider, and sends the mining limits', async () => {
    const store = openStore();
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(await new Request(input, init).text()) as Record<string, unknown>);
      return new Response('{}', { status: 401 });
    });
    // The guide's own requests, all refused; a build with no opening reads no history.
    await buildNotes(bdeps(store, { maxRetries: 0 }));
    // The history's requests, beside a guide that is answered here.
    const writer = fake({ mining: [], writer: [], order: [] });
    await buildNotes(
      bdeps(store, { maxRetries: 0, run: (o) => (o.instructions === MINING_INSTRUCTIONS ? runAgent(o) : writer(o)) }),
    );
    const mining = bodies.filter((b) => b.max_tokens === MINING_MAX_OUTPUT_TOKENS);
    expect(mining).toHaveLength(1);
    expect(mining[0]).toMatchObject({ model: EXTRACT_MODELS.anthropic });
    expect(bodies.length).toBeGreaterThan(0);
    for (const b of bodies) {
      for (const k of ['temperature', 'top_p', 'top_k']) expect(b).not.toHaveProperty(k);
    }
    store.close();
  });

  it('hands the call a signal that fires when the build is aborted while the call is in flight', async () => {
    const store = openStore();
    const outer = new AbortController();
    let seen: AbortSignal | undefined;
    let startedAt = false;
    let ready = false;
    const abortOnceReady = (): void => {
      if (ready && seen) outer.abort();
    };
    const writer = fake({ mining: [], writer: [], order: [] });
    const r = await buildNotes(
      bdeps(store, {
        signal: outer.signal,
        onProgress: (p) => {
          ready ||= p.ready;
          abortOnceReady();
        },
        // The guide is answered at once; the mining call waits for the abort, which comes once the project is ready.
        run: (o) =>
          o.instructions !== MINING_INSTRUCTIONS
            ? writer(o)
            : new Promise((_resolve, reject) => {
                seen = o.signal;
                startedAt = !!o.signal?.aborted;
                o.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
                abortOnceReady();
              }),
      }),
    );
    expect(seen).toBeDefined();
    expect(startedAt).toBe(false);
    expect(seen?.aborted).toBe(true);
    // The project was ready when the abort came: the build is finished, and says who stopped the history.
    expect(r).toMatchObject({ reason: 'finished', historyStop: { code: 'cancelled' } });
    expect(store.decisions.all()).toHaveLength(0);
    store.close();
  });

  for (const reason of ['meeting', 'provider'] as const) {
    it(`stops the mining pass, not only the writer, when ${reason} changes after the first mining call`, async () => {
      // More pieces than are ever open at once, so some are still waiting when the first call ends.
      const store = openStore(24);
      const log: Log = { mining: [], writer: [], order: [] };
      let changed = false;
      let asked = 0;
      const run = fake(log);
      const r = await buildNotes(
        bdeps(store, {
          meetingActive: () => reason === 'meeting' && changed,
          currentProvider: () => (reason === 'provider' && changed ? 'openai' : 'anthropic'),
          run: async (o) => {
            const out = await run(o);
            if (o.instructions === MINING_INSTRUCTIONS && !changed) {
              changed = true;
              asked = log.order.length;
            }
            return out;
          },
        }),
      );
      expect(r.reason).toBe(reason);
      expect(log.mining).toHaveLength(16);
      expect(log.order).toHaveLength(asked); // nothing is asked once it changed
      expect(buildEpisodes(store)).toHaveLength(24 - log.mining.length); // the calls in flight were stored, no other was started
      store.close();
    });
  }
});

describe('mining an episode again', () => {
  const message = (extra: string): string => `Switch the queue to SQLite\n${QUOTE1}${extra}`;
  function reseed(store: Store, text: string): void {
    store.docs.replaceSource('git', [commitDoc(SHA1, T, text)], [{ sha: SHA1, path: 'src/queue.ts' }]);
  }
  async function first(store: Store): Promise<void> {
    reseed(store, message(''));
    await mineDecisions(
      deps(store, scriptedCall([reply(record('Use SQLite for the queue', QUOTE1, ref(SHA1)))]).call, {
        redact: noRedact,
      }),
    );
    expect(store.decisions.all().map((d) => d.title)).toEqual(['Use SQLite for the queue']);
  }

  it('keeps the earlier records when the new reply holds none and their quotes are still in the sources', async () => {
    const store = new Store(':memory:');
    await first(store);
    reseed(store, message(' A new sentence changes the text, so the episode is mined again.'));
    expect(buildEpisodes(store)).toHaveLength(1);
    const { call, calls } = scriptedCall([reply()]);
    const r = await mineDecisions(deps(store, call, { redact: noRedact }));
    expect(calls).toHaveLength(1);
    expect(r).toMatchObject({ episodes: 1, kept: 0, malformed: 0 });
    expect(store.decisions.all().map((d) => d.title)).toEqual(['Use SQLite for the queue']);
    // The episode counts as mined under its new text, so it is not asked again.
    expect(buildEpisodes(store)).toEqual([]);
  });

  it('keeps them when the reply holds only records that fail validation', async () => {
    const store = new Store(':memory:');
    await first(store);
    reseed(store, message(' Another sentence.'));
    await mineDecisions(
      deps(
        store,
        scriptedCall([reply(record('Made up', 'a quote that is nowhere in the text at all', ref(SHA1)))]).call,
        { redact: noRedact },
      ),
    );
    expect(store.decisions.all().map((d) => d.title)).toEqual(['Use SQLite for the queue']);
  });

  it('drops the earlier records when the reply holds none and their quotes are no longer in the sources', async () => {
    const store = new Store(':memory:');
    await first(store);
    reseed(store, 'Switch the queue to SQLite\nThe message was rewritten and no longer says it that way.');
    await mineDecisions(deps(store, scriptedCall([reply()]).call, { redact: noRedact }));
    expect(store.decisions.all()).toEqual([]);
  });

  it('keeps only the earlier records whose quotes are all still found', async () => {
    const store = new Store(':memory:');
    reseed(store, message(` ${QUOTE2}`));
    await mineDecisions(
      deps(
        store,
        scriptedCall([
          reply(
            record('Use SQLite for the queue', QUOTE1, ref(SHA1)),
            record('Keep retries in memory', QUOTE2, ref(SHA1)),
          ),
        ]).call,
        { redact: noRedact },
      ),
    );
    expect(store.decisions.all()).toHaveLength(2);
    reseed(store, `Switch the queue to SQLite\n${QUOTE1} Reworded.`);
    await mineDecisions(deps(store, scriptedCall([reply()]).call, { redact: noRedact }));
    expect(store.decisions.all().map((d) => d.title)).toEqual(['Use SQLite for the queue']);
  });

  it('replaces the earlier records when the new reply has at least one valid record', async () => {
    const store = new Store(':memory:');
    await first(store);
    reseed(store, message(` ${QUOTE2}`));
    await mineDecisions(
      deps(store, scriptedCall([reply(record('Keep retries in memory', QUOTE2, ref(SHA1)))]).call, {
        redact: noRedact,
      }),
    );
    expect(store.decisions.all().map((d) => d.title)).toEqual(['Keep retries in memory']);
  });

  it('compares quotes with the redacted sources, as validation does', async () => {
    const store = new Store(':memory:');
    const secret = ['gh', 'p_', 'Zq8Wk3Lp9XvT2mNb5RyH7dFc1AeJ4uGs0123'].join('');
    const text = `We store the token ${secret} nowhere because it is a secret.`;
    reseed(store, `Handle tokens\n${text}`);
    await mineDecisions(deps(store, scriptedCall([reply(record('Never store the token', text, ref(SHA1)))]).call));
    const before = store.decisions.all();
    expect(JSON.stringify(before)).not.toContain(secret);
    reseed(store, `Handle tokens\n${text} Edited.`);
    await mineDecisions(deps(store, scriptedCall([reply()]).call));
    expect(store.decisions.all().map((d) => d.title)).toEqual(['Never store the token']);
  });
});
