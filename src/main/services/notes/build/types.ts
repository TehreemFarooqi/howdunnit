import type { Store } from '../../../brain/index/store';
import type { MapDrop } from '../../../brain/understand/map';
import type { MiningResult, KindCounts } from '../decision-mining';
import type { NoteTree } from '../../../brain/understand/tree';
import type { Embedder } from '../../../brain/embed/embedder';
import type { BuildStageName, BuildStageRow } from '../../../../shared/types';
import type { AgentProvider, runAgent } from '../../llm/ai-sdk';
import type { Pricing } from '../../llm/prices';
import type { PlanRoom } from '../../../../shared/plan-room';
import type { Limiter } from '../../limiter';
import type { PageKeys } from './page-key';
import type { Clock } from '../../temporary';

/** The stages, in the order they run. The names are what the project card and the build result use. */
export type StageName = BuildStageName;

export type StopReason =
  | 'finished'
  | 'nothing-to-do'
  | 'consent'
  | 'provider'
  | 'key'
  | 'indexing'
  | 'meeting'
  | 'cancelled'
  | 'not-indexed'
  | 'no-tools'
  | 'no-model'
  /** The pages are done but the provider stayed too busy for TEMPORARY_GIVE_UP_MS while the history was read: Continue preparing reads what is left. */
  | 'history-busy'
  /** Some pages did not fit the plan's room this month: Continue preparing writes the rest. */
  | 'plan-pages'
  | 'error';

export interface Consent {
  on: boolean;
}

/** The provider, model and key the notes are written with, resolved by the caller from the user's settings. */
export interface NotesLlm {
  provider: AgentProvider;
  model: string;
  apiKey: string | null;
  baseURL?: string;
  pricing: Pricing;
}

