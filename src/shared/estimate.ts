import type { ProviderId } from './providers';
import type { BuildStageRow } from './types';

/**
 * The preparations timed on Claude: files gone through (code and configuration, tests not counted), and the seconds of the
 * guide's opening, of the history read and the guide's pages after it, and until the project was ready. Two small projects
 * and the operator project, so every figure drawn from them is an estimate.
 */
const MEASURED_RUNS = [
  { files: 20, map: 29, decisions: 26, pages: 81, ready: 114 },
  { files: 24, map: 25, decisions: 7, pages: 68, ready: 97 },
  { files: 444, map: 46, decisions: 83, pages: 201, ready: 552 },
] as const;

/** The files of the measured projects. Past the top, an estimate is a floor. */
const FILES = {
  min: Math.min(...MEASURED_RUNS.map((r) => r.files)),
  max: Math.max(...MEASURED_RUNS.map((r) => r.files)),
};

/** Going through one file, its sentences and vectors: only the largest project waited for its files, the others for the guide. */
const SECONDS_PER_FILE = MEASURED_RUNS[2].ready / MEASURED_RUNS[2].files;

/** Seconds of a stage for that many files: the straight line closest to the measured runs, and flat outside them. */
function stageSeconds(stage: 'map' | 'decisions' | 'pages', files: number): number {
  const mean = (of: (r: (typeof MEASURED_RUNS)[number]) => number): number =>
    MEASURED_RUNS.reduce((n, r) => n + of(r), 0) / MEASURED_RUNS.length;
  const x = mean((r) => r.files);
  const y = mean((r) => r[stage]);
  const slope = mean((r) => (r.files - x) * (r[stage] - y)) / mean((r) => (r.files - x) ** 2);
  return Math.round(y + slope * (Math.min(FILES.max, Math.max(FILES.min, files)) - x));
}

/** Seconds until a project of that many files is ready: going through the files and the guide run side by side. */
export const readySeconds = (files: number): number =>
  Math.max(stageSeconds('map', files) + stageSeconds('pages', files), Math.round(files * SECONDS_PER_FILE));

/** The provider the build times above were measured on. Wording about them is plain for this provider and says "measured on Claude" for the others. */
export const MEASURED_ON_PROVIDER: ProviderId = 'anthropic';

/** The rest of the history, only when history is included: it comes after ready. */
const HISTORY_SECONDS = 200;

/** Minutes to be ready for the measured projects, as shown on the empty Home, in the prepare sheet and in the consent text. */
export const TYPICAL_PREPARE_MINUTES = {
  min: Math.round(readySeconds(FILES.min) / 60),
  max: Math.round(readySeconds(FILES.max) / 60),
  n: MEASURED_RUNS.length,
  filesMin: FILES.min,
  filesMax: FILES.max,
} as const;

/** `9` or `5 to 9`: a measured range as a sentence writes it. */
export const rangeText = (min: number, max: number): string => (min === max ? `${min}` : `${min} to ${max}`);

/** What is known about a project at one moment. Anything missing or not a usable number is treated as unknown. */
export interface EstimateInput {
  /** The files that are gone through; before a build has counted them, the files with the code role in the index. */
  codeRoleFiles?: number | null;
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
  files: StageEstimate;
  /** Null when history is not included. */
  history: StageEstimate | null;
  /** Until the project is ready: the files and the guide run side by side, so the longer of the two. */
  ready: ReadyEstimate;
}

const usable = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const exact = (seconds: number): StageEstimate => ({ seconds, moreThan: false });

/** Expected seconds of each stage, from the files where they are counted and the measured projects before. */
export function estimateStages(input: EstimateInput): StageEstimates {
  const known = usable(input.codeRoleFiles) && input.codeRoleFiles >= 1 ? Math.round(input.codeRoleFiles) : null;
  const over = known !== null && known > FILES.max;
  const files = known ?? Math.round((FILES.min + FILES.max) / 2);
  return {
    map: exact(stageSeconds('map', files)),
    decisions: exact(stageSeconds('decisions', files)),
    pages: exact(stageSeconds('pages', files)),
    files: { seconds: Math.round(files * SECONDS_PER_FILE), moreThan: over },
    history: input.historyIncluded === true ? exact(HISTORY_SECONDS) : null,
    ready:
      known === null
        ? { minSeconds: readySeconds(FILES.min), maxSeconds: readySeconds(FILES.max), moreThan: false }
        : { minSeconds: readySeconds(files), maxSeconds: readySeconds(files), moreThan: over },
  };
}

