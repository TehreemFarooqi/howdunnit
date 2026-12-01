import { describe, expect, it } from 'vitest';
import {
  READY_SECONDS_PER_FEATURE,
  SETTINGS_PAGE_RUNS,
  STAGE_SHARE,
  TYPICAL_FEATURES,
  TYPICAL_PREPARE_MINUTES,
  WAITING_ROWS,
  estimateStages,
  readySeconds,
  remainingText,
  stageRemaining,
  stageRemainingMs,
  totalRemainingMs,
} from '../../src/shared/estimate';
import type { BuildStageRow } from '../../src/shared/types';

const NOW = 1_000_000;
/** What a stage is estimated to take before anything is known of it. */
const typical = (name: BuildStageRow['name']): number => stageRemainingMs({ name, state: 'waiting' }, NOW);

// The calibration constants (seconds a feature, the shares of the stages) are measurements and change with new measurements;
// these tests check that the estimate follows from them consistently and stays accurate against the builds that were timed.

describe('the build-time model', () => {
  it('has stage shares that sum to one', () => {
    expect(Object.values(STAGE_SHARE).reduce((x, y) => x + y, 0)).toBeCloseTo(1, 10);
  });
  it('is within 20 percent of the four measured builds', () => {
    for (const [features, s] of [
      [4, 142],
      [5, 192],
      [22, 697],
      [30, 1175],
    ] as const) {
      expect(Math.abs(readySeconds(features) - s) / s, `${features} features`).toBeLessThanOrEqual(0.2);
    }
  });
  it('grows with the number of features and is linear in it', () => {
    let last = 0;
    for (const n of [1, 2, 5, 12, 30]) {
      const s = readySeconds(n);
      expect(s).toBeGreaterThan(last);
      last = s;
    }
    expect(readySeconds(10)).toBe(2 * readySeconds(5));
    expect(readySeconds(5)).toBe(5 * READY_SECONDS_PER_FEATURE);
  });
  it('the minutes shown on every screen are the model at the ends of the typical range', () => {
    expect(TYPICAL_PREPARE_MINUTES.min).toBe(Math.round(readySeconds(TYPICAL_FEATURES.min) / 60));
    expect(TYPICAL_PREPARE_MINUTES.max).toBe(Math.round(readySeconds(TYPICAL_FEATURES.max) / 60));
    expect(TYPICAL_PREPARE_MINUTES).toMatchObject({
      featuresMin: TYPICAL_FEATURES.min,
      featuresMax: TYPICAL_FEATURES.max,
    });
    expect(TYPICAL_PREPARE_MINUTES.min).toBeLessThan(TYPICAL_PREPARE_MINUTES.max);
  });
  it('the stage estimates of a known feature count sum to the ready time within rounding', () => {
    for (const topics of [1, 4, 5, 12, 22, 30]) {
      const e = estimateStages({ topics });
      const sum = e.map.seconds + e.decisions.seconds + e.pages.seconds + e.system.seconds;
      expect(Math.abs(sum - readySeconds(topics)), `${topics} features`).toBeLessThanOrEqual(2);
      expect(e.ready.minSeconds).toBe(readySeconds(topics));
    }
  });
});

describe('WAITING_ROWS', () => {
  it('are the four build stages, all waiting', () => {
    expect([...WAITING_ROWS.map((r) => r.name)].sort()).toEqual(['decisions', 'map', 'pages', 'system']);
    expect(WAITING_ROWS.every((r) => r.state === 'waiting')).toBe(true);
  });
  it('are read-only: frozen, and so is each row', () => {
    expect(Object.isFrozen(WAITING_ROWS)).toBe(true);
    for (const r of WAITING_ROWS) expect(Object.isFrozen(r)).toBe(true);
    expect(() => (WAITING_ROWS as BuildStageRow[]).push({ name: 'map', state: 'waiting' })).toThrow();
    expect(() => ((WAITING_ROWS[0] as BuildStageRow).state = 'running')).toThrow();
  });
});

