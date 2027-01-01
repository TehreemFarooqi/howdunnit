import type { CoverageSummary } from '../../../../src/shared/types';
import { describe, expect, it, vi } from 'vitest';
import { CatchUp, type CatchUpDeps } from '../../../../src/main/services/notes/catch-up';
import { IndexCancelledError, PlanRefusedError, UserFacingError } from '../../../../src/main/ipc/user-facing-error';
import type { NotesStatus } from '../../../../src/shared/types';
import { BUILD_RUNNING } from '../../../../src/main/services/notes/notes';
import { MEETING_RUNNING } from '../../../../src/main/services/project/consent-text';

const notes = (over: Partial<NotesStatus> = {}): NotesStatus =>
  ({
    consent: { on: true },
    staleNote: null,
    running: false,
    progress: null,
    last: null,
    notes: [{ id: 'a', kind: 'feature', title: 'A', status: 'ok', updatedAt: 1 }],
    missing: 0,
    pendingHistory: 0,
    blocked: null,
    ...over,
  }) as NotesStatus;
const stale = [{ id: 'a', kind: 'feature', title: 'A', status: 'stale', updatedAt: 1 }] as NotesStatus['notes'];

interface State {
  notes: NotesStatus;
  report: { changedFiles: number; stalePages: number; droppedPages: number; newImportantFiles?: number } | null;
  building: boolean;
}
const QUIET: State = { notes: notes(), report: { changedFiles: 0, stalePages: 0, droppedPages: 0 }, building: false };

function setup(over: Partial<CatchUpDeps> = {}, state: State = { ...QUIET }) {
  const calls: string[] = [];
  const deps: CatchUpDeps = {
    knows: (id) => id === 'p1',
    building: () => state.building,
    index: vi.fn(async () => void calls.push('index')),
    onIndexed: vi.fn(() => (calls.push('onIndexed'), state.report && { newImportantFiles: 0, ...state.report })),
    status: vi.fn(() => (calls.push('status'), state.notes)),
    build: vi.fn(async () => void calls.push('build')),
    clearProblem: vi.fn((_id: string) => undefined),
    ...over,
  };
  return { svc: new CatchUp(deps), deps, calls, state };
}
const noop = () => undefined;

