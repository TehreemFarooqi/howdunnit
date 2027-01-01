import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Embedder } from '../../../../src/main/brain/embed/embedder';
import type { Store } from '../../../../src/main/brain/index/store';
import {
  sectionVectors,
  sectionVectorsComplete,
  sectionsWithoutVector,
} from '../../../../src/main/brain/understand/section-vectors';
import { buildNotes } from '../../../../src/main/services/notes/build/orchestrator';
import { buildDeps } from '../../../helpers/staged-agent';
import { codeStore, guideAgent, type GuideCall } from '../../../helpers/guide-agent';
import { fakeEmbedder } from '../../../helpers/fake-embedder';
import { rawSql } from '../../../helpers/raw-sql';

// The build keeps the section vectors of the notes current: a background sync when the project is ready (never awaited there),
// and one more sync before the build returns, so every page is covered. Embedding is local: no stage, no cost.

let store: Store;
beforeEach(() => {
  store = codeStore();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  store.close();
});

/** A promise and the function that resolves it, so a test waits for an event instead of a time. */
function latch(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
}
/** A vector sync guard that records how many syncs hold it now and how many have started. */
function guard(): { fn: () => () => void; held: () => number; started: () => number; firstEnded: Promise<void> } {
  let held = 0;
  let started = 0;
  const first = latch();
  return {
    fn: () => {
      held++;
      started++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        held--;
        first.open();
      };
    },
    held: () => held,
    started: () => started,
    firstEnded: first.promise,
  };
}
const M = 'fake-model';