describe('stageRemainingMs', () => {
  it('uses the typical time, not a pace of zero, for a running row with a count and no start time', () => {
    expect(stageRemainingMs({ name: 'decisions', state: 'running', done: 10, total: 150 }, NOW)).toBe(
      typical('decisions'),
    );
    // A page run takes the same time whatever the count: three quarters of 20 runs are left.
    const all = stageRemainingMs({ name: 'pages', state: 'waiting', total: 20 }, NOW);
    expect(stageRemainingMs({ name: 'pages', state: 'running', done: 5, total: 20 }, NOW)).toBe(all * 0.75);
  });
  it('is 0 when the count is past the total or the total is 0 and 3 are done', () => {
    expect(
      stageRemainingMs({ name: 'decisions', state: 'running', startedAt: NOW - 60_000, done: 5, total: 4 }, NOW),
    ).toBe(0);
    expect(stageRemainingMs({ name: 'pages', state: 'running', startedAt: NOW - 60_000, done: 3, total: 0 }, NOW)).toBe(
      0,
    );
  });
  it('is 0 for done rows', () => {
    expect(stageRemainingMs({ name: 'map', state: 'done', ms: 50_000 }, NOW)).toBe(0);
  });
  it('is 0 for history in any state', () => {
    expect(stageRemainingMs({ name: 'history', state: 'waiting' }, NOW)).toBe(0);
  });
  it('uses the pace of a running row with 3 or more done', () => {
    // 64 done in 128 s is 2 s each, with 86 left.
    const row: BuildStageRow = { name: 'decisions', state: 'running', startedAt: NOW - 128_000, done: 64, total: 150 };
    expect(stageRemainingMs(row, NOW)).toBe(86 * 2000);
  });
  it('uses the pace for pages too once 3 are done', () => {
    // 3 done in 30 s is 10 s each, with 10 left.
    const row: BuildStageRow = { name: 'pages', state: 'running', startedAt: NOW - 30_000, done: 3, total: 13 };
    expect(stageRemainingMs(row, NOW)).toBe(100_000);
  });
  it('uses the topic formula for pages with fewer than 3 done, waiting or running', () => {
    const waiting = stageRemainingMs({ name: 'pages', state: 'waiting', total: 20 }, NOW);
    expect(waiting).toBe(stageRemainingMs({ name: 'pages', state: 'waiting', total: 10 }, NOW) * 2);
    expect(
      stageRemainingMs({ name: 'pages', state: 'running', startedAt: NOW - 5000, done: 2, total: 20 }, NOW),
    ).toBeCloseTo((waiting * 18) / 20, 6);
  });
  it('uses typical minus elapsed for other running rows, never below 0', () => {
    expect(stageRemainingMs({ name: 'map', state: 'running', startedAt: NOW - 30_000 }, NOW)).toBe(
      typical('map') - 30_000,
    );
    expect(stageRemainingMs({ name: 'map', state: 'running', startedAt: NOW - 300_000 }, NOW)).toBe(0);
  });
  it('treats a decisions row with fewer than 3 done as a plain running row', () => {
    expect(
      stageRemainingMs({ name: 'decisions', state: 'running', startedAt: NOW - 41_000, done: 2, total: 150 }, NOW),
    ).toBe(typical('decisions') - 41_000);
  });
  it('never counts a start in the future as more than the typical time', () => {
    expect(stageRemainingMs({ name: 'map', state: 'running', startedAt: NOW + 10_000 }, NOW)).toBe(typical('map'));
  });
  it('gives each other waiting row a positive typical time, and together they match the middle of the measured range', () => {
    const names = ['map', 'decisions', 'pages', 'system'] as const;
    for (const n of names) expect(typical(n), n).toBeGreaterThan(0);
    const sum = names.reduce((t, n) => t + typical(n), 0) / 1000;
    const { minSeconds, maxSeconds } = estimateStages({}).ready;
    expect(sum).toBeGreaterThan(minSeconds);
    expect(sum).toBeLessThan(maxSeconds as number);
  });
});

describe('totalRemainingMs', () => {
  it('is the sum of the rows', () => {
    expect(totalRemainingMs(WAITING_ROWS, NOW)).toBe(WAITING_ROWS.reduce((t, r) => t + stageRemainingMs(r, NOW), 0));
    const rows: BuildStageRow[] = [
      { name: 'map', state: 'done', ms: 50_000 },
      { name: 'decisions', state: 'running', startedAt: NOW - 128_000, done: 64, total: 150 },
      { name: 'pages', state: 'waiting', total: 31 },
      { name: 'system', state: 'waiting' },
    ];
    expect(totalRemainingMs(rows, NOW)).toBe(rows.reduce((t, r) => t + stageRemainingMs(r, NOW), 0));
    expect(totalRemainingMs(rows, NOW)).toBeGreaterThan(86 * 2000);
  });
  it('is null when all four are done', () => {
    const rows: BuildStageRow[] = (['map', 'decisions', 'pages', 'system'] as const).map((name) => ({
      name,
      state: 'done',
      ms: 1,
    }));
    expect(totalRemainingMs(rows, NOW)).toBeNull();
  });
  it('is null when the list holds only history', () => {
    expect(totalRemainingMs([{ name: 'history', state: 'waiting' }], NOW)).toBeNull();
    expect(totalRemainingMs([], NOW)).toBeNull();
  });
});

describe('remainingText', () => {
  it('rounds to the nearest minute at the half-minute edge', () => {
    expect(remainingText(89_999)).toBe('about 1 min');
    expect(remainingText(90_000)).toBe('about 2 min');
  });
  it('rounds to minutes', () => {
    expect(remainingText(59_999)).toBe('under 1 min');
    expect(remainingText(60_000)).toBe('about 1 min');
    expect(remainingText(690_000)).toBe('about 12 min');
  });
});

