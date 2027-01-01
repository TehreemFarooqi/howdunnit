// A project, its index and its notes, as the windows see them.

export interface SyncProgress {
  phase: 'code' | 'git' | 'history' | 'memory';
  done?: number;
  total?: number;
}

export interface IndexProgress extends SyncProgress {
  projectId: string;
  /** Set only by the prepare handler: a build always follows the reading of the folder. */
  thenBuild?: boolean;
}

export type BuildStageName = 'map' | 'decisions' | 'pages' | 'files' | 'history';

export interface BuildStageRow {
  name: BuildStageName;
  state: 'waiting' | 'running' | 'done';
  /** Running: when the stage started, epoch milliseconds. */
  startedAt?: number;
  /** Running: when the count of units done last moved, epoch milliseconds. The time left is paced up to there. */
  countedAt?: number;
  /** Done: how long the stage took, milliseconds. */
  ms?: number;
  /** Units done and in all, once known: pieces of history (decisions, history) or pages (pages). Never set for map and system. */
  done?: number;
  total?: number;
  /** Map only, once it is done and a map exists: topics planned. */
  topics?: number;
}

/** What the index found, as numbers and dates only. Safe to show in a window. */
export interface CoverageSummary {
  codeFiles: number;
  /** Indexed files with the code role (not config or other), read from the index's file table. Absent from a summary taken straight from a sync. Only the build time estimate uses it. */
  codeRoleFiles?: number;
  /** `examples`: up to three project-relative paths, sorted; absent for secret reasons. */
  skipped: { reason: string; count: number; examples?: string[] }[];
  tooLarge: number;
  /** Files git tracks that are not in the folder and so were not read; above 0 the picture of the project is incomplete. Absent in a summary stored before this was counted. */
  filesNotOnDisk?: number;
  commits: number;
  sessions: number;
  sessionsKeptFromDeleted: number;
  subagentRuns: number;
  memoryNotes: number;
  /** YYYY-MM-DD. */
  oldestSession?: string;
  newestSession?: string;
  /** False when no Claude Code sessions or memory notes were found: answers rely on code only. */
  historyAvailable: boolean;
  sessionsNotUsed: number;
  /** Chats whose text could not be read this time. Absent on a summary stored before this was counted. */
  unreadableChats?: number;
  /** Fixed sentences to show once, such as Cursor chats being read for the first time. Absent on an older summary. */
  notices?: string[];
  problems: string[];
  /** Why the code was not read at the last read: one of the sentences in `problems`. Absent when it was. */
  codeProblem?: string;
  /** The problem is that the folder holds nothing to read: no code of an earlier read is there to go on from. */
  nothingRead?: true;
  tookMs: number;
}

/** A project as the windows see it. `path` is for display only: no channel accepts a path back. */
export interface ProjectInfo {
  id: string;
  name: string;
  path: string;
  /** A finished index with a coverage summary. */
  indexed: boolean;
  /** The index file exists, finished or not (a cancelled or corrupt one can still be deleted). */
  hasIndexFile: boolean;
  /** Set when the index is of a kind this version does not open: the sentence that says so and what to do. */
  indexProblem?: string;
  summary: CoverageSummary | null;
  active: boolean;
  folderExists: boolean;
  indexing: boolean;
}

/** A project with its notes status, both read at the same moment. `notes` is null when the status could not be read. */
export interface ListedProject extends ProjectInfo {
  notes: NotesStatus | null;
}

/** What the user agreed to for one project's notes. Lives in the project index, never in settings. The agreement always covers the project's history. */
export interface NotesConsent {
  on: boolean;
}

export interface NoteSummary {
  id: string;
  kind: string;
  title: string;
  status: string;
  updatedAt: number;
}

/** What the prepare sheet shows, written in main from the real provider and settings. The window never supplies any of it. */
export interface PrepareDisclosure {
  projectName: string;
  providerId: string;
  providerName: string;
  /** Four sentences: what is read, where it goes, what stays, how secrets are handled. */
  summary: string[];
  /** The full list of what is sent and kept. */
  lines: string[];
  /** The cost and time estimate: a lead-in, a short list and a note under it. Written in main. */
  estimate: { lead: string; items: string[]; note: string };
  /** Hash of the provider, the model that writes the project notes and the endpoint, made in main. The sheet sends it back with the agreement. It holds no key. */
  fingerprint: string;
  pricing: 'known' | 'free' | 'unknown' | 'included';
  hasConsent: boolean;
  /** Why "Prepare project" cannot run now (no key, no model, indexing, meeting); null when it can. */
  blocked: string | null;
}

