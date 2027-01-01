import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { IndexProgress, MeetingEnded, NotesStatus, ProjectInfo, Settings } from '../../../shared/types';

/** How often the projects are read again while one is being read or prepared. There is no timer when nothing runs. */
const POLL_MS = 1000;

/** Failed status reads in a row after which a card says the status is not available. */
export const UNAVAILABLE_AFTER = 3;

type Read = ReadonlyArray<readonly [string, NotesStatus | null]>;

/** The statuses after a poll: a failed read keeps the previous entry, a good one replaces it, a project no longer listed is dropped. */
export function mergeStatuses(
  prev: Record<string, NotesStatus>,
  list: ProjectInfo[],
  read: Read,
): Record<string, NotesStatus> {
  const out: Record<string, NotesStatus> = {};
  for (const [id, s] of read) {
    const keep = s ?? prev[id];
    if (keep && list.some((p) => p.id === id)) out[id] = keep;
  }
  return out;
}

/** How many polls in a row each project's status read failed. A good read resets it; a removed project is forgotten. */
export function nextFailures(prev: Record<string, number>, list: ProjectInfo[], read: Read): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, s] of read) {
    if (s === null && list.some((p) => p.id === id)) out[id] = (prev[id] ?? 0) + 1;
  }
  return out;
}

/**
 * The projects whose job ended on this read: busy (indexing, or a notes build running) on the read before and neither now. Only that
 * change counts: a notes build counts as running from its plan check, so between the index job and the notes build of one preparation
 * no flag is false, and a project that stays idle has no job to end, so neither may make the next progress event look like a new job.
 */
export function endedJobs(
  prevBusy: Record<string, boolean>,
  list: ProjectInfo[],
  statuses: Record<string, NotesStatus>,
): { ended: string[]; busy: Record<string, boolean> } {
  const busy: Record<string, boolean> = {};
  const ended: string[] = [];
  for (const p of list) {
    busy[p.id] = p.indexing || (statuses[p.id]?.running ?? false);
    if (prevBusy[p.id] && !busy[p.id]) ended.push(p.id);
  }
  return { ended, busy };
}

/** The remembered index progress event, or null once the list says its project is no longer being read (so an old `thenBuild` cannot reach a later read). */
export function keepProgress(prev: IndexProgress | null, list: ProjectInfo[]): IndexProgress | null {
  if (prev === null) return null;
  return list.some((p) => p.id === prev.projectId && p.indexing) ? prev : null;
}

/** How often the projects are read again while the list or a project's status has not been read yet (see needsRetry). */
const RETRY_MS = 2000;

/**
 * Whether the projects should be read again without a job running: until the list has been read once, and while a listed project has neither a
 * status nor the "not available" mark. Status reads that failed on the first reads would otherwise leave that card loading for good, because
 * the only other timer runs while a job does. It stops once each card has one or the other: a status that keeps failing ends as "not available".
 */
export function needsRetry(
  loaded: boolean,
  projects: ProjectInfo[],
  notes: Record<string, NotesStatus>,
  unavailable: Record<string, boolean>,
): boolean {
  return !loaded || projects.some((p) => notes[p.id] === undefined && unavailable[p.id] !== true);
}

/** What one read leaves behind for the next: each project's status, its failed reads in a row, and whether it was busy. */
export interface ReadMemory {
  notes: Record<string, NotesStatus>;
  failures: Record<string, number>;
  busy: Record<string, boolean>;
}

/**
 * One read of the list and its statuses (`entries[i]` is the status of `list[i]`, null when its read failed), applied to what the last read
 * left: the merged statuses, the failure counts, the busy flags, the jobs that ended on this read and the projects now marked not available.
 */
export function readStep(
  prev: ReadMemory,
  list: ProjectInfo[],
  entries: ReadonlyArray<NotesStatus | null>,
): ReadMemory & { ended: string[]; unavailable: Record<string, boolean> } {
  const read = list.map((p, i) => [p.id, entries[i] ?? null] as const);
  const notes = mergeStatuses(prev.notes, list, read);
  const jobs = endedJobs(prev.busy, list, notes);
  const failures = nextFailures(prev.failures, list, read);
  const unavailable = Object.fromEntries(Object.entries(failures).map(([id, n]) => [id, n >= UNAVAILABLE_AFTER]));
  return { notes, failures, busy: jobs.busy, ended: jobs.ended, unavailable };
}

/** Failed first reads in a row after which Home says it could not read the projects. */
export const LOAD_FAILED_AFTER = 3;

export const LOAD_ERROR = 'Howdunnit could not read your projects. Restart Howdunnit to try again.';

export interface LoadState {
  loaded: boolean;
  failures: number;
  /** Shown in place of the list: no read has worked yet and several in a row failed. A failure after a success never sets it. */
  error: boolean;
}
export const initialLoad: LoadState = { loaded: false, failures: 0, error: false };

export function loadReducer(s: LoadState, a: { type: 'ok' | 'fail' }): LoadState {
  if (a.type === 'ok') return { loaded: true, failures: 0, error: false };
  const failures = s.failures + 1;
  return { loaded: s.loaded, failures, error: !s.loaded && failures >= LOAD_FAILED_AFTER };
}

/**
 * What makes the statuses be read again besides the first read, the list changing and the timers: an index job starting or changing phase, a change of settings
 * (the provider or the active project) and a meeting's end (a status read during one says a meeting is running). Storing a key has no event of its own in this app; Settings is another screen, so the shell reads again when Home or the Ask view is shown.
 * Returns the cleanup that drops the subscriptions.
 */