describe('the build and the section vectors', () => {
  it('starts the sync when the project is ready and does not wait for it: the project is ready while the sync is stuck', async () => {
    const gate = latch();
    const embedStarted = latch();
    const readySeen = latch();
    const inner = fakeEmbedder();
    let ready = false;
    const embedder: Embedder = {
      model: inner.model,
      async embed(text, kind) {
        // The files' own vectors are made before the project is ready; what is embedded after that is the sections'.
        if (!ready) return inner.embed(text, kind);
        embedStarted.open();
        await gate.promise;
        return inner.embed(text, kind);
      },
      close: async () => undefined,
    };
    const build = buildNotes(
      buildDeps(store, {
        run: guideAgent().run,
        embedder: async () => embedder,
        onProgress: (p) => {
          if (!p.ready) return;
          ready = true;
          readySeen.open();
        },
      }),
    );
    // The project is ready and the sync has begun, and the sync is stuck.
    await Promise.all([embedStarted.promise, readySeen.promise]);
    expect(sectionVectors(store, M)).toEqual([]); // nothing is stored while the embedding is stuck
    gate.open();
    const r = await build;
    expect(r.reason).toBe('finished');
  });

  it('ends with every section embedded and adds no stage and no spend', async () => {
    const base = await buildNotes(buildDeps(store, { run: guideAgent().run }));
    const second = codeStore();
    try {
      const r = await buildNotes(buildDeps(second, { run: guideAgent().run, embedder: async () => fakeEmbedder() }));
      expect(r.reason).toBe('finished');
      expect(r.stages.map((s) => s.name)).toEqual(base.stages.map((s) => s.name));
      expect(r.spentUsd).toBeCloseTo(base.spentUsd, 10);
      expect(r.steps).toBe(base.steps);
      expect(sectionsWithoutVector(second, M)).toEqual([]);
      expect(sectionVectorsComplete(second, M)).toBe(true);
      const sections = (
        rawSql(
          second,
          "SELECT COUNT(*) AS n FROM note_sections_fts WHERE trim(body) <> '' AND note_id <> 'system'",
        ).get() as { n: number }
      ).n;
      expect(sections).toBeGreaterThan(0);
      const withVec = (rawSql(second, 'SELECT COUNT(*) AS n FROM note_section_vectors').get() as { n: number }).n;
      expect(withVec).toBe(sections);
    } finally {
      second.close();
    }
  });

  it('a build stopped as the project becomes ready stores no vectors and holds no sync', async () => {
    let on = true;
    const embedder = fakeEmbedder();
    const g = guard();
    /** How many texts had been embedded when the project became ready: those of the files. */
    let before: number | undefined;
    const r = await buildNotes(
      buildDeps(store, {
        run: guideAgent().run,
        consent: () => ({ on }),
        embedder: async () => embedder,
        vectorSyncGuard: g.fn,
        onProgress: (p) => {
          if (!p.ready) return;
          before ??= embedder.calls.length;
          on = false;
        },
      }),
    );
    // The project was ready already, so the build stays finished.
    expect(r.reason).toBe('finished');
    // The syncs saw the stop: nothing was embedded, and no sync is running now.
    expect(embedder.calls).toHaveLength(before!);
    expect(sectionVectors(store, M)).toEqual([]);
    expect(g.held()).toBe(0);
  });

  it('a build that has been stopped does not load the model again for its final sync', async () => {
    for (const how of ['abort', 'meeting'] as const) {
      const s = codeStore();
      try {
        const controller = new AbortController();
        let meeting = false;
        const embedder = vi.fn(async () => fakeEmbedder());
        let loads = -1;
        const agent = guideAgent({
          onCall: (c: GuideCall) => {
            // The closing chapters are asked for after the opening is stored, so there are pages to embed.
            if (c.kind === 'chapters') {
              loads = embedder.mock.calls.length;
              if (how === 'abort') controller.abort();
              else meeting = true;
            }
          },
        });
        const r = await buildNotes(
          buildDeps(s, { run: agent.run, signal: controller.signal, meetingActive: () => meeting, embedder }),
        );
        expect(r.reason, how).not.toBe('finished');
        expect(loads, how).toBeGreaterThanOrEqual(0);
        expect(embedder.mock.calls.length, how).toBe(loads);
        expect(sectionVectors(s, M), how).toEqual([]);
      } finally {
        s.close();
      }
    }
  });

  it('marks the index as being synced for the length of each of its own syncs, and lifts the mark when a sync fails', async () => {
    const g = guard();
    const seen: number[] = [];
    const inner = fakeEmbedder();
    let ready = false;
    const embedder: Embedder = {
      model: inner.model,
      async embed(text, kind) {
        // The files' vectors are part of the build itself; the sections are synced once the project is ready.
        if (ready) seen.push(g.held());
        return inner.embed(text, kind);
      },
      close: async () => undefined,
    };
    const r = await buildNotes(
      buildDeps(store, {
        run: guideAgent().run,
        embedder: async () => embedder,
        vectorSyncGuard: g.fn,
        onProgress: (p) => (ready ||= p.ready === true),
      }),
    );
    expect(r.reason).toBe('finished');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((n) => n >= 1)).toBe(true);
    expect(g.started()).toBeGreaterThanOrEqual(2); // the ready-time sync and the final one
    expect(g.held()).toBe(0);
    const failing = guard();
    const s = codeStore();
    try {
      const f = await buildNotes(
        buildDeps(s, {
          run: guideAgent().run,
          embedder: async () => Promise.reject(new Error('x')),
          vectorSyncGuard: failing.fn,
        }),
      );
      expect(f.reason).toBe('finished');
      expect(failing.started()).toBeGreaterThan(0);
      expect(failing.held()).toBe(0);
    } finally {
      s.close();
    }
  });

  it('a cap that is reached does not stop the final sync', async () => {
    const agent = guideAgent();
    const r = await buildNotes(
      buildDeps(store, { run: agent.run, consent: () => ({ on: true }), embedder: async () => fakeEmbedder() }),
    );
    expect(['cap', 'finished']).toContain(r.reason);
    expect(sectionsWithoutVector(store, M)).toEqual([]);
  });

  it('never fails the build when the model cannot be loaded', async () => {
    for (const embedder of [async () => null, async (): Promise<Embedder> => Promise.reject(new Error('x'))]) {
      const s = codeStore();
      try {
        const r = await buildNotes(buildDeps(s, { run: guideAgent().run, embedder }));
        expect(r.reason).toBe('finished');
        expect(sectionVectors(s, M)).toEqual([]);
      } finally {
        s.close();
      }
    }
  });

  it('finishes without vectors when the loaded model cannot embed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = await buildNotes(
      buildDeps(store, { run: guideAgent().run, embedder: async () => fakeEmbedder({ fail: true }) }),
    );
    expect(r.reason).toBe('finished');
    expect(sectionVectors(store, M)).toEqual([]);
  });

  it('without an embedder the build is unchanged and makes no vectors', async () => {
    const r = await buildNotes(buildDeps(store, { run: guideAgent().run }));
    expect(r.reason).toBe('finished');
    expect(sectionVectors(store, M)).toEqual([]);
    expect(Object.keys(r)).not.toContain('vectors');
  });
});
