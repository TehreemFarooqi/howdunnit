import { afterEach, describe, expect, it, vi } from 'vitest';
// The account provider exists only in the Store build, and the Store build offers no other: a build on the account switches the flavour on.
const flavour = vi.hoisted(() => ({ store: false }));
vi.mock('../../../../../src/shared/flavour', () => ({
  get FLAVOUR() {
    return flavour.store ? 'store' : 'github';
  },
  accountAvailable: () => flavour.store,
}));

import { Store } from '../../../../../src/main/brain/index/store';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import {
  buildNotes,
  rebuildPage,
  rebuildSettingsPage,
  ERROR_TEXT,
  type BuildResult,
  type Consent,
  type StopReason,
} from '../../../../../src/main/services/notes/build/orchestrator';
import {
  MODEL,
  buildDeps,
  instantClock,
  newStore,
  pageText,
  seedMap,
  stagedAgent,
  type CallInfo,
} from '../../../../helpers/staged-agent';
import { TEMPORARY_GIVE_UP_MS } from '../../../../../src/main/services/temporary';
import { seed as seedHistory } from '../../../../helpers/decision-mining';
import { onStore, onSeeded, onNotes } from '../../../../helpers/build-scenarios';

// Every way a build can end: the reason code, what was written, what is left planned, and that the work done before the end is kept.

const httpError = (status: number): Error => Object.assign(new Error(`HTTP ${status}`), { status });

/** The AI SDK's error for a refusal by the account server, as the build's runs raise it. */
const accountRefusal = (reason: string, status: number, headers: Record<string, string> = {}): Error =>
  Object.assign(new Error('m'), {
    name: 'AI_APICallError',
    url: 'u',
    requestBodyValues: {},
    statusCode: status,
    responseBody: JSON.stringify({ type: 'error', error: { type: reason, message: 'm' } }),
    responseHeaders: headers,
  });
/** A build on the Howdunnit account. */
const onAccount = () => {
  flavour.store = true;
  return {
    llm: () => ({ provider: 'howdunnit' as const, model: MODEL, apiKey: 'session-token', pricing: 'known' as const }),
    currentProvider: () => 'howdunnit' as string,
  };
};
afterEach(() => {
  flavour.store = false;
});

/** A value that changes once the first page has handed in its text. */
function afterFirstPage<T>(before: T, after: T): { value: () => T; afterStep: (c: CallInfo) => void } {
  let v = before;
  return {
    value: () => v,
    afterStep: (c) => {
      if (c.kind === 'page') v = after;
    },
  };
}
const failPages = (err: () => Error) =>
  stagedAgent({
    onCall: (c) => {
      if (c.kind === 'page') throw err();
    },
  }).run;

/** What the result says and what is left in the store: every page it reports as written is stored, and the count of pages matches the store. */
function keptWork(s: Store, r: BuildResult): BuildResult {
  const tree = new NoteTree(s);
  for (const id of r.written) expect(tree.node(id), `the note of ${id}`).toBeDefined();
  expect(s.topics.all().filter((t) => t.status === 'written' || t.status === 'stale')).toHaveLength(r.pages.written);
  return r;
}
const seeded = (make: (s: Store) => Promise<BuildResult>) => (): Promise<BuildResult> =>
  onSeeded(async (s) => keptWork(s, await make(s)));
const fresh = (make: (s: Store) => Promise<BuildResult>) => (): Promise<BuildResult> =>
  onStore(newStore(), async (s) => keptWork(s, await make(s)));
const onNotesWith = (make: (s: Store) => Promise<BuildResult>) => (): Promise<BuildResult> =>
  onNotes(async (s) => keptWork(s, await make(s)));

interface Ending {
  reason: StopReason;
  written?: string[];
  dropped?: string[];
  pages: { written: number; planned: number };
  steps?: number;
  stages?: string[];
  make: () => Promise<BuildResult>;
  /** The sentence of an error is the one for its category. */
  errorText?: string;
}