describe('CatchUp', () => {
  it('clears an old not-started reason before reading, and not when it is refused', async () => {
    const t = setup();
    await t.svc.run('p1', noop);
    expect((t.deps.clearProblem as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]).toBeLessThan(
      (t.deps.index as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0],
    );
    const refused = setup({}, { notes: notes(), report: null, building: true });
    await expect(refused.svc.run('p1', noop)).rejects.toThrow();
    expect(refused.deps.clearProblem).not.toHaveBeenCalled();
  });

  it('a read the user stopped gives a result that says nothing, and checks and builds nothing', async () => {
    const t = setup(
      { index: vi.fn(async () => Promise.reject(new IndexCancelledError())) },
      { notes: notes({ notes: stale }), report: { changedFiles: 4, stalePages: 1, droppedPages: 0 }, building: false },
    );
    expect(await t.svc.run('p1', noop)).toEqual({
      changedFiles: 0,
      stalePages: 0,
      started: false,
      off: false,
      blocked: null,
      cancelled: true,
    });
    expect(t.deps.onIndexed).not.toHaveBeenCalled();
    expect(t.deps.build).not.toHaveBeenCalled();
    expect(t.svc.inFlight).toBe(false);
  });
  it('a read that failed still rejects', async () => {
    const t = setup({ index: vi.fn(async () => Promise.reject(new UserFacingError('Indexing failed (x)'))) });
    await expect(t.svc.run('p1', noop)).rejects.toThrow('Indexing failed (x)');
  });
  it('nothing stale and nothing missing: reads, checks, builds nothing', async () => {
    const t = setup();
    expect(await t.svc.run('p1', noop)).toEqual({
      changedFiles: 0,
      stalePages: 0,
      started: false,
      off: false,
      blocked: null,
    });
    expect(t.deps.build).not.toHaveBeenCalled();
    expect(t.calls).toEqual(['index', 'onIndexed', 'status']);
  });
  it('a stale note: builds after the index and the staleness pass, and says so', async () => {
    const t = setup(
      {},
      { notes: notes({ notes: stale }), report: { changedFiles: 4, stalePages: 1, droppedPages: 0 }, building: false },
    );
    expect(await t.svc.run('p1', noop)).toEqual({
      changedFiles: 4,
      stalePages: 1,
      started: true,
      off: false,
      blocked: null,
    });
    expect(t.calls).toEqual(['index', 'onIndexed', 'status', 'build']);
  });
  it('missing pages are built even when nothing went stale', async () => {
    const t = setup(
      {},
      { notes: notes({ missing: 2 }), report: { changedFiles: 0, stalePages: 0, droppedPages: 0 }, building: false },
    );
    expect(await t.svc.run('p1', noop)).toMatchObject({ started: true });
    expect(t.deps.build).toHaveBeenCalledWith('p1');
  });
  it('unread history is built even when no page is stale or missing and no file is new', async () => {
    const t = setup(
      {},
      {
        notes: notes({ pendingHistory: 3 }),
        report: { changedFiles: 0, stalePages: 0, droppedPages: 0 },
        building: false,
      },
    );
    expect(await t.svc.run('p1', noop)).toMatchObject({ started: true });
    expect(t.deps.build).toHaveBeenCalledWith('p1');
  });
  it('an important file the map has not seen is built even when nothing went stale and no page is missing', async () => {
    const t = setup(
      {},
      {
        notes: notes(),
        report: { changedFiles: 1, stalePages: 0, droppedPages: 0, newImportantFiles: 1 },
        building: false,
      },
    );
    expect(await t.svc.run('p1', noop)).toMatchObject({ started: true });
    expect(t.deps.build).toHaveBeenCalledWith('p1');
  });
  it('consent off or absent: re-reads and marks, never builds', async () => {
    for (const consent of [{ on: false }, null]) {
      const t = setup(
        {},
        {
          notes: notes({ consent, notes: stale, missing: 1 }),
          report: { changedFiles: 3, stalePages: 1, droppedPages: 0 },
          building: false,
        },
      );
      expect(await t.svc.run('p1', noop)).toEqual({
        changedFiles: 3,
        stalePages: 1,
        started: false,
        off: true,
        blocked: null,
      });
      expect(t.deps.build).not.toHaveBeenCalled();
    }
  });
  it('blocked: gives the sentence and builds nothing', async () => {
    const t = setup(
      {},
      {
        notes: notes({ notes: stale, blocked: 'Add an API key for Anthropic first.' }),
        report: { changedFiles: 2, stalePages: 1, droppedPages: 0 },
        building: false,
      },
    );
    expect(await t.svc.run('p1', noop)).toMatchObject({
      blocked: 'Add an API key for Anthropic first.',
      started: false,
      off: false,
      changedFiles: 2,
    });
    expect(t.deps.build).not.toHaveBeenCalled();
  });
  it('a running build is refused before anything else', async () => {
    const t = setup({}, { notes: notes(), report: null, building: true });
    await expect(t.svc.run('p1', noop)).rejects.toThrow(BUILD_RUNNING);
    expect(t.deps.index).not.toHaveBeenCalled();
  });
  it('an unknown project is refused', async () => {
    const t = setup();
    await expect(t.svc.run('nope', noop)).rejects.toThrow('Unknown project.');
    expect(t.deps.index).not.toHaveBeenCalled();
  });
  it('a second run during the first is refused, and counts as busy until the first ends', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const t = setup({ index: vi.fn(() => gate) });
    const first = t.svc.run('p1', noop);
    expect(t.svc.inFlight).toBe(true);
    await expect(t.svc.run('p1', noop)).rejects.toThrow('Already catching up.');
    release();
    await first;
    expect(t.svc.inFlight).toBe(false);
  });
  it('an index that fails passes its message on, builds nothing and frees the service', async () => {
    const t = setup({ index: vi.fn().mockRejectedValueOnce(new Error('index refused (x)')) });
    await expect(t.svc.run('p1', noop)).rejects.toThrow('index refused (x)');
    expect(t.deps.build).not.toHaveBeenCalled();
    expect(t.svc.inFlight).toBe(false);
    await expect(t.svc.run('p1', noop)).resolves.toMatchObject({ started: false });
  });
  it('a staleness pass that did not run is an error, not "nothing changed"', async () => {
    const t = setup({}, { notes: notes(), report: null, building: false });
    await expect(t.svc.run('p1', noop)).rejects.toThrow(UserFacingError);
    expect(t.svc.inFlight).toBe(false);
  });
  it('a staleness pass that failed passes on why, by the error name and never its text', async () => {
    const t = setup({
      onIndexed: (_id, o) => (o.failed?.(new TypeError('C:/secret/path')), null),
    });
    const err = (await t.svc.run('p1', noop).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(UserFacingError);
    expect(err.message).toContain('TypeError');
    expect(err.message).not.toContain('secret');
  });
  it('a build that cannot start passes its message on and frees the service', async () => {
    const t = setup(
      { build: vi.fn().mockRejectedValue(new Error(MEETING_RUNNING)) },
      { notes: notes({ missing: 1 }), report: { changedFiles: 0, stalePages: 0, droppedPages: 0 }, building: false },
    );
    await expect(t.svc.run('p1', noop)).rejects.toThrow('A meeting is running.');
    expect(t.svc.inFlight).toBe(false);
  });
  it('always passes autoStart false so the one place that decides is this service', async () => {
    const t = setup(
      {},
      { notes: notes({ notes: stale }), report: { changedFiles: 1, stalePages: 1, droppedPages: 0 }, building: false },
    );
    await t.svc.run('p1', noop);
    expect(t.deps.onIndexed).toHaveBeenCalledWith('p1', expect.objectContaining({ autoStart: false }));
  });
  it('hands the progress callback to the index', async () => {
    const onProgress = vi.fn();
    const t = setup();
    await t.svc.run('p1', onProgress);
    expect(t.deps.index).toHaveBeenCalledWith('p1', onProgress);
  });

  it('a catch-up of a second project during the first is refused with the same sentence, and reads nothing', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const t = setup({ knows: (id) => id === 'p1' || id === 'p2', index: vi.fn(() => gate) });
    const first = t.svc.run('p1', noop);
    await expect(t.svc.run('p2', noop)).rejects.toThrow('Already catching up.');
    expect(t.deps.index).toHaveBeenCalledTimes(1);
    release();
    await first;
  });
});

