import { describe, expect, it, vi } from 'vitest';
import { cardView } from '../../../../src/renderer/app/home/project-card';
import {
  endedJobs,
  initialLoad,
  keepProgress,
  loadReducer,
  mergeStatuses,
  needsRetry,
  nextFailures,
  readStep,
  UNAVAILABLE_AFTER,
  watchRefreshTriggers,
  type LoadState,
  type ReadMemory,
} from '../../../../src/renderer/app/home/useProjects';
import type { NotesStatus, ProjectInfo } from '../../../../src/shared/types';

// The preload is the page's only bridge to main: it is loaded against a stand-in for Electron that keeps what it exposes to the page.
const h = vi.hoisted(() => ({ exposed: [] as Record<string, unknown>[] }));
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (_name: string, api: Record<string, unknown>) => void h.exposed.push(api) },
  ipcRenderer: { invoke: vi.fn(), send: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
}));

const info = (id: string): ProjectInfo => ({
  id,
  name: id,
  path: `D:\\${id}`,
  indexed: true,
  hasIndexFile: true,
  summary: null,
  active: false,
  folderExists: true,
  indexing: false,
});
const status = (tag: string): NotesStatus => ({
  needsKey: false,
  needs: null,
  keyProvider: 'Anthropic (Claude)',
  consent: null,
  usable: false,
  staleNote: tag,
  running: false,
  progress: null,
  last: null,
  notes: [],
  missing: 0,
  pendingHistory: 0,
  blocked: null,
});

describe('mergeStatuses', () => {
  it('keeps the previous entry when a read failed, replaces it when one succeeded, and drops a project that is gone', () => {
    const prev = { a: status('old-a'), b: status('old-b'), gone: status('old-gone') };
    const merged = mergeStatuses(
      prev,
      [info('a'), info('b'), info('c')],
      [
        ['a', null],
        ['b', status('new-b')],
        ['c', null],
      ],
    );
    expect(merged.a?.staleNote).toBe('old-a');
    expect(merged.b?.staleNote).toBe('new-b');
    expect(merged.c).toBeUndefined();
    expect('gone' in merged).toBe(false);
  });
});

describe('nextFailures', () => {
  it('counts polls in a row that failed, resets on success, and forgets removed projects', () => {
    let f: Record<string, number> = {};
    for (let i = 0; i < UNAVAILABLE_AFTER; i++)
      f = nextFailures(
        f,
        [info('a'), info('b')],
        [
          ['a', null],
          ['b', status('ok')],
        ],
      );
    expect(f).toEqual({ a: UNAVAILABLE_AFTER });
    f = nextFailures(f, [info('a')], [['a', status('ok')]]);
    expect(f).toEqual({});
    f = nextFailures({ a: UNAVAILABLE_AFTER - 1, gone: 2 }, [info('a')], [['a', null]]);
    expect(f).toEqual({ a: UNAVAILABLE_AFTER });
  });
});

describe('the first read of the project list', () => {
  const run = (...actions: Array<'ok' | 'fail'>): LoadState =>
    actions.reduce((s, type) => loadReducer(s, { type }), initialLoad);
  it('shows the error only after three failures in a row with no list yet', () => {
    expect(run('fail', 'fail').error).toBe(false);
    expect(run('fail', 'fail', 'fail')).toMatchObject({ loaded: false, error: true });
  });
  it('a success after that shows the list and clears the error', () => {
    expect(run('fail', 'fail', 'fail', 'ok')).toEqual({ loaded: true, failures: 0, error: false });
  });
  it('a failure after a success keeps the list and shows no error, however many', () => {
    expect(run('ok', 'fail', 'fail', 'fail', 'fail')).toMatchObject({ loaded: true, error: false });
  });
  it('a success in between resets the count', () => {
    expect(run('fail', 'fail', 'ok', 'fail').error).toBe(false);
  });
});

describe('needsRetry', () => {
  // The retry timer runs while this is true. Without it, status reads that failed on the first reads left a card loading for good:
  // nothing ran (no job, so no poll) to read it again.
  it('is true while the list has not been read', () => {
    expect(needsRetry(false, [], {}, {})).toBe(true);
  });
  it('is true while a listed project has neither a status nor the unavailable mark', () => {
    expect(needsRetry(true, [info('a'), info('b')], { a: status('a') }, { b: false })).toBe(true);
  });
  it('is false once every listed project has a status', () => {
    expect(needsRetry(true, [info('a'), info('b')], { a: status('a'), b: status('b') }, {})).toBe(false);
  });
  it('is false when the project with no status is marked unavailable: that card says so instead of loading', () => {
    expect(needsRetry(true, [info('a'), info('b')], { a: status('a') }, { b: true })).toBe(false);
  });
  it('is false for a read list with no projects', () => {
    expect(needsRetry(true, [], {}, {})).toBe(false);
  });
});