export function watchRefreshTriggers(
  api: {
    onProjectProgress: (cb: (p: IndexProgress) => void) => () => void;
    onSettingsChanged: (cb: (s: Settings) => void) => () => void;
    onMeetingEnded: (cb: (e: MeetingEnded) => void) => () => void;
  },
  onProgress: (p: IndexProgress) => void,
  refresh: () => void,
): (() => void) & { forgetPhase(projectId: string): void } {
  // Indexing sends one event per file. The statuses change when a job starts or moves to its next phase, so only that reads them again;
  // while a job runs the poll timer keeps them current, and its end is seen by that poll and by the reply Home awaits.
  // The remembered phase of a project is forgotten (forgetPhase) when a read shows its job over, so a later job that starts in the same
  // phase, such as one cancelled during `code` and started again, still reads once.
  const phases = new Map<string, IndexProgress['phase']>();
  const offProgress = api.onProjectProgress((p) => {
    onProgress(p);
    if (phases.get(p.projectId) === p.phase) return;
    phases.set(p.projectId, p.phase);
    refresh();
  });
  const offSettings = api.onSettingsChanged(() => refresh());
  const offEnded = api.onMeetingEnded(() => refresh());
  return Object.assign(
    () => {
      offProgress();
      offSettings();
      offEnded();
    },
    { forgetPhase: (projectId: string): void => void phases.delete(projectId) },
  );
}

export interface ProjectsState {
  projects: ProjectInfo[];
  notes: Record<string, NotesStatus>;
  /** Projects whose status failed to load on several polls in a row. */
  unavailable: Record<string, boolean>;
  /** The latest progress event of an index job. */
  progress: IndexProgress | null;
  /** False until the first list has arrived, so home does not flash the empty state. */
  loaded: boolean;
  /** The first read failed several times in a row; it keeps being tried behind this. */
  loadError: boolean;
  refresh(): Promise<void>;
}

/**
 * The project list and each project's notes status. Errors in a read are ignored: the next read tries again.
 * `syncKey` changes when the settings change a project or the active one elsewhere (another window, a shortcut); the list is read again then.
 */
export function useProjects(syncKey = ''): ProjectsState {
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [notes, setNotes] = useState<Record<string, NotesStatus>>({});
  const [unavailable, setUnavailable] = useState<Record<string, boolean>>({});
  /** What the last read left for the next one (see readStep). */
  const memory = useRef<ReadMemory>({ notes: {}, failures: {}, busy: {} });
  const [progress, setProgress] = useState<IndexProgress | null>(null);
  const [load, dispatchLoad] = useReducer(loadReducer, initialLoad);
  const loaded = load.loaded;
  const alive = useRef(true);
  const reading = useRef<Promise<void> | null>(null);

  const again = useRef(false);
  /** Set by the progress watcher below: tells it a project's job is over, so the next job's first event reads the statuses. */
  const forgetPhase = useRef<(projectId: string) => void>(() => {});

  const refresh = useCallback((): Promise<void> => {
    // One read at a time. A request that arrives during a read may be about something newer than that read saw, so one more follows it.
    if (reading.current) {
      again.current = true;
      return reading.current;
    }
    const run = (async (): Promise<void> => {
      do {
        again.current = false;
        try {
          const list = await window.howdunnit.projectList();
          if (!alive.current) return;
          const step = readStep(
            memory.current,
            list,
            list.map((p) => p.notes),
          );
          memory.current = { notes: step.notes, failures: step.failures, busy: step.busy };
          for (const id of step.ended) forgetPhase.current(id);
          setProjects(list);
          setProgress((prev) => keepProgress(prev, list));
          setNotes(step.notes);
          setUnavailable(step.unavailable);
          dispatchLoad({ type: 'ok' });
        } catch {
          // Ignored on purpose; see above. Until a first read works the failures are counted and the read is tried again.
          if (alive.current) dispatchLoad({ type: 'fail' });
        }
      } while (again.current && alive.current);
    })().finally(() => {
      reading.current = null;
    });
    reading.current = run;
    return run;
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const off = watchRefreshTriggers(window.howdunnit, setProgress, () => void refresh());
    forgetPhase.current = off.forgetPhase;
    return () => {
      alive.current = false;
      off();
      forgetPhase.current = () => {};
    };
  }, [refresh]);

  useEffect(() => {
    void refresh();
  }, [syncKey, refresh]);

  const busy = projects.some((p) => p.indexing) || Object.values(notes).some((n) => n.running);

  // Until the list and every card's status have been read, try again every few seconds. While a job runs the poll below already reads every second.
  const retry = needsRetry(loaded, projects, notes, unavailable) && !busy;
  useEffect(() => {
    if (!retry) return;
    const timer = setInterval(() => void refresh(), RETRY_MS);
    return () => clearInterval(timer);
  }, [retry, refresh]);

  useEffect(() => {
    if (!busy) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = (): void => {
      if (timer === null) timer = setInterval(() => void refresh(), POLL_MS);
    };
    const stop = (): void => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    // No polling while the window is hidden; it resumes, with one read at once, when the window shows again.
    const onVisibility = (): void => {
      if (document.hidden) {
        stop();
      } else {
        void refresh();
        start();
      }
    };
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [busy, refresh]);

  return { projects, notes, unavailable, progress, loaded, loadError: load.error, refresh };
}