const ALL = ['app', 'queue', 'billing', 'deploy', 'extra'];
const NONE = { written: 0, planned: 5 };
const ENDINGS: Record<string, Ending> = {
  // Refused before anything runs: no call, no step, nothing written.
  'a meeting before the start': {
    reason: 'meeting',
    pages: NONE,
    make: seeded((s) => buildNotes(buildDeps(s, { meetingActive: () => true }))),
  },
  'indexing before the start': {
    reason: 'indexing',
    pages: NONE,
    make: seeded((s) => buildNotes(buildDeps(s, { isIndexing: () => true }))),
  },
  'no agreement': {
    reason: 'consent',
    pages: NONE,
    make: seeded((s) => buildNotes(buildDeps(s, { consent: () => null }))),
  },
  'no key': { reason: 'key', pages: NONE, make: seeded((s) => buildNotes(buildDeps(s, { llm: () => null }))) },
  'no model': {
    reason: 'no-model',
    pages: NONE,
    make: seeded((s) =>
      buildNotes(buildDeps(s, { llm: () => ({ provider: 'anthropic', model: '', apiKey: 'k', pricing: 'known' }) })),
    ),
  },
  'not indexed': {
    reason: 'not-indexed',
    pages: { written: 0, planned: 0 },
    make: () => onStore(new Store(':memory:'), (s) => buildNotes(buildDeps(s))),
  },
  'stopped before the start': {
    reason: 'cancelled',
    pages: NONE,
    make: seeded((s) => buildNotes(buildDeps(s, { signal: AbortSignal.abort() }))),
  },
  // The map, the first stage, fails.
  'the first map cannot be made': {
    reason: 'error',
    pages: { written: 0, planned: 0 },
    steps: 2,
    stages: ['map'],
    make: fresh((s) => buildNotes(buildDeps(s, { run: stagedAgent({ map: { systemPicture: 'x', topics: [] } }).run }))),
  },
  'the model cannot use tools': {
    reason: 'no-tools',
    pages: { written: 0, planned: 0 },
    stages: ['map'],
    make: fresh((s) =>
      buildNotes(
        buildDeps(s, {
          run: stagedAgent({
            onCall: (c) => {
              if (c.kind === 'planner') throw new Error('This model does not support tools');
            },
          }).run,
        }),
      ),
    ),
  },
  // The provider fails while the pages are written.
  'the key is refused': {
    reason: 'error',
    pages: NONE,
    stages: ['pages'],
    errorText: ERROR_TEXT.auth,
    make: seeded((s) => buildNotes(buildDeps(s, { run: failPages(() => httpError(401)) }))),
  },
  'rate limited past the give-up time': {
    reason: 'error',
    pages: NONE,
    stages: ['pages'],
    errorText: ERROR_TEXT['rate limit'],
    make: seeded((s) => buildNotes(buildDeps(s, { run: failPages(() => httpError(429)) }))),
  },
  'the account rate limit lasts past the give-up time': {
    reason: 'error',
    pages: NONE,
    stages: ['pages'],
    errorText: ERROR_TEXT['account:rate_limited'],
    make: seeded((s) =>
      buildNotes(
        buildDeps(s, {
          ...onAccount(),
          run: failPages(() => accountRefusal('rate_limited', 403, { 'retry-after': '30' })),
        }),
      ),
    ),
  },
  'the account allowance is used up': {
    reason: 'error',
    pages: NONE,
    stages: ['pages'],
    errorText: ERROR_TEXT['account:allowance_used'],
    make: seeded((s) =>
      buildNotes(buildDeps(s, { ...onAccount(), run: failPages(() => accountRefusal('allowance_used', 402)) })),
    ),
  },
  // Something changes mid-build: the page already written stays, the build stops with the reason.
  'the provider changes mid-build': {
    reason: 'provider',
    written: ['app'],
    pages: { written: 1, planned: 5 },
    steps: 2,
    stages: ['pages'],
    make: seeded((s) => {
      const f = afterFirstPage('anthropic', 'openai');
      return buildNotes(buildDeps(s, { run: stagedAgent({ afterStep: f.afterStep }).run, currentProvider: f.value }));
    }),
  },
  'the key changes mid-build': {
    reason: 'key',
    written: ['app'],
    pages: { written: 1, planned: 5 },
    steps: 2,
    stages: ['pages'],
    make: seeded((s) => {
      const f = afterFirstPage('test-key-value', 'another-key-value');
      return buildNotes(
        buildDeps(s, {
          run: stagedAgent({ afterStep: f.afterStep }).run,
          llm: () => ({ provider: 'anthropic', model: MODEL, apiKey: f.value(), pricing: 'known' }),
        }),
      );
    }),
  },
  'the address changes mid-build': {
    reason: 'provider',
    written: ['app'],
    pages: { written: 1, planned: 5 },
    steps: 2,
    stages: ['pages'],
    make: seeded((s) => {
      const f = afterFirstPage('http://localhost:11434', 'http://other-host:11434');
      return buildNotes(
        buildDeps(s, {
          run: stagedAgent({ afterStep: f.afterStep }).run,
          llm: () => ({
            provider: 'anthropic',
            model: MODEL,
            apiKey: 'test-key-value',
            baseURL: f.value(),
            pricing: 'known',
          }),
        }),
      );
    }),
  },
  'the model changes mid-build': {
    reason: 'provider',
    written: ['app'],
    pages: { written: 1, planned: 5 },
    steps: 2,
    stages: ['pages'],
    make: seeded((s) => {
      const f = afterFirstPage(MODEL, `${MODEL}-other`);
      return buildNotes(
        buildDeps(s, {
          run: stagedAgent({ afterStep: f.afterStep }).run,
          llm: () => ({ provider: 'anthropic', model: f.value(), apiKey: 'test-key-value', pricing: 'known' }),
        }),
      );
    }),
  },
  'a meeting starts mid-build': {
    reason: 'meeting',
    written: ['app'],
    pages: { written: 1, planned: 5 },
    steps: 2,
    stages: ['pages'],
    make: seeded((s) => {
      const f = afterFirstPage(false, true);
      return buildNotes(buildDeps(s, { run: stagedAgent({ afterStep: f.afterStep }).run, meetingActive: f.value }));
    }),
  },
  'the agreement goes mid-build': {
    reason: 'consent',
    written: ['app'],
    pages: { written: 1, planned: 5 },
    steps: 2,
    stages: ['pages'],
    make: seeded((s) => {
      const f = afterFirstPage<Consent | null>({ on: true }, null);
      return buildNotes(buildDeps(s, { run: stagedAgent({ afterStep: f.afterStep }).run, consent: f.value }));
    }),
  },
  'indexing starts mid-build': {
    reason: 'indexing',
    written: ['app'],
    pages: { written: 1, planned: 5 },
    steps: 2,
    stages: ['pages'],
    make: seeded((s) => {
      const f = afterFirstPage(false, true);
      return buildNotes(buildDeps(s, { run: stagedAgent({ afterStep: f.afterStep }).run, isIndexing: f.value }));
    }),
  },
  'stopped mid-build': {
    reason: 'cancelled',
    pages: { written: 1, planned: 5 },
    steps: 1,
    stages: ['pages'],
    make: seeded((s) => {
      const c = new AbortController();
      return buildNotes(
        buildDeps(s, {
          run: stagedAgent({
            afterStep: (x) => {
              if (x.kind === 'page') c.abort();
            },
          }).run,
          signal: c.signal,
        }),
      );
    }),
  },
  // Finished, whole or with one page missing.
  finished: {
    reason: 'finished',
    written: [...ALL, 'system'],
    pages: { written: 5, planned: 5 },
    steps: 12,
    stages: ['pages', 'system'],
    make: seeded((s) => buildNotes(buildDeps(s, { run: stagedAgent().run }))),
  },
  'finished with a page not handed in': {
    reason: 'finished',
    written: ['app', 'queue', 'deploy', 'extra', 'system'],
    dropped: ['billing'],
    pages: { written: 4, planned: 5 },
    steps: 12,
    stages: ['pages', 'system'],
    make: seeded((s) =>
      buildNotes(buildDeps(s, { run: stagedAgent({ page: (id) => (id === 'billing' ? null : pageText(id)) }).run })),
    ),
  },
  'nothing to do': {
    reason: 'nothing-to-do',
    pages: { written: 5, planned: 5 },
    steps: 0,
    stages: [],
    make: onNotesWith((s) => buildNotes(buildDeps(s, { run: stagedAgent().run }))),
  },
  // One page, or the settings page, on its own.
  'one page: written': {
    reason: 'finished',
    written: ['billing'],
    pages: { written: 5, planned: 5 },
    steps: 2,
    stages: ['pages'],
    make: onNotesWith((s) => rebuildPage(buildDeps(s, { run: stagedAgent().run }), 'billing')),
  },
  'one page: not handed in': {
    reason: 'finished',
    written: [],
    pages: { written: 5, planned: 5 },
    steps: 2,
    stages: ['pages'],
    make: onNotesWith((s) => rebuildPage(buildDeps(s, { run: stagedAgent({ page: () => null }).run }), 'billing')),
  },
  'one page: not a functionality': {
    reason: 'nothing-to-do',
    pages: { written: 5, planned: 5 },
    steps: 0,
    stages: [],
    make: onNotesWith((s) => rebuildPage(buildDeps(s, { run: stagedAgent().run }), 'nope')),
  },
  'settings page: written': {
    reason: 'finished',
    written: ['settings'],
    pages: { written: 5, planned: 5 },
    steps: 3,
    stages: ['pages'],
    make: onNotesWith((s) => rebuildSettingsPage(buildDeps(s, { run: stagedAgent().run }))),
  },
  'settings page: not handed in': {
    reason: 'finished',
    written: [],
    pages: { written: 5, planned: 5 },
    steps: 3,
    stages: ['pages'],
    make: onNotesWith((s) => rebuildSettingsPage(buildDeps(s, { run: stagedAgent({ settings: () => null }).run }))),
  },
  'settings page: no notes': {
    reason: 'nothing-to-do',
    pages: { written: 0, planned: 0 },
    steps: 0,
    stages: [],
    make: fresh((s) => rebuildSettingsPage(buildDeps(s, { run: stagedAgent().run }))),
  },
};