describe('readStep, one read at a time', () => {
  const empty: ReadMemory = { notes: {}, failures: {}, busy: {} };
  it('the list reads but the status read fails twice, then works: the card ends with a status, the retry stops, and no job ran', () => {
    const list = [info('a')];
    const shown: string[] = [];
    const retry: boolean[] = [];
    let memory = empty;
    for (const entry of [null, null, status('ok')]) {
      const r = readStep(memory, list, [entry]);
      memory = r;
      shown.push(cardView(list[0], r.notes.a ?? null, null, r.unavailable.a ?? false).status);
      retry.push(needsRetry(true, list, r.notes, r.unavailable));
      expect(r.ended).toEqual([]);
    }
    expect(shown.slice(0, 2)).toEqual(['loading', 'loading']);
    expect(shown[2]).not.toBe('loading');
    expect(retry).toEqual([true, true, false]);
    expect(memory.busy).toEqual({ a: false });
  });
  it('a status that fails on every read marks the card unavailable after three, and the retry stops there', () => {
    const list = [info('a')];
    let memory = empty;
    const retry: boolean[] = [];
    for (let i = 0; i < UNAVAILABLE_AFTER; i++) {
      const r = readStep(memory, list, [null]);
      memory = r;
      retry.push(needsRetry(true, list, r.notes, r.unavailable));
      if (i === UNAVAILABLE_AFTER - 1)
        expect(cardView(list[0], null, null, r.unavailable.a).status).toBe('unavailable');
    }
    expect(retry).toEqual([true, true, false]);
  });
  it('keeps what mergeStatuses, nextFailures and endedJobs say: a job seen busy and then idle has ended', () => {
    const busy = { ...info('a'), indexing: true };
    const first = readStep(empty, [busy], [status('x')]);
    expect(first.busy).toEqual({ a: true });
    const second = readStep(first, [info('a')], [null]);
    expect(second.ended).toEqual(['a']);
    expect(second.notes.a?.staleNote).toBe('x');
    expect(second.failures).toEqual({ a: 1 });
    expect(second.unavailable).toEqual({ a: false });
  });
});

describe('keepProgress', () => {
  const event = { projectId: 'a', phase: 'code' as const, done: 1, total: 2, thenBuild: true };
  const reading = (id: string, indexing: boolean): ProjectInfo => ({ ...info(id), indexing });
  it('keeps the remembered event while its project is being read', () => {
    expect(keepProgress(event, [reading('a', true), reading('b', false)])).toBe(event);
  });
  it('drops it once the list says the project is not being read, so an old thenBuild cannot reach a later read', () => {
    expect(keepProgress(event, [reading('a', false)])).toBeNull();
  });
  it('drops it when the project is no longer listed, and keeps null as null', () => {
    expect(keepProgress(event, [reading('b', true)])).toBeNull();
    expect(keepProgress(null, [reading('a', true)])).toBeNull();
  });
});

describe('endedJobs', () => {
  const idle = (id: string): ProjectInfo => ({ ...info(id), indexing: false });
  const busy = (id: string): ProjectInfo => ({ ...info(id), indexing: true });
  const running = (on: boolean): Record<string, NotesStatus> => ({ a: { ...status('x'), running: on } });

  it('reports a job as ended once, on the read where a busy project turns idle', () => {
    const first = endedJobs({}, [busy('a')], running(false));
    expect(first.ended).toEqual([]);
    const second = endedJobs(first.busy, [idle('a')], running(false));
    expect(second.ended).toEqual(['a']);
    const third = endedJobs(second.busy, [idle('a')], running(false));
    expect(third.ended).toEqual([]);
  });

  it('a project that is idle on every read never ends a job', () => {
    let state = endedJobs({}, [idle('a')], running(false));
    for (let i = 0; i < 3; i++) {
      expect(state.ended).toEqual([]);
      state = endedJobs(state.busy, [idle('a')], running(false));
    }
  });

  it('the hand-over from the index job to the notes build is one job: it ends when both flags are false after the build', () => {
    let s = endedJobs({}, [busy('a')], running(false));
    s = endedJobs(s.busy, [idle('a')], running(true));
    expect(s.ended).toEqual([]);
    s = endedJobs(s.busy, [idle('a')], running(false));
    expect(s.ended).toEqual(['a']);
  });

  it('forgets a project that is no longer listed', () => {
    expect(endedJobs({ gone: true }, [idle('a')], running(false)).busy).toEqual({ a: false });
  });
});