export interface StageStats {
  name: string;
  /** The sum of the runs' own times. With runs side by side it is more than the time the stage took. */
  ms: number;
  /** The time from entering the stage to leaving it; set for the pages and decisions stages. */
  wallMs?: number;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

/**
 * What the app counted in the hand-ins of the pages a build stored, without asking a writer again, summed over the pages.
 * Nothing here is a loss of a sentence: a source that names no indexed file is not linked, a code block stays in the text.
 */
export interface PageLosses {
  /** Fenced code blocks in the prose of the pages. They stay in the text. */
  codeBlocks: number;
  /** Sources of the pages that named no indexed file. The pages are stored all the same. */
  unresolvedSources: number;
  /** Sources of the system page that named no indexed file. The page is stored all the same. */
  systemUnresolved: number;
}

export interface BuildContext {
  store: Store;
  tree: NoteTree;
  projectName: string;
  /** Consent, provider, key, indexing, meeting, abort. */
  checkStop(): StopReason | null;
  redact(texts: string[]): Promise<string[]>;
  /** One entry per stage that ran. */
  stages: StageStats[];
  spentUsd(): number;
  // Beyond the shared seam: what runStage needs to make a call, and a way to record a stop.
  llm: NotesLlm;
  /** The model for page runs, when it differs from `llm.model`. Nothing in the app sets it. */
  pageModel?: string;
  run: typeof runAgent;
  maxRetries?: number;
  /** Aborted when the build stops for any reason. */
  signal: AbortSignal;
  /** The reason the build stopped, once it has; no new check is made. */
  stopped(): StopReason | null;
  /** Record a stop and abort the run in flight. */
  stopWith(reason: StopReason): void;
  /** Spend that belongs to no stage (the decision-mining pass), counted in the spend shown. */
  sunkUsd: number;
  /** What the app did with the pages this build stored (see PageLosses). */
  pageLosses: PageLosses;
  /** The entries of the map the planner handed in that were left out, each with its reason (at most MAX_MAP_DROPPED). */
  mapDropped: MapDrop[];
  /** Called after every step of every stage. */
  progress?: () => void;
  /** The category of the provider failure that ended the build with `error`, for a fixed message. Never the provider's text. */
  errorCategory?: string;
  /** How long the provider asked to wait, in milliseconds, when the failure that set `errorCategory` was temporary and said so. */
  errorRetryAfterMs?: number;
  /** Time, waiting and jitter for the wait after a provider's temporary trouble. */
  clock: Clock;
  /** How many model runs of the page stage go at once, over every page and every kind of run (tracing, writing, the single run): the size of the page pool, which is lowered when it is. */
  pageRuns: Limiter;
  /** The random key of each topic page written in this build, for the account server's page count. */
  pageKeys: PageKeys;
}

/** What the context reads to decide whether the build may go on. */
export interface RunDeps {
  /** Read at the start and before every step. A different key means the key changed. Null: no key (or no model) is set. */
  llm(): NotesLlm | null;
  currentProvider(): string;
  consent(): Consent | null;
  isIndexing(): boolean;
  meetingActive(): boolean;
  /** Test seam; the real agent loop by default. */
  run?: typeof runAgent;
  /** Test seam; the full redaction by default. */
  redact?: (texts: string[]) => Promise<string[]>;
  signal?: AbortSignal;
  maxRetries?: number;
  /** Test seam; the real time and timers by default. */
  clock?: Clock;
  /** Development only: the model that writes the pages (the other runs keep the build's model). The app passes nothing. */
  pageModel?: string;
}

export interface ContextInit {
  store: Store;
  tree: NoteTree;
  projectName: string;
  /** The values read at the start of the build: later reads that differ stop it. */
  start: { llm: NotesLlm; provider: string };
  /** How many page runs may go at once at the start of the build (the size of the page pool). */
  pageConcurrency?: number;
}

/** A page run's result with the category of the failure that ended it (for `error` only): read per run, never from a field the runs share. */
export interface PageOutcome {
  result: 'written' | 'failed' | StopReason;
  category?: string;
  /** What the provider asked to wait, when the failure was temporary and said so. */
  retryAfterMs?: number;
}

export interface BuildResult {
  reason: StopReason;
  /** One short sentence for the user. It never holds note text, a title or provider text. */
  message: string;
  /** Every note stored by this build: functionality pages, the settings page and the system page. */
  written: string[];
  /** Topics whose page the model could not hand in. */
  dropped: string[];
  spentUsd: number;
  steps: number;
  /** Topics that have a page, out of the topics planned. Both 0 until a map exists. */
  pages: { written: number; planned: number };
  /** Important files a topic claims, out of all important files; null before a map exists. */
  coverage: { claimed: number; total: number } | null;
  /** One entry per stage that ran: wall-clock time, steps, tokens and estimated cost. */
  stages: StageStats[];
  /** What the check still dropped or cut from the pages this build stored, after the writer had been told once. Zeros before a page was written. */
  pageLosses: PageLosses;
  /** The entries of the map the planner handed in that were left out, each with its reason (at most 50). Empty when the planner was not called. */
  mapDropped: MapDrop[];
  /** Pieces of history the two passes left unread because of their bounds; the next build reads them. 0 when neither ran. */
  historyRemaining: number;
  /** Pieces of history left out of the passes because they keep failing (two failed tries under the same text and rules). 0 when neither ran. */
  historyLeftOut: number;
  /** The two passes' results added together (the decisions stage and the history stage); absent when neither ran. For the check scripts. */
  historyPass?: MiningResult;
  /** Milliseconds from the start of the build to the moment the project is ready: the end of the system page, or when none is written the end of the pages stage. The rest of the history comes after it. A build that stopped earlier gives its own length. */
  msUntilReady: number;
  /** Milliseconds of the whole build, the history stage included. */
  msTotal: number;
  /** What the history read held when the project became ready: records by status and pieces read by kind (the decisions stage's). Absent when the build ended before that or when no pass ran. */
  atReady?: { decisions: { total: number; byStatus: Record<string, number> }; piecesReadByKind: KindCounts };
  /** Topic pages written side by side: the value at the start of the build and at its end (lower when a rate limit halved it). */
  pageConcurrencyUsed: { start: number; end: number };
}

export interface BuildProgress {
  written: number;
  /** Notes in the plan (the system page included), or 0 before the map is in. `written` counts every stored note. */
  planned: number;
  /** The stage the build is in now. */
  stage: StageName;
  /** Topics that have a page, out of the topics planned. */
  pagesWritten: number;
  pagesPlanned: number;
  /** Important files covered by the map, out of all important files. Null before a map exists. */
  coverage: { claimed: number; total: number } | null;
  /** Set while stale pages are being rewritten: pages done and to do, and up to 10 changed paths (never note text). */
  refresh?: { done: number; total: number; files: string[] };
  steps: number;
  spentUsd: number;
  /** Set while the history is read: pieces done and in all. Numbers only. */
  reading?: { done: number; total: number };
  /** One row per stage that is expected or has started, in stage order, with counts and times. */
  rows: BuildStageRow[];
  /** True from the moment the system page is stored, or the build has reached the ready point without writing one. */
  ready: boolean;
  /** True when the provider's price is known, so `spentUsd` is a real figure. */
  priced: boolean;
  /** True when this build listed its expected stages from its first report (the notes had no final system page: a first or continued build), so times left are estimates. False for a catch-up. */
  estimated: boolean;
}

export interface NotesBuildDeps extends RunDeps {
  /** What the plan still has room for this month, or null when it is not known (no cut is made then). Only the account provider has one. */
  pageRoom?(): Promise<PlanRoom | null>;
  /** Opened by the caller, who closes it. */
  store: Store;
  projectName: string;
  onProgress?(p: BuildProgress): void;
  /** Topic pages written side by side, 1 to 4 (anything else is clamped; not a number gives PAGE_CONCURRENCY). The app passes nothing. */
  pageConcurrency?: number;
  /**
   * The local embedder, for keeping the section vectors of the notes current (null when it cannot be loaded). Absent: no vectors are
   * made. Embedding runs on this computer, costs nothing and is not a stage; it never fails the build.
   */
  embedder?(): Promise<Embedder | null>;
  /**
   * Called when a vector sync of these notes starts; the function it returns is called when that sync ends. The app uses it to mark the
   * index file as being synced, so the background sync (`warmSemantic`) does not embed the same sections at the same time. The
   * build's own sync runs whether or not another holds the index: the build must end with complete vectors.
   */
  vectorSyncGuard?(): () => void;
}
