import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import type { NotesService } from '../../../../src/main/services/notes/notes';
import { OUT_OF_DATE, STILL_OUT_OF_DATE, type NotesDeps } from '../../../../src/main/services/notes/notes';
import { buildNotes } from '../../../../src/main/services/notes/build/orchestrator';
import { unreportedChanges } from '../../../../src/main/services/notes/run-report';
import { writtenBefore } from '../../../helpers/changed';
import { anewReply } from '../../../helpers/guide-agent';
import { rawSql } from '../../../helpers/raw-sql';
import { dbPath, MODEL, FQ, FN, fixtureRun, setup, settled } from '../../../helpers/notes-service';

describe('refresh after indexing', () => {
  const N = FN;
  const Q = FQ;
  /** Every model call of the build, as kind:id (the mining pass is not counted). */
  const seen: string[] = [];
  const refreshRun: NonNullable<NotesDeps['run']> = fixtureRun(seen, {
    reply: (c) => (c.kind === 'refresh' ? anewReply(c.message) : undefined),
  });

  /** Finished notes over three topics, a and b with pages linking a file the next sync deletes. Consent on unless told otherwise. */
  async function seed(
    consent: { on: boolean; provider?: string; endpoint?: string } | null = { on: true },
  ): Promise<void> {
    const s = new Store(dbPath);
    try {
      const r = await buildNotes({
        store: s,
        projectName: 'example',
        llm: () => ({ provider: 'anthropic', model: MODEL, apiKey: 'k-test', pricing: 'known' }),
        currentProvider: () => 'anthropic',
        consent: () => ({ on: true }),
        isIndexing: () => false,
        meetingActive: () => false,
        run: fixtureRun(),
      });
      expect(r.reason).toBe('finished');
      s.meta.delete('changes-baseline');
      rawSql(s, 'DELETE FROM file_changes').run();
      rawSql(s, 'DELETE FROM meta WHERE key = ?').run('notes-stale-because');
      if (consent) s.meta.set('notes-consent', JSON.stringify({ history: true, ...consent }));
    } finally {
      s.close();
    }
  }
  const deleteNotesFile = (): void => {
    const s = new Store(dbPath);
    rawSql(s, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run(N, 'deleted');
    writtenBefore(s, N);
    s.close();
  };
  const statusOf = (id: string): string => {
    const s = new Store(dbPath);
    const st = new NoteTree(s).node(id)?.status ?? 'none';
    s.close();
    return st;
  };

  beforeEach(() => {
    seen.length = 0;
  });

  // The count is for the account's report of a run, so the free app keeps none.
  it('keeps no count of changed files without an account', async () => {
    await seed();
    deleteNotesFile();
    const { svc } = setup();
    expect(svc.onIndexed('p1')).toMatchObject({ changedFiles: 1 });
    const s = new Store(dbPath);
    expect(unreportedChanges(s)).toBeUndefined();
    s.close();
  });

  it('with consent on, rewrites only the stale notes and shows what it is doing', async () => {
    await seed();
    deleteNotesFile();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const run = vi.fn<NonNullable<NotesDeps['run']>>(async (opts) => {
      await gate;
      return refreshRun(opts);
    });
    const { svc } = setup({ run });
    svc.onIndexed('p1', { autoStart: true });
    expect(svc.status('p1').running).toBe(true);
    expect(statusOf('a')).toBe('stale');
    expect(statusOf('c')).toBe('ok');
    for (let i = 0; i < 100 && !svc.status('p1').updating; i++) await new Promise((r) => setTimeout(r, 10));
    expect(svc.status('p1').updating).toEqual({ done: 0, total: 2, files: [N] });
    release();
    await settled(svc);
    // One call for the paragraphs of both parts, and nothing else: the deleted file is not gone through.
    expect(run.mock.calls).toHaveLength(1);
    expect(svc.status('p1').last).toMatchObject({ reason: 'finished', written: 2 });
    expect(svc.status('p1').updating).toBeUndefined();
    expect(['a', 'b', 'c', 'system'].map(statusOf)).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(seen).toEqual(['page:a', 'page:b']); // the stale pages, by importance
  });

  it('autoStart false (connect Index only) marks stale notes but never starts a build, even with consent on', async () => {
    await seed();
    deleteNotesFile();
    const run = vi.fn(refreshRun);
    const { svc } = setup({ run });
    svc.onIndexed('p1', { autoStart: false });
    expect(svc.status('p1').running).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(statusOf('a')).toBe('stale');
  });

  it('with no options, onIndexed starts no build: a build starts only when the caller passes autoStart true', async () => {
    await seed();
    deleteNotesFile();
    const run = vi.fn(refreshRun);
    const { svc } = setup({ run });
    svc.onIndexed('p1');
    expect(svc.status('p1').running).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(statusOf('a')).toBe('stale');
    svc.onIndexed('p1', {});
    expect(svc.status('p1').running).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('with no options during a running build, nothing is queued that would start a build when it ends', async () => {
    await seed();
    deleteNotesFile();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const run = vi.fn<NonNullable<NotesDeps['run']>>(async (opts) => {
      await gate;
      return refreshRun(opts);
    });
    const { svc } = setup({ run });
    await svc.build('p1');
    expect(svc.status('p1').running).toBe(true);
    expect(svc.onIndexed('p1')).toBeNull(); // deferred behind the build
    release();
    await settled(svc);
    await new Promise((r) => setTimeout(r, 50));
    const callsAfterBuild = run.mock.calls.length;
    await new Promise((r) => setTimeout(r, 50));
    expect(svc.status('p1').running).toBe(false);
    expect(run.mock.calls.length).toBe(callsAfterBuild);
  });

  describe('a re-read that finished during a build', () => {
    /** A build is running (its first call waits); the re-read finishes now and asks for a start. Returns the service and what ends the wait. */
    async function runningWithQueuedStart(): Promise<{
      svc: NotesService;
      entered: Promise<void>;
      release: () => void;
    }> {
      await seed();
      deleteNotesFile();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let enter!: () => void;
      const entered = new Promise<void>((r) => (enter = r));
      let first = true;
      const run: NonNullable<NotesDeps['run']> = async (opts) => {
        if (first) {
          first = false;
          enter();
          await new Promise<void>((resolve, reject) => {
            void gate.then(resolve);
            opts.signal?.addEventListener('abort', () =>
              reject(new DOMException('The agent run was aborted.', 'AbortError')),
            );
          });
        }
        return refreshRun(opts);
      };
      const { svc } = setup({ run });
      svc.onIndexed('p1', { autoStart: true }); // the first re-read starts a rewrite of the stale pages
      await entered;
      expect(svc.status('p1').running).toBe(true);
      const s = new Store(dbPath);
      rawSql(s, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run(Q, 'deleted'); // a change in c's file, new since the build began
      writtenBefore(s, Q);
      s.close();
      expect(svc.onIndexed('p1', { autoStart: true })).toBeNull(); // deferred behind the build, with a start
      return { svc, entered, release };
    }

    it('without a stop, the queued pass runs when the build ends and starts the next build', async () => {
      const { svc, release } = await runningWithQueuedStart();
      release();
      await settled(svc);
      for (let i = 0; i < 100 && statusOf('c') !== 'ok'; i++) await new Promise((r) => setTimeout(r, 10));
      await settled(svc);
      expect(statusOf('c')).toBe('ok'); // the pass dropped c (its only file is gone) and the second build wrote it again
      expect(seen).toContain('page:c');
    });

    it('after a stop, the queued pass still marks the pages out of date but no build starts on its own', async () => {
      const { svc } = await runningWithQueuedStart();
      svc.stop('p1');
      await settled(svc);
      await new Promise((r) => setTimeout(r, 100));
      expect(svc.status('p1').running).toBe(false);
      expect(svc.status('p1').last).toMatchObject({ reason: 'cancelled' });
      expect(statusOf('c')).toBe('dropped'); // the pass ran and marked it (its only file is gone)
      expect(seen).not.toContain('page:c'); // and nothing rewrote it
    });
  });

  it('with autoStart true, onIndexed starts the rewrite as before', async () => {
    await seed({ on: true, provider: 'anthropic' });
    deleteNotesFile();
    const run = vi.fn(refreshRun);
    const { svc } = setup({ run });
    svc.onIndexed('p1', { autoStart: true });
    expect(svc.status('p1').running).toBe(true);
    await settled(svc);
    expect(run).toHaveBeenCalled();
  });

  it('with autoStart true, onIndexed refreshes with the provider configured now, even after a change', async () => {
    await seed({ on: true, provider: 'anthropic' });
    deleteNotesFile();
    const run = vi.fn(refreshRun);
    const { svc, state } = setup({ run });
    state.provider = 'gemini';
    svc.onIndexed('p1', { autoStart: true });
    expect(svc.status('p1').running).toBe(true);
    await settled(svc);
    expect(run).toHaveBeenCalled();
  });

  it('with consent off, marks notes stale for the labels and starts nothing', async () => {
    await seed({ on: false });
    deleteNotesFile();
    const run = vi.fn(refreshRun);
    const { svc } = setup({ run });
    svc.onIndexed('p1', { autoStart: true });
    expect(svc.status('p1').running).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(statusOf('a')).toBe('stale');
    expect(svc.status('p1').notes.find((n) => n.id === 'a')?.status).toBe('stale');
    expect(svc.status('p1').staleNote).toBe(OUT_OF_DATE);
  });

  it('with no consent record at all, still marks stale and starts nothing', async () => {
    await seed(null);
    deleteNotesFile();
    const run = vi.fn(refreshRun);
    const { svc } = setup({ run });
    svc.onIndexed('p1', { autoStart: true });
    expect(run).not.toHaveBeenCalled();
    expect(statusOf('b')).toBe('stale');
  });

  it('marks stale but starts nothing during a meeting or while indexing', async () => {
    for (const flag of ['meeting', 'indexing'] as const) {
      await seed();
      deleteNotesFile();
      const run = vi.fn(refreshRun);
      const { svc, state } = setup({ run });
      state[flag] = true;
      svc.onIndexed('p1', { autoStart: true });
      expect(svc.status('p1').running).toBe(false);
      expect(run).not.toHaveBeenCalled();
      expect(statusOf('a')).toBe('stale');
    }
  });

  it('does nothing when nothing changed', async () => {
    await seed();
    const run = vi.fn(refreshRun);
    const { svc } = setup({ run });
    svc.onIndexed('p1', { autoStart: true });
    expect(svc.status('p1').running).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(['a', 'b', 'c'].map(statusOf)).toEqual(['ok', 'ok', 'ok']);
  });

  it('does not start a build for a missing planned note alone; Catch up on changes does that', async () => {
    await seed();
    const s0 = new Store(dbPath);
    new NoteTree(s0).remove('c');
    s0.close();
    const run = vi.fn(refreshRun);
    const { svc } = setup({ run });
    svc.onIndexed('p1', { autoStart: true });
    expect(svc.status('p1').running).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(statusOf('c')).toBe('none');
    await svc.build('p1');
    await settled(svc);
    expect(statusOf('c')).toBe('ok');
    expect(seen).toEqual(['page:c']);
  });

  it('starts on its own only after a new change: leftover stale notes are not retried, and the status says what to press', async () => {
    await seed({ on: true });
    deleteNotesFile();
    // The first build is stopped (a re-read starts, as if one began), the later ones run as usual.
    let stopping = true;
    const hold = {} as { st: { indexing: boolean } };
    const run = vi.fn(async (opts: Parameters<NonNullable<NotesDeps['run']>>[0]) => {
      if (!stopping) return refreshRun(opts);
      hold.st.indexing = true;
      throw new DOMException('The agent run was aborted.', 'AbortError');
    });
    const t = setup({ run });
    hold.st = t.state;
    t.svc.onIndexed('p1', { autoStart: true }); // new change: the build starts, stops, the notes stay stale
    await settled(t.svc);
    hold.st.indexing = false;
    expect(t.svc.status('p1').last).toMatchObject({ reason: 'indexing' });
    expect([statusOf('a'), statusOf('b')]).toEqual(['stale', 'stale']);
    t.svc.onIndexed('p1', { autoStart: true }); // a second re-index with no new change
    expect(t.svc.status('p1').running).toBe(false);
    expect(t.svc.status('p1').last).toMatchObject({ reason: 'indexing' });
    expect(t.svc.status('p1').staleNote).toBe(STILL_OUT_OF_DATE);
    expect([statusOf('a'), statusOf('b')]).toEqual(['stale', 'stale']);
    // a new change starts a run again
    const s = new Store(dbPath);
    rawSql(s, 'UPDATE meta SET value = ? WHERE key = ?').run(
      JSON.stringify({ on: true, history: true }),
      'notes-consent',
    );
    s.close();
    stopping = false;
    const seenBefore = seen.length;
    deleteNotesFile();
    // 'a' and 'b' are already stale and nothing is newly stale: still no run
    t.svc.onIndexed('p1', { autoStart: true });
    expect(t.svc.status('p1').running).toBe(false);
    expect(seen.length).toBe(seenBefore);
    // c becomes newly stale (it links the changed file Q)
    const s2 = new Store(dbPath);
    rawSql(s2, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run(Q, 'changed');
    writtenBefore(s2, Q);
    s2.close();
    t.svc.onIndexed('p1', { autoStart: true });
    expect(t.svc.status('p1').running).toBe(true);
    await settled(t.svc);
    expect(seen.slice(seenBefore).sort()).toEqual(['page:a', 'page:b', 'page:c']);
  });

  it('says the notes are still out of date when the consent covers history', async () => {
    await seed({ on: true });
    deleteNotesFile();
    const hold = {} as { st: { indexing: boolean } };
    const run = vi.fn(async () => {
      hold.st.indexing = true;
      throw new DOMException('The agent run was aborted.', 'AbortError');
    });
    const t = setup({ run });
    hold.st = t.state;
    t.svc.onIndexed('p1', { autoStart: true });
    await settled(t.svc);
    hold.st.indexing = false;
    expect([statusOf('a'), statusOf('b')]).toEqual(['stale', 'stale']);
    expect(t.svc.status('p1').staleNote).toBe(STILL_OUT_OF_DATE);
  });

  it('a stop during the refresh leaves the notes it did not reach stale', async () => {
    await seed({ on: true });
    deleteNotesFile();
    const hold = {} as { st: { indexing: boolean } };
    const run = vi.fn(async () => {
      hold.st.indexing = true;
      throw new DOMException('The agent run was aborted.', 'AbortError');
    });
    const { svc, state } = setup({ run });
    hold.st = state;
    svc.onIndexed('p1', { autoStart: true });
    await settled(svc);
    hold.st.indexing = false;
    expect(svc.status('p1').last).toMatchObject({ reason: 'indexing' });
    expect(run).toHaveBeenCalledTimes(1);
    expect([statusOf('a'), statusOf('b')]).toEqual(['stale', 'stale']);
  });

  describe('the report', () => {
    const addChanges = (rels: string[], baseline = false): void => {
      const s = new Store(dbPath);
      for (const rel of rels)
        rawSql(s, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run(
          rel,
          rel === N ? 'deleted' : 'changed',
        );
      if (baseline) s.meta.set('changes-baseline', 'initial');
      s.close();
    };
    it('counts the change log it read before the pass consumed it, and the stale pages', async () => {
      await seed();
      addChanges([N, 'src/x1.ts', 'src/x2.ts']);
      const { svc } = setup();
      const report = svc.onIndexed('p1', { autoStart: false });
      const after = new Store(dbPath);
      const staleNow = new NoteTree(after).catalogue().filter((c) => c.status === 'stale').length;
      after.close();
      expect(report).toEqual({ changedFiles: 3, stalePages: staleNow, droppedPages: 0, newImportantFiles: 0 });
      expect(staleNow).toBeGreaterThanOrEqual(2); // the pages linking the deleted file, and what depends on them
      const s = new Store(dbPath);
      expect(s.files.pendingChanges()).toHaveLength(0); // consumed
      s.close();
    });
    it('a first sync is the whole file list, not a change: 0', async () => {
      await seed();
      addChanges([N, 'src/x1.ts', 'src/x2.ts'], true);
      const { svc } = setup();
      expect(svc.onIndexed('p1', { autoStart: false })).toMatchObject({ changedFiles: 0, stalePages: 0 });
    });
    it('is 0 changed files and 0 stale pages when nothing changed', async () => {
      await seed();
      const { svc } = setup();
      expect(svc.onIndexed('p1', { autoStart: false })).toEqual({
        changedFiles: 0,
        stalePages: 0,
        droppedPages: 0,
        newImportantFiles: 0,
      });
    });
    it('is null when the pass is deferred behind a running build, the project is unknown, or the index is missing', async () => {
      await seed();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const t = setup({ run: vi.fn<NonNullable<NotesDeps['run']>>(async (o) => (await gate, refreshRun(o))) });
      await t.svc.build('p1');
      expect(t.svc.onIndexed('p1', { autoStart: false })).toBeNull();
      release();
      await settled(t.svc);
      expect(setup().svc.onIndexed('nope')).toBeNull();
      expect(setup({ openStore: () => null }).svc.onIndexed('p1', { autoStart: true })).toBeNull();
    });
  });

  describe('an important file the map has not seen', () => {
    // In a folder no page links into, so no page goes stale because of it: the file is the only reason to build.
    const NEW = 'src/reports/summary.ts';
    /** The index gains a code file, as a sync of a project with a new file leaves it; `logged` also leaves it in the change log. */
    afterEach(() => {
      // The file index outlives a test; the next one starts without the file.
      const s = new Store(dbPath);
      s.fileTable.deleteFileIndex(`/p/${NEW}`);
      s.close();
    });
    const addFile = (logged: boolean): void => {
      const s = new Store(dbPath);
      s.fileTable.replaceFileIndex({
        path: `/p/${NEW}`,
        rel: NEW,
        lang: 'typescript',
        role: 'code',
        method: 'regex',
        lines: 20,
        pathTokens: NEW,
        symbolTokens: '',
        symbols: [],
        imports: [],
      });
      if (logged) rawSql(s, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run(NEW, 'added');
      s.close();
    };

    it('is not reported again after a build when there is nothing in it to tell about', async () => {
      await seed();
      addFile(true);
      const first = setup().svc.onIndexed('p1', { autoStart: false });
      expect(first).toMatchObject({ changedFiles: 1, stalePages: 0, newImportantFiles: 1 });
      // The change log was consumed by that pass; the file is still new to the guide, so a later Catch up on changes still sees it.
      expect(setup().svc.onIndexed('p1', { autoStart: false })).toMatchObject({
        changedFiles: 0,
        newImportantFiles: 1,
      });
      const { svc } = setup();
      await svc.build('p1');
      await settled(svc);
      expect(svc.status('p1').last).toMatchObject({ reason: 'nothing-to-do' });
      expect(setup().svc.onIndexed('p1', { autoStart: false })).toMatchObject({ newImportantFiles: 0 });
    });

    it('starts a build on its own when the index just gained the file', async () => {
      await seed();
      addFile(true);
      const run = vi.fn(refreshRun);
      const { svc } = setup({ run });
      svc.onIndexed('p1', { autoStart: true });
      expect(svc.status('p1').running).toBe(true);
      await settled(svc);
      // The file was added to the file table alone, with nothing to go through: the build asks for nothing.
      expect(run).not.toHaveBeenCalled();
      expect(svc.status('p1').last).toMatchObject({ reason: 'nothing-to-do' });
    });

    it('does not start on its own for a file an earlier re-read already consumed: that waits for Catch up on changes', async () => {
      await seed();
      addFile(false);
      const run = vi.fn(refreshRun);
      const { svc } = setup({ run });
      svc.onIndexed('p1', { autoStart: true });
      expect(svc.status('p1').running).toBe(false);
      expect(run).not.toHaveBeenCalled();
    });

    it("with no map yet, a file is not new to it: the first build is the user's to start", () => {
      addFile(true);
      expect(setup().svc.onIndexed('p1', { autoStart: false })).toMatchObject({ newImportantFiles: 0 });
    });
  });

  it('never throws, and an unknown project is ignored', () => {
    const { svc } = setup();
    expect(() => svc.onIndexed('nope')).not.toThrow();
    const none = setup({ openStore: () => null });
    expect(() => none.svc.onIndexed('p1', { autoStart: true })).not.toThrow();
  });

  it('does not run the staleness pass while a build runs; it runs after the build and starts the refresh', async () => {
    await seed();
    let release!: () => void;
    // A build in flight: the log must stay as it is.
    const gate2 = new Promise<void>((r) => (release = r));
    const run2 = vi.fn<NonNullable<NotesDeps['run']>>(async (opts) => {
      await gate2;
      return refreshRun(opts);
    });
    const t = setup({ run: run2 });
    const s1 = new Store(dbPath);
    new NoteTree(s1).remove('c');
    rawSql(s1, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run('src/other.ts', 'changed');
    s1.close();
    await t.svc.build('p1');
    expect(t.svc.status('p1').running).toBe(true);
    t.svc.onIndexed('p1', { autoStart: true });
    const c1 = new Store(dbPath);
    expect(c1.files.pendingChanges().map((c) => c.rel)).toContain('src/other.ts');
    c1.close();
    release();
    await settled(t.svc);
    const c2 = new Store(dbPath);
    expect(c2.files.pendingChanges()).toEqual([]);
    c2.close();
  });
});