/** The four build rows as waiting, for the time before the build has reported. */
export const WAITING_ROWS: ReadonlyArray<Readonly<BuildStageRow>> = Object.freeze(
  (['map', 'decisions', 'pages', 'files'] as const).map((name) =>
    Object.freeze<BuildStageRow>({ name, state: 'waiting' }),
  ),
);

type Estimated = 'map' | 'decisions' | 'pages' | 'files';
const ESTIMATED: ReadonlyArray<BuildStageRow['name']> = ['map', 'decisions', 'pages', 'files'];
const isEstimated = (name: BuildStageRow['name']): name is Estimated => ESTIMATED.includes(name);

/** Milliseconds a row still needs, and whether that is a floor. 0 for done rows and for history. */
export function stageRemaining(
  row: Readonly<BuildStageRow>,
  now: number,
  est: StageEstimates = estimateStages({}),
): { ms: number; moreThan: boolean } {
  if (row.state === 'done' || !isEstimated(row.name)) return { ms: 0, moreThan: false };
  const elapsed = row.state === 'running' ? Math.max(0, now - (row.startedAt ?? now)) : 0;
  const done = row.done ?? 0;
  const total = row.total;
  // A pace needs the time the stage started; without it the estimates apply.
  // The calls that write the parts run side by side, so their time does not grow with their number, and they have no pace.
  if (row.name === 'pages' && total !== undefined)
    return {
      ms: total > 0 ? Math.round((est.pages.seconds * 1000 * Math.max(0, total - done)) / total) : 0,
      moreThan: false,
    };
  // The batches of files are read side by side: the first come in together, and late, so their pace means something only
  // once a fifth of the files are in. From there it takes over from the estimate bit by bit, fully with the last file: a
  // jump from one to the other would add time that was never announced. It is paced up to the last file that came in, so
  // that waiting adds nothing.
  if (row.name === 'files' && row.state === 'running' && total !== undefined && row.startedAt !== undefined) {
    if (done >= Math.max(3, total / 5)) {
      const left = Math.max(0, total - done);
      const paced = (left * Math.max(0, (row.countedAt ?? now) - row.startedAt)) / done;
      const expected = left * SECONDS_PER_FILE * 1000;
      const weight = Math.max(0, Math.min(1, (done / total - 0.2) / 0.8));
      return { ms: expected + weight * (paced - expected), moreThan: false };
    }
  } else if (row.state === 'running' && total !== undefined && done >= 3 && row.startedAt !== undefined)
    return { ms: Math.max(0, (total - done) * (elapsed / done)), moreThan: false };
  if (row.name === 'files' && total !== undefined)
    return {
      ms: Math.round(Math.max(0, total - done) * SECONDS_PER_FILE * 1000),
      moreThan: total > FILES.max && done < total,
    };
  const typical = est[row.name].seconds * 1000;
  const moreThan = est[row.name].moreThan;
  if (row.state === 'running') return { ms: Math.max(0, typical - elapsed), moreThan };
  return { ms: typical, moreThan };
}

/** Milliseconds a row still needs. See `stageRemaining`. */
export function stageRemainingMs(row: Readonly<BuildStageRow>, now: number, est?: StageEstimates): number {
  return stageRemaining(row, now, est).ms;
}

/**
 * The time left and whether it is a floor, or null when no row is waiting or running among map, decisions, pages, files. The
 * files are gone through beside the rest, and the pages are written beside the history read, after the map: the longest way
 * counts, not the sum.
 */
export function totalRemaining(
  rows: ReadonlyArray<Readonly<BuildStageRow>>,
  now: number,
  est?: StageEstimates,
): { ms: number; moreThan: boolean } | null {
  const open = rows.filter((r) => isEstimated(r.name) && r.state !== 'done');
  if (open.length === 0) return null;
  const left = new Map(open.map((r) => [r.name, stageRemaining(r, now, est)] as const));
  const ms = (name: Estimated): number => left.get(name)?.ms ?? 0;
  return {
    ms: Math.max(ms('files'), ms('map') + Math.max(ms('decisions'), ms('pages'))),
    moreThan: [...left.values()].some((x) => x.moreThan),
  };
}

/** The time left, or null when no row is waiting or running among map, decisions, pages, files. */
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
