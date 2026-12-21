import type { CoverageSummary, NotesStatus, NoteSummary, ProjectInfo } from '../../src/shared/types';

/** A coverage summary of a project with `codeFiles` code files. Only the fields the Home tests read are meaningful. */
export const coverageSummary = (codeFiles = 412): CoverageSummary =>
  ({
    codeFiles,
    skipped: [],
    tooLarge: 0,
    commits: 10,
    historyAvailable: true,
    sessions: 3,
    sessionsKeptFromDeleted: 0,
    sessionsNotUsed: 0,
    subagentRuns: 0,
    memoryNotes: 0,
    problems: [],
  }) as unknown as CoverageSummary;

/** A read, active project whose folder exists. */
export const homeProject = (over: Partial<ProjectInfo> = {}): ProjectInfo => ({
  id: 'p1',
  name: 'payments-api',
  path: 'D:\\work\\payments-api',
  indexed: true,
  hasIndexFile: true,
  summary: coverageSummary(),
  active: true,
  folderExists: true,
  indexing: false,
  ...over,
});

/** A local noon, so the date does not move with the time zone. */
export const localNoon = (y: number, m: number, d: number): number => new Date(y, m - 1, d, 12).getTime();

/** A fresh feature page. */
export const homeNote = (over: Partial<NoteSummary> = {}): NoteSummary => ({
  id: 'n1',
  kind: 'feature',
  title: 'Billing',
  status: 'fresh',
  updatedAt: localNoon(2026, 11, 13),
  ...over,
});

/** `usable` follows main's rule (agreement on and a page written) unless a test sets it. */
export const withUsable = (s: Omit<NotesStatus, 'usable'> & { usable?: boolean }): NotesStatus => ({
  ...s,
  usable: s.usable ?? (s.consent?.on === true && s.notes.length > 0),
});

/** The status of a prepared project with one fresh page, agreement on, nothing running and a usable key. */
export const notesStatus = (over: Partial<NotesStatus> = {}): NotesStatus =>
  withUsable({
    needsKey: false,
    needs: null,
    keyProvider: 'Anthropic (Claude)',
    consent: { on: true },
    staleNote: null,
    running: false,
    progress: null,
    last: null,
    notes: [homeNote()],
    missing: 0,
    pendingHistory: 0,
    blocked: null,
    ...over,
  });