/** What one "Catch up on changes" found and did. Built in main from numbers main has; the card turns it into a sentence. */
export interface CatchUpResult {
  /** Files in the change log the re-read left (0 on a project's first read). */
  changedFiles: number;
  stalePages: number;
  /** The build of the stale and missing pages was started under the consent already given. */
  started: boolean;
  /** There is no agreement on record for this project, so only the code was re-read and no page was rewritten. */
  off: boolean;
  /** A fixed sentence for why nothing was built, or null. */
  blocked: string | null;
  /** The user stopped the re-read: nothing was checked or built, and the card has nothing to say. */
  cancelled?: boolean;
  /** The code could not be read, for the reason in `blocked`: nothing was checked or built. */
  codeUnread?: true;
}

/** What stops the answers provider from being used: a stored key, a chosen model (an address, or a provider that cannot write notes), or a sign-in to the Howdunnit account. */
export type NotesNeeds = 'key' | 'model' | 'sign-in';

/** Why history is left unread in a project that is ready: a reason code, and main's sentence for it. */
export interface HistoryStop {
  code: string;
  message: string;
}

export interface NotesStatus {
  /** True when the chosen answers provider cannot be used for lack of a stored key or a chosen model (the same test as the "Add an API key" and "Choose a model" sentences). Not about the project. */
  needsKey: boolean;
  /** What is missing: a stored key, or a model (an address, or a provider that cannot write notes); null when the provider is usable. `needsKey` is true exactly when this is not null. */
  needs: NotesNeeds | null;
  /** The display name of the chosen answers provider. */
  keyProvider: string;
  consent: NotesConsent | null;
  /** The project notes can be used: the agreement is on and at least one page is written. Decided in main (`notesInUse`); asking and meetings need it. */
  usable: boolean;
  /** A fixed sentence about pages that are out of date, or null. */
  staleNote: string | null;
  running: boolean;
  progress: {
    written: number;
    planned: number;
    steps: number;
    spentUsd: number;
    reading?: { done: number; total: number };
    /** The build stage now: map, decisions, pages, system or history (the project is ready during history). */
    stage?: string;
    /** Topics that have a page, out of the topics planned. */
    pagesWritten?: number;
    pagesPlanned?: number;
    /** Important files the map covers, out of all important files. */
    coverage?: { claimed: number; total: number } | null;
    /** One row per build stage that is expected or has started, in stage order. */
    rows?: BuildStageRow[];
    /** True once the build has reached the ready point: the guide and the files have ended. */
    ready?: boolean;
    /** True when the provider's price is known, so main's spend figure (kept for its own records) is real. */
    priced?: boolean;
    /** True when this build listed its expected stages from its first report (a first or continued build), so times left are estimates. False for a catch-up. */
    estimated?: boolean;
  } | null;
  /** Set while stale or missing notes are being rewritten after a re-index: counts and up to 10 changed relative paths, no note text. */
  updating?: { done: number; total: number; files: string[] };
  /** The end of the last build in this session: fixed words only. */
  last: {
    reason: string;
    message: string;
    spentUsd: number;
    written: number;
    pages?: { written: number; planned: number };
    coverage?: { claimed: number; total: number } | null;
    /** Time, steps, tokens and estimated cost of each stage that ran. `ms` is the sum of the runs' own times; `wallMs` (pages, decisions and history) is the time the stage took. */
    stages?: Array<{
      name: string;
      ms: number;
      wallMs?: number;
      steps: number;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
    }>;
    /** Pieces of history the build left unread; the next build reads them. */
    historyRemaining?: number;
    /** Set when the build was ready and then left history unread. */
    historyStop?: HistoryStop;
    /** The build finished and left something its message names, such as pages that could not be written. */
    incomplete?: boolean;
  } | null;
  notes: NoteSummary[];
  /** Pages still to write: functionalities of the map with no page yet, and the system page when it is missing or not final. */
  missing: number;
  /** Pieces of history not yet read (what the next build's history passes would read), counted from the decision ledger. */
  pendingHistory: number;
  /** Pieces of history left out for good, until they change, because reading them failed twice; absent when none are. */
  historyLeftOut?: number;
  /** Why the build cannot start now, or null when it can. */
  blocked: string | null;
  /**
   * What the notes are known to lack, absent when nothing is: files left out, parts and chapters the provider declined to
   * write, and pages that stay out of date because it declined to write them again.
   */
  leftOut?: { files: number; parts: number; outdated: number };
}