describe('CatchUp and the plan', () => {
  it('a build the plan refuses gives its sentence as the blocked reason, and nothing started', async () => {
    const t = setup(
      { build: vi.fn().mockRejectedValue(new PlanRefusedError('No room.')) },
      { notes: notes({ notes: stale }), report: { changedFiles: 1, stalePages: 1, droppedPages: 0 }, building: false },
    );
    const res = await t.svc.run('p1', noop);
    expect(res).toMatchObject({ started: false, off: false, blocked: 'No room.' });
    expect(t.svc.inFlight).toBe(false);
  });

  it('a plan that is pending or stopped is refused before the folder is read', async () => {
    const t = setup(
      { planRefusal: vi.fn(async () => 'Stopped.') },
      { notes: notes({ notes: stale }), report: { changedFiles: 1, stalePages: 1, droppedPages: 0 }, building: false },
    );
    const res = await t.svc.run('p1', noop);
    expect(res).toMatchObject({ started: false, blocked: 'Stopped.' });
    expect(t.deps.index).not.toHaveBeenCalled();
    expect(t.deps.build).not.toHaveBeenCalled();
  });
});

describe('a catch-up that could not read the code', () => {
  it('is refused with the reason, and checks and builds nothing', async () => {
    const summary = { codeProblem: 'why the code was not read' } as CoverageSummary;
    const t = setup({ index: vi.fn(async () => summary) });
    expect(await t.svc.run('p1', noop)).toMatchObject({
      started: false,
      blocked: summary.codeProblem,
      codeUnread: true,
    });
    expect(t.calls).toEqual([]);
  });
});