describe('estimateStages: values', () => {
  it('uses the feature count once the map is made, and the middle of the range before it', () => {
    const before = estimateStages({});
    expect(estimateStages({ topics: 30 }).pages.seconds).toBeGreaterThan(estimateStages({ topics: 4 }).pages.seconds);
    expect(estimateStages({ topics: 30 }).ready).toEqual({
      minSeconds: readySeconds(30),
      maxSeconds: readySeconds(30),
      moreThan: false,
    });
    expect(before.pages.moreThan).toBe(false);
    const middle = Math.floor((TYPICAL_FEATURES.min + TYPICAL_FEATURES.max) / 2);
    expect(before.pages.seconds).toBe(estimateStages({ topics: middle }).pages.seconds);
  });
  it('grows with the feature count in every stage, never shrinking', () => {
    for (const stage of ['map', 'decisions', 'pages', 'system'] as const) {
      let last = 0;
      for (const topics of [1, 4, 10, 20, 30]) {
        const s = estimateStages({ topics })[stage].seconds;
        expect(s, `${stage} at ${topics}`).toBeGreaterThanOrEqual(last);
        last = s;
      }
    }
  });
  it('ignores the code-role file count', () => {
    expect(estimateStages({ codeRoleFiles: 10_000 })).toEqual(estimateStages({}));
  });
  it('counts the settings page as one more run of the pages row', () => {
    expect(SETTINGS_PAGE_RUNS).toBeGreaterThanOrEqual(1);
    expect(stageRemainingMs({ name: 'pages', state: 'waiting', total: 5 + SETTINGS_PAGE_RUNS }, NOW)).toBeGreaterThan(
      stageRemainingMs({ name: 'pages', state: 'waiting', total: 5 }, NOW),
    );
  });
  it('one feature is a positive time', () => {
    expect(estimateStages({ topics: 1 }).pages.seconds).toBeGreaterThan(0);
  });
  it('30 features is inside the measured range and 80 features holds the 30-feature value as a lower bound', () => {
    expect(estimateStages({ topics: TYPICAL_FEATURES.max }).pages.moreThan).toBe(false);
    expect(estimateStages({ topics: 80 }).pages).toEqual({
      seconds: estimateStages({ topics: TYPICAL_FEATURES.max }).pages.seconds,
      moreThan: true,
    });
    expect(estimateStages({ topics: 80 }).ready).toEqual({
      ...estimateStages({ topics: TYPICAL_FEATURES.max }).ready,
      moreThan: true,
    });
  });
  it('an unknown or empty topic count falls back to the typical figure', () => {
    for (const topics of [undefined, null, 0, Number.NaN, -1])
      expect(estimateStages({ topics }).pages, String(topics)).toEqual(estimateStages({}).pages);
  });
  it('ready is the measured range until the feature count is known, and one figure after', () => {
    expect(estimateStages({}).ready).toEqual({
      minSeconds: readySeconds(TYPICAL_FEATURES.min),
      maxSeconds: readySeconds(TYPICAL_FEATURES.max),
      moreThan: false,
    });
    const known = estimateStages({ topics: 13 }).ready;
    expect(known.minSeconds).toBe(known.maxSeconds);
  });
  it('the rest of the history has a time only when history is included', () => {
    expect(estimateStages({}).history).toBeNull();
    expect(estimateStages({ historyIncluded: false }).history).toBeNull();
    expect(estimateStages({ historyIncluded: true }).history?.seconds).toBeGreaterThan(0);
  });
});

describe('stageRemaining and remainingText: more than', () => {
  it('flags a pages row past the measured range', () => {
    expect(stageRemaining({ name: 'pages', state: 'waiting', total: 80 }, NOW).moreThan).toBe(true);
    expect(stageRemaining({ name: 'pages', state: 'waiting', total: 20 }, NOW).moreThan).toBe(false);
    // Past the range the time is held at the end of the range.
    expect(stageRemaining({ name: 'pages', state: 'waiting', total: 80 }, NOW).ms).toBeGreaterThan(
      stageRemaining({ name: 'pages', state: 'waiting', total: 20 }, NOW).ms,
    );
  });
  it('does not flag a row that runs on its measured pace', () => {
    expect(
      stageRemaining({ name: 'pages', state: 'running', startedAt: NOW - 30_000, done: 3, total: 80 }, NOW).moreThan,
    ).toBe(false);
  });
  it('says more than N min', () => {
    expect(remainingText(434_000, true)).toBe('more than 7 min');
    expect(remainingText(30_000, true)).toBe('more than 1 min');
    expect(remainingText(434_000)).toBe('about 7 min');
  });
});
