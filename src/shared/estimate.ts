import type { ProviderId } from './providers';
import type { BuildStageRow } from './types';

/**
 * Build times, in seconds until the project is ready, from four builds with the current page writer: two API builds of the sample project
 * (4 and 5 features, 142 and 192 s) and two subscription builds of public OpenTelemetry repositories (22 and 30 features, 697 and 1,175 s).
 * A line through the four points gives about 37 s per feature, and the stage shares come from the two large builds. This is an estimate:
 * four builds are few. The card switches to the build's own pace once three pages are done.
 */
export const READY_SECONDS_PER_FEATURE = 37;

/** Seconds until the project is ready for a project of that many features (1 or more). */
export const readySeconds = (features: number): number => READY_SECONDS_PER_FEATURE * features;

/** Each stage's share of the time to ready. The history stage comes after ready and is not part of it. */
export const STAGE_SHARE = { map: 0.08, decisions: 0.2, pages: 0.67, system: 0.05 } as const;

/** The feature counts the four builds covered. Past the top, an estimate is a floor. */
export const TYPICAL_FEATURES = { min: 5, max: 30 } as const;

/** The number of builds the figures come from. */
export const MEASURED_BUILDS = 4;

/** The provider the build times and cost figures above were measured on. Wording about them is plain for this provider and says "measured on Claude" for the others. */
export const MEASURED_ON_PROVIDER: ProviderId = 'anthropic';

/** Features assumed for per-stage figures before the map has run: the middle of the measured range. */
const TYPICAL_MIDDLE_FEATURES = 17;

/** Seconds of one page run in the pages stage. */
const PAGE_RUN_SECONDS = Math.round(readySeconds(1) * STAGE_SHARE.pages);

/** The rest of the history, only when history is included: it comes after ready. */
const HISTORY_SECONDS = 200;

/** Minutes to be ready for the measured range of features, as shown on the empty Home, in the prepare sheet and in the consent text. */
export const TYPICAL_PREPARE_MINUTES = {
  min: Math.round(readySeconds(TYPICAL_FEATURES.min) / 60),
  max: Math.round(readySeconds(TYPICAL_FEATURES.max) / 60),
  n: MEASURED_BUILDS,
  featuresMin: TYPICAL_FEATURES.min,
  featuresMax: TYPICAL_FEATURES.max,
} as const;

/**
 * The settings page is written in the same pool as the functionality pages, so a count of page runs includes it as one more run.
 */
export const SETTINGS_PAGE_RUNS = 1;

/** What is known about a project at one moment. Anything missing or not a usable number is treated as unknown. */
export interface EstimateInput {
  /** Files with the code role in the index. Not used by the model; callers may still pass it. */
  codeRoleFiles?: number | null;
  /** Features (topics) the map planned, once the map is written. */
  topics?: number | null;
  /** Whether the project's history is part of the build. */
  historyIncluded?: boolean;
}

export interface StageEstimate {
  seconds: number;
  /** The figure is a floor: the project is past the measured range. */
  moreThan: boolean;
}

export interface ReadyEstimate {
  minSeconds: number;
  maxSeconds: number;
  moreThan: boolean;
}

export interface StageEstimates {
  map: StageEstimate;
  decisions: StageEstimate;
  pages: StageEstimate;
  system: StageEstimate;
  /** Null when history is not included. */
  history: StageEstimate | null;
  /** Until the system page is stored. */
  ready: ReadyEstimate;
}

const usable = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const exact = (seconds: number): StageEstimate => ({ seconds, moreThan: false });