describe('what a build reports for each way it ends', () => {
  it.each(Object.entries(ENDINGS))('%s', async (_name, want) => {
    const r = await want.make();
    expect(r.reason).toBe(want.reason);
    expect(r.pages).toEqual(want.pages);
    expect(r.written).toEqual(want.written ?? []);
    expect(r.dropped.map((d) => (typeof d === 'string' ? d : (d as { id: string }).id))).toEqual(want.dropped ?? []);
    if (want.steps !== undefined) expect(r.steps).toBe(want.steps);
    if (want.stages !== undefined) expect(r.stages.map((x) => x.name)).toEqual(want.stages);
    if (want.errorText) expect(r.message).toContain(want.errorText.replace(/\.$/, ''));
  });

  it('the account rate limit is waited out until the give-up time, and the allowance ends the build with no wait', async () => {
    const limited = instantClock();
    const start = limited.t;
    await onSeeded((s) =>
      buildNotes(
        buildDeps(s, {
          ...onAccount(),
          clock: limited,
          run: failPages(() => accountRefusal('rate_limited', 403, { 'retry-after': '30' })),
        }),
      ),
    );
    expect(limited.slept.length).toBeGreaterThan(1);
    expect(limited.t - start).toBeGreaterThanOrEqual(TEMPORARY_GIVE_UP_MS);
    const used = instantClock();
    await onSeeded((s) =>
      buildNotes(
        buildDeps(s, { ...onAccount(), clock: used, run: failPages(() => accountRefusal('allowance_used', 402)) }),
      ),
    );
    expect(used.slept).toEqual([]);
  });

  it('an account refusal while the history is read ends the build with that reason, with no wait', async () => {
    const clock = instantClock();
    let mining = 0;
    const agent = stagedAgent();
    const store = newStore();
    seedMap(store);
    seedHistory(store, 1);
    const r = await onStore(store, (s) =>
      buildNotes(
        buildDeps(s, {
          ...onAccount(),
          clock,
          run: async (opts) => {
            if (Object.keys(opts.tools).length === 0) {
              mining += 1;
              throw accountRefusal('allowance_used', 402);
            }
            return agent.run(opts);
          },
        }),
      ),
    );
    expect(r.reason).toBe('error');
    expect(r.message).toContain(ERROR_TEXT['account:allowance_used'].replace(/\.$/, ''));
    expect(clock.slept).toEqual([]);
    expect(mining).toBe(1);
  });

  it('a stop that leaves pages unwritten says how far the notes got, and a finished build says how many it wrote', async () => {
    const stopped = await ENDINGS['a meeting starts mid-build'].make();
    expect(stopped.message).toContain(`${stopped.pages.written} of ${stopped.pages.planned}`);
    const done = await ENDINGS.finished.make();
    expect(done.message).toContain(`${done.pages.written} of ${done.pages.planned}`);
  });
});
