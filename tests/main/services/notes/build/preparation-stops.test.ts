import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../../../../../src/main/brain/index/store';
import { loadStaleReasons, saveStaleReasons } from '../../../../../src/main/brain/understand/refresh';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import { buildNotes, ERROR_TEXT } from '../../../../../src/main/services/notes/build/orchestrator';
import { STOP_MESSAGES } from '../../../../../src/main/services/notes/build/messages';
import type { BuildProgress, NotesBuildDeps } from '../../../../../src/main/services/notes/build/types';
import { codeStore, guideAgent, PARTS, type GuideScript } from '../../../../helpers/guide-agent';
import { outOfDate } from '../../../../helpers/changed';
import { buildDeps, instantClock, MODEL } from '../../../../helpers/staged-agent';

// How a preparation stops, and what it does when the provider fails or a part is out of date.

const stores: Store[] = [];
let store: Store;
function newStore(): Store {
  const s = codeStore();
  stores.push(s);
  return s;
}
beforeEach(() => {
  store = newStore();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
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
  return { out, agent, progress };
}

const tree = (): NoteTree => new NoteTree(store);
const topicsIn = (status: string): string[] =>
  store.topics
    .all()
    .filter((t) => t.status === status)
    .map((t) => t.id);
const refused = (status: number, message = 'refused') => Object.assign(new Error(message), { statusCode: status });

describe('stopping', () => {
  type Trip = { tripped: boolean; ctl: AbortController };
  const TRIGGERS: Array<[reason: keyof typeof STOP_MESSAGES, arm: (t: Trip) => Partial<NotesBuildDeps>]> = [
    ['consent', (t) => ({ consent: () => ({ on: !t.tripped }) })],
    ['provider', (t) => ({ currentProvider: () => (t.tripped ? 'gemini' : 'anthropic') })],
    [
      'key',
      (t) => ({
        llm: () => ({
          provider: 'anthropic',
          model: MODEL,
          apiKey: t.tripped ? 'key-two' : 'key-one',
          pricing: 'known',
        }),
      }),
    ],
    ['indexing', (t) => ({ isIndexing: () => t.tripped })],
    ['meeting', (t) => ({ meetingActive: () => t.tripped })],
    ['cancelled', (t) => ({ signal: t.ctl.signal })],
  ];
  const WHEN = ['during the opening', 'after the opening', 'after the first part'] as const;
  const ROWS = WHEN.flatMap((when) => TRIGGERS.map(([reason, arm]) => [reason, when, arm] as const));

  it.each(ROWS)('stops for %s %s with what is stored kept and no further model call', async (reason, when, arm) => {
    const trip: Trip = { tripped: false, ctl: new AbortController() };
    let atStop = -1;
    const agent = guideAgent({
      onCall: (c) => {
        if (when === 'during the opening' && c.kind === 'opening') arrive();
      },
    });
    function arrive(): void {
      if (trip.tripped) return;
      trip.tripped = true;
      atStop = agent.calls.length;
      if (reason === 'cancelled') trip.ctl.abort();
    }
    const out = await buildNotes(
      buildDeps(store, {
        ...arm(trip),
        run: agent.run,
        onProgress: (p) => {
          const row = (name: string) => p.rows.find((r) => r.name === name);
          if (when === 'after the opening' && row('map')?.state === 'done') arrive();
          if (when === 'after the first part' && (row('pages')?.done ?? 0) >= 1) arrive();
        },
      }),
    );
    expect(out.reason).toBe(reason);
    expect(out.message).toContain(STOP_MESSAGES[reason]);
    expect(atStop).toBeGreaterThan(0);
    expect(agent.calls).toHaveLength(atStop);
    const written = topicsIn('written');
    // The overview is in the result's list too, once it is a note.
    expect(out.written.filter((id) => id !== 'system').sort()).toEqual([...written].sort());
    if (when === 'after the first part') {
      expect(written.length).toBeGreaterThan(0);
      expect(written.length).toBeLessThan(PARTS.length);
      expect(out.message).toContain(`${written.length} of ${PARTS.length}`);
      for (const id of written) expect(tree().node(id)).toBeDefined();
    } else {
      expect(written).toEqual([]);
      for (const id of ['system', ...topicsIn('planned')]) expect(tree().node(id)).toBeUndefined();
    }
  });

  it('stores nothing from a reply that arrives after consent is withdrawn', async () => {
    let on = true;
    const { out } = await prepare({ onCall: (c) => c.kind === 'parts' && (on = false) }, { consent: () => ({ on }) });
    expect(out.reason).toBe('consent');
    expect(tree().node('queue')).toBeUndefined();
    expect(store.topics.get('queue')!.status).toBe('planned');
  });

  it.each(['files', 'opening', 'parts'] as const)(
    'ends as cancelled when the %s call in flight throws after the stop, for the abort or with any error',
    async (kind) => {
      for (const err of [new DOMException('The agent run was aborted.', 'AbortError'), new Error('fetch failed')]) {
        const ctl = new AbortController();
        const { out } = await prepare(
          {
            onCall: async (c) => {
              if (c.kind !== kind) return;
              ctl.abort();
              await new Promise((r) => setTimeout(r, 0));
              throw err;
            },
          },
          { signal: ctl.signal },
          newStore(),
        );
        expect(out.reason, err.name).toBe('cancelled');
        expect(out.message, err.name).toMatch(/^Stopped\./);
      }
    },
  );

  it('has nothing to do when everything is current, and makes no model call', async () => {
    await prepare();
    const { out, agent } = await prepare();
    expect(out.reason).toBe('nothing-to-do');
    expect(agent.calls).toEqual([]);
  });
});

describe('the opening when the provider fails', () => {
  /** A preparation whose opening is refused `times` before it is answered. */
  async function opening(times: number, err: () => Error) {
    const clock = instantClock();
    const start = clock.t;
    let calls = 0;
    const { out } = await prepare(
      {
        onCall: (c) => {
          if (c.kind === 'opening' && calls++ < times) throw err();
        },
      },
      { clock },
    );
    return { out, calls, clock, waited: clock.t - start };
  }

  it('waits and tries again after an overload, and writes all the notes once calls succeed', async () => {
    const { out, clock } = await opening(2, () => refused(503));
    expect(out.reason).toBe('finished');
    expect(clock.slept).toEqual([5000, 10_000]);
    expect(tree().node('system')).toBeDefined();
  });

  it('treats a dropped connection like an overload', async () => {
    const { out, calls } = await opening(2, () => Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' }));
    expect(out.reason).toBe('finished');
    expect(calls).toBe(3);
  });

  it('retries a timed-out call twice and ends on the third', async () => {
    const { out, calls } = await opening(Infinity, () => refused(504));
    expect(out.reason).toBe('error');
    expect(calls).toBe(3);
  });

  it('gives up after ten minutes of a busy provider, with the busy sentence', async () => {
    const { out, waited } = await opening(Infinity, () => refused(529));
    expect(out.reason).toBe('error');
    expect(out.message).toBe(ERROR_TEXT.overloaded);
    expect(waited).toBeGreaterThanOrEqual(10 * 60_000);
  });

  it('ends at once on a bad request', async () => {
    const { out, clock } = await opening(Infinity, () => refused(400));
    expect(out.reason).toBe('error');
    expect(out.message).toBe('The AI provider returned an error. Try again.');
    expect(clock.slept).toEqual([]);
  });

  it.each(['opening', 'parts'] as const)(
    'reports a refused %s call as a category, never the provider text',
    async (kind) => {
      const { out } = await prepare({
        onCall: (c) => {
          if (c.kind === kind) throw refused(401, 'secret provider words');
        },
      });
      expect(out.reason).toBe('error');
      expect(out.message).toMatch(/key|auth/i);
      expect(out.message).not.toContain('secret provider words');
    },
  );

  it('shows the opening row done at once, with no time, when the opening is already on hand', async () => {
    await prepare({
      onCall: (c) => {
        if (c.kind === 'parts') throw refused(401);
      },
    });
    const { agent, progress } = await prepare();
    expect(agent.kinds()).not.toContain('opening');
    const seen = progress.flatMap((p) => p.rows.filter((r) => r.name === 'map'));
    expect(seen.length).toBeGreaterThan(0);
    for (const row of seen) {
      expect(row.state).toBe('done');
      expect(row.ms).toBeUndefined();
    }
  });
});

describe('a part out of date', () => {
  const stale = (...ids: string[]): void => outOfDate(store, ...ids);
  const report = (stale: { id: string; because: string[] }[], dropped: string[] = []) =>
    saveStaleReasons(store, { stale, dropped, uncovered: [] });

  it('never reports more pages done than to do, with a stale overview as well', async () => {
    await prepare();
    stale('extra', 'deploy', 'system');
    const { progress } = await prepare();
    const seen = progress.flatMap((p) => (p.refresh ? [p.refresh] : []));
    expect(seen.length).toBeGreaterThan(1);
    for (const p of seen) expect(p.done).toBeLessThanOrEqual(p.total);
    expect(seen.at(-1)).toMatchObject({ done: 2, total: 2 });
  });

  it('merges new stale reasons with the saved ones, up to twenty', async () => {
    await prepare();
    report([{ id: 'extra', because: ['src/one.ts changed', 'src/two.ts changed'] }]);
    report([{ id: 'extra', because: ['src/two.ts changed', 'src/three.ts deleted'] }]);
    expect(loadStaleReasons(store).extra).toEqual(['src/one.ts changed', 'src/two.ts changed', 'src/three.ts deleted']);
    report([{ id: 'deploy', because: Array.from({ length: 30 }, (_, i) => `src/f${i}.ts changed`) }]);
    expect(loadStaleReasons(store).deploy).toHaveLength(20);
  });

  it('forgets the saved reasons of a page that is dropped or deleted', async () => {
    await prepare();
    tree().setStatus('deploy', 'dropped', 5000);
    report(
      ['extra', 'deploy', 'gone'].map((id) => ({ id, because: ['src/one.ts changed'] })),
      ['deploy'],
    );
    expect(Object.keys(JSON.parse(store.meta.get('notes-stale-because')!) as object)).toEqual(['extra']);
  });

  it.each([
    ['a meeting starts', 'meeting'],
    ['consent is withdrawn', 'consent'],
  ] as const)('leaves the pages it was writing out of date when %s', async (_name, reason) => {
    await prepare();
    stale('extra', 'deploy');
    let done = false;
    // It happens while the one call that looks at their paragraphs is out.
    const agent = guideAgent({ onCall: (c) => (done ||= c.kind === 'refresh') });
    const out = await buildNotes(
      buildDeps(store, {
        run: agent.run,
        meetingActive: () => reason === 'meeting' && done,
        consent: () => ({ on: !(reason === 'consent' && done) }),
      }),
    );
    expect(out.reason).toBe(reason);
    const left = ['extra', 'deploy'].filter((id) => tree().node(id)!.status === 'stale');
    expect(left).toEqual(['extra', 'deploy']);
    expect(tree().node('extra')!.staleAt).not.toBeNull();
    expect(tree().node('deploy')!.staleAt).not.toBeNull();
  });
});