/** Expected seconds of each stage, from what is known: the feature count once the map is written, the middle of the measured range before. */
export function estimateStages(input: EstimateInput): StageEstimates {
  const known = usable(input.topics) && input.topics >= 1 ? Math.round(input.topics) : null;
  const over = known !== null && known > TYPICAL_FEATURES.max;
  const features = known === null ? TYPICAL_MIDDLE_FEATURES : Math.min(known, TYPICAL_FEATURES.max);
  const stage = (share: number): number => Math.round(readySeconds(features) * share);
  return {
    map: exact(stage(STAGE_SHARE.map)),
    decisions: exact(stage(STAGE_SHARE.decisions)),
    pages: { seconds: stage(STAGE_SHARE.pages), moreThan: over },
    system: exact(stage(STAGE_SHARE.system)),
    history: input.historyIncluded === true ? exact(HISTORY_SECONDS) : null,
    ready:
      known === null
        ? {
            minSeconds: readySeconds(TYPICAL_FEATURES.min),
            maxSeconds: readySeconds(TYPICAL_FEATURES.max),
            moreThan: false,
          }
        : { minSeconds: readySeconds(features), maxSeconds: readySeconds(features), moreThan: over },
  };
}

/** The four build rows as waiting, for the time before the build has reported. */
export const WAITING_ROWS: ReadonlyArray<Readonly<BuildStageRow>> = Object.freeze(
  (['map', 'decisions', 'pages', 'system'] as const).map((name) =>
    Object.freeze<BuildStageRow>({ name, state: 'waiting' }),
  ),
);

const ESTIMATED = ['map', 'decisions', 'pages', 'system'];

/** Milliseconds a row still needs, and whether that is a floor. 0 for done rows and for history. */
export function stageRemaining(
  row: Readonly<BuildStageRow>,
  now: number,
  est: StageEstimates = estimateStages({}),
): { ms: number; moreThan: boolean } {
  if (row.state === 'done') return { ms: 0, moreThan: false };
  if (row.name === 'history') return { ms: 0, moreThan: false };
  const elapsed = row.state === 'running' ? Math.max(0, now - (row.startedAt ?? now)) : 0;
  const done = row.done ?? 0;
  const total = row.total;
  // A pace needs the time the stage started; without it the estimates apply.
  if (row.state === 'running' && total !== undefined && done >= 3 && row.startedAt !== undefined)
    return { ms: Math.max(0, (total - done) * (elapsed / done)), moreThan: false };
  if (row.name === 'pages' && total !== undefined && total > 0) {
    // The row's total is the number of page runs, the settings run included.
    const max = TYPICAL_FEATURES.max + SETTINGS_PAGE_RUNS;
    const seconds = PAGE_RUN_SECONDS * Math.min(total, max);
    return { ms: Math.round((seconds * 1000 * Math.max(0, total - done)) / total), moreThan: total > max };
  }
  const typical = est[row.name].seconds * 1000;
  const moreThan = est[row.name].moreThan;
  if (row.state === 'running') return { ms: Math.max(0, typical - elapsed), moreThan };
  return { ms: typical, moreThan };
}

/** Milliseconds a row still needs. See `stageRemaining`. */
export function stageRemainingMs(row: Readonly<BuildStageRow>, now: number, est?: StageEstimates): number {
  return stageRemaining(row, now, est).ms;
}

/** The sum over the rows and whether any part is a floor, or null when no row is waiting or running among map, decisions, pages, system. */
export function totalRemaining(
  rows: ReadonlyArray<Readonly<BuildStageRow>>,
  now: number,
  est?: StageEstimates,
): { ms: number; moreThan: boolean } | null {
  const open = rows.filter((r) => ESTIMATED.includes(r.name) && r.state !== 'done');
  if (open.length === 0) return null;
  const total = { ms: 0, moreThan: false };
  for (const r of open) {
    const x = stageRemaining(r, now, est);
    total.ms += x.ms;
    total.moreThan ||= x.moreThan;
  }
  return total;
}

/** The sum over the rows, or null when no row is waiting or running among map, decisions, pages, system. */
export function totalRemainingMs(
  rows: ReadonlyArray<Readonly<BuildStageRow>>,
  now: number,
  est?: StageEstimates,
): number | null {
  return totalRemaining(rows, now, est)?.ms ?? null;
}

/** 'under 1 min' below 60 000 ms, else 'about N min' with N rounded to the nearest minute. A floor reads 'more than N min', at least 1. */
export function remainingText(ms: number, moreThan = false): string {
  if (moreThan) return `more than ${Math.max(1, Math.round(ms / 60_000))} min`;
  if (ms < 60_000) return 'under 1 min';
  return `about ${Math.round(ms / 60_000)} min`;
}