describe('watchRefreshTriggers', () => {
  it("reads the statuses again on a progress event, on a settings change and at a meeting's end, and stops on cleanup", () => {
    const progress: Array<(p: unknown) => void> = [];
    const settings: Array<(s: unknown) => void> = [];
    const ended: Array<() => void> = [];
    const offs = { progress: 0, settings: 0, ended: 0 };
    const api = {
      onProjectProgress: (cb: (p: never) => void) => {
        progress.push(cb as (p: unknown) => void);
        return () => {
          offs.progress++;
        };
      },
      onSettingsChanged: (cb: (s: never) => void) => {
        settings.push(cb as (s: unknown) => void);
        return () => {
          offs.settings++;
        };
      },
      onMeetingEnded: (cb: (e: never) => void) => {
        ended.push(cb as () => void);
        return () => {
          offs.ended++;
        };
      },
    };
    const seen: unknown[] = [];
    let refreshes = 0;
    const off = watchRefreshTriggers(
      api,
      (p) => seen.push(p),
      () => {
        refreshes++;
      },
    );
    progress[0]({ projectId: 'a', phase: 'code' });
    expect(seen).toEqual([{ projectId: 'a', phase: 'code' }]);
    expect(refreshes).toBe(1);
    settings[0]({});
    expect(refreshes).toBe(2);
    ended[0]();
    expect(refreshes).toBe(3);
    off();
    expect(offs).toEqual({ progress: 1, settings: 1, ended: 1 });
  });

  it('reads the statuses again when a job starts or changes phase, not on every file', () => {
    const progress: Array<(p: unknown) => void> = [];
    const api = {
      onProjectProgress: (cb: (p: never) => void) => {
        progress.push(cb as (p: unknown) => void);
        return () => {};
      },
      onSettingsChanged: () => () => {},
      onMeetingEnded: () => () => {},
    };
    const seen: unknown[] = [];
    let refreshes = 0;
    watchRefreshTriggers(
      api,
      (p) => seen.push(p),
      () => {
        refreshes++;
      },
    );
    for (let i = 0; i < 100; i++) progress[0]({ projectId: 'a', phase: 'code', done: i, total: 100 });
    expect(refreshes).toBe(1);
    expect(seen).toHaveLength(100); // the progress bar still sees every event
    progress[0]({ projectId: 'a', phase: 'git' });
    expect(refreshes).toBe(2);
    progress[0]({ projectId: 'b', phase: 'code', done: 0, total: 5 });
    expect(refreshes).toBe(3);
  });
});

describe('watchRefreshTriggers and a job that ends', () => {
  it('reads again when a later job starts in the phase the last one ended in, once Home has told it the job ended', () => {
    const progress: Array<(p: unknown) => void> = [];
    const api = {
      onProjectProgress: (cb: (p: never) => void) => {
        progress.push(cb as (p: unknown) => void);
        return () => {};
      },
      onSettingsChanged: () => () => {},
      onMeetingEnded: () => () => {},
    };
    let refreshes = 0;
    const watch = watchRefreshTriggers(
      api,
      () => {},
      () => {
        refreshes++;
      },
    );
    progress[0]({ projectId: 'a', phase: 'code' });
    expect(refreshes).toBe(1);
    progress[0]({ projectId: 'a', phase: 'code' });
    expect(refreshes).toBe(1);
    watch.forgetPhase('a'); // a read showed the job is over (cancelled during code)
    progress[0]({ projectId: 'a', phase: 'code' });
    expect(refreshes).toBe(2);
  });
});

describe('the hook uses watchRefreshTriggers', () => {
  it('the preload bridge offers the subscriptions the function takes', async () => {
    await import('../../../../src/preload/index');
    expect(h.exposed).toHaveLength(1);
    expect(h.exposed[0]).toMatchObject({
      onProjectProgress: expect.any(Function),
      onSettingsChanged: expect.any(Function),
      onMeetingEnded: expect.any(Function),
    });
  });
});
