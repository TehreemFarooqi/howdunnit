import { describe, expect, it } from 'vitest';
import {
  TYPICAL_PREPARE_MINUTES,
  WAITING_ROWS,
  estimateStages,
  rangeText,
  readySeconds,
  remainingText,
  stageRemaining,
  stageRemainingMs,
  totalRemainingMs,
} from '../../src/shared/estimate';
import type { BuildStageRow } from '../../src/shared/types';

const NOW = 1_000_000;
const { filesMin, filesMax } = TYPICAL_PREPARE_MINUTES;
/** What a stage is estimated to take before anything is known of it. */
const typical = (name: BuildStageRow['name']): number => stageRemainingMs({ name, state: 'waiting' }, NOW);

// The calibration constants are measurements and change with new measurements; these tests check that the estimate follows
// from them consistently and stays accurate against the preparations that were timed.

describe('the build-time model', () => {
  it('is within 20 percent of the preparations that were timed', () => {
    for (const [files, s] of [
      [20, 114],
      [24, 97],
      [444, 552],
    ] as const)
      expect(Math.abs(readySeconds(files) - s) / s, `${files} files`).toBeLessThanOrEqual(0.2);
  });
  it('tells a small project on the card what the small projects took', () => {
    const est = estimateStages({ codeRoleFiles: 22, historyIncluded: true });
    const left = totalRemainingMs(WAITING_ROWS, NOW, est) ?? 0;
    expect(left / 1000).toBeGreaterThan(80);
    expect(left / 1000).toBeLessThan(135);
  });
  it('grows with the files once they take longer than the guide, and never falls below it', () => {
    expect(readySeconds(1)).toBe(readySeconds(20));
    expect(readySeconds(1)).toBeGreaterThan(0);
    expect(readySeconds(2000)).toBeGreaterThan(readySeconds(1000));
  });
  it('the minutes shown on every screen are the model at the ends of the measured files', () => {
    expect(TYPICAL_PREPARE_MINUTES.min).toBe(Math.round(readySeconds(filesMin) / 60));
    expect(TYPICAL_PREPARE_MINUTES.max).toBe(Math.round(readySeconds(filesMax) / 60));
    expect(filesMin).toBeLessThanOrEqual(filesMax);
  });
  it('writes a range of one value as that value', () => {
    expect(rangeText(9, 9)).toBe('9');
    expect(rangeText(5, 9)).toBe('5 to 9');
  });
  it('the ready time of counted files is one figure, and the longer of the files and the guide', () => {
    const e = estimateStages({ codeRoleFiles: filesMax });
    expect(e.ready).toEqual({
      minSeconds: readySeconds(filesMax),
      maxSeconds: readySeconds(filesMax),
      moreThan: false,
    });
    const small = estimateStages({ codeRoleFiles: 10 });
    expect(small.ready.minSeconds).toBe(small.map.seconds + small.pages.seconds);
  });
});

describe('WAITING_ROWS', () => {
  it('are the four build stages, all waiting', () => {
    expect([...WAITING_ROWS.map((r) => r.name)].sort()).toEqual(['decisions', 'files', 'map', 'pages']);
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
    expect(stageRemainingMs({ name: 'map', state: 'running', done: 10, total: 150 }, NOW)).toBe(typical('map'));
    // The parts are written side by side: a quarter of them done leaves three quarters of the time.
    const all = stageRemainingMs({ name: 'pages', state: 'waiting', total: 20 }, NOW);
    expect(stageRemainingMs({ name: 'pages', state: 'running', done: 5, total: 20 }, NOW)).toBe(all * 0.75);
  });
  it('is 0 when the count is past the total or the total is 0 and 3 are done', () => {
    expect(stageRemainingMs({ name: 'files', state: 'running', startedAt: NOW - 60_000, done: 5, total: 4 }, NOW)).toBe(
      0,
    );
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
  it('takes no pace from the parts, which come in several at once', () => {
    const row: BuildStageRow = { name: 'pages', state: 'running', startedAt: NOW - 600_000, done: 3, total: 13 };
    const all = stageRemainingMs({ name: 'pages', state: 'waiting', total: 13 }, NOW);
    expect(stageRemainingMs(row, NOW)).toBeCloseTo((all * 10) / 13, -1);
  });
  it('takes the pace of the files only once a fifth are in, and then more of it the more are in', () => {
    const files = (done: number, seconds: number): number =>
      stageRemainingMs(
        { name: 'files', state: 'running', startedAt: NOW - seconds * 1000, countedAt: NOW, done, total: 1000 },
        NOW,
      );
    const expected = (done: number): number =>
      stageRemainingMs({ name: 'files', state: 'waiting', total: 1000 - done }, NOW);
    // Ten seconds a file, far slower than measured: not believed yet with a tenth in, and not all at once at a fifth.
    expect(files(100, 1000)).toBe(expected(100));
    expect(files(200, 2000)).toBeCloseTo(expected(200), -1);
    expect(files(600, 6000)).toBeGreaterThan(expected(600));
    expect(files(600, 6000)).toBeLessThan(400 * 10_000);
    expect(files(999, 9990)).toBeCloseTo(10_000, -3);
  });
  it('adds nothing to the time left of the files while none comes in', () => {
    const at = (now: number): number =>
      stageRemainingMs(
        { name: 'files', state: 'running', startedAt: NOW - 100_000, countedAt: NOW, done: 50, total: 100 },
        now,
      );
    expect(at(NOW + 60_000)).toBe(at(NOW));
  });
  it('takes the same time for the parts whatever their number, and less as they come in', () => {
    const waiting = stageRemainingMs({ name: 'pages', state: 'waiting', total: 20 }, NOW);
    expect(waiting).toBe(stageRemainingMs({ name: 'pages', state: 'waiting', total: 6 }, NOW));
    expect(
      stageRemainingMs({ name: 'pages', state: 'running', startedAt: NOW - 5000, done: 2, total: 20 }, NOW),
    ).toBeCloseTo((waiting * 18) / 20, -1);
  });
  it('takes the time of the files from their number', () => {
    const some = stageRemainingMs({ name: 'files', state: 'waiting', total: 100 }, NOW);
    expect(stageRemainingMs({ name: 'files', state: 'waiting', total: 400 }, NOW)).toBeCloseTo(4 * some, -1);
    expect(stageRemainingMs({ name: 'files', state: 'running', done: 100, total: 100 }, NOW)).toBe(0);
  });
  it('uses typical minus elapsed for other running rows, never below 0', () => {
    expect(stageRemainingMs({ name: 'map', state: 'running', startedAt: NOW - 30_000 }, NOW)).toBe(
      typical('map') - 30_000,
    );
    expect(stageRemainingMs({ name: 'map', state: 'running', startedAt: NOW - 300_000 }, NOW)).toBe(0);
  });
  it('never counts a start in the future as more than the typical time', () => {
    expect(stageRemainingMs({ name: 'map', state: 'running', startedAt: NOW + 10_000 }, NOW)).toBe(typical('map'));
  });
  it('gives each waiting row a positive typical time', () => {
    for (const n of ['map', 'pages', 'files'] as const) expect(typical(n), n).toBeGreaterThan(0);
  });
});

describe('totalRemainingMs', () => {
  const waiting = (name: BuildStageRow['name']): BuildStageRow => ({ name, state: 'waiting' });
  it('is the longest way through: the files, or the map and then the pages', () => {
    expect(totalRemainingMs(WAITING_ROWS, NOW)).toBe(Math.max(typical('files'), typical('map') + typical('pages')));
    const many: BuildStageRow[] = [waiting('map'), waiting('pages'), { name: 'files', state: 'waiting', total: 5000 }];
    expect(totalRemainingMs(many, NOW)).toBe(stageRemainingMs(many[2], NOW));
    const few: BuildStageRow[] = [waiting('map'), waiting('pages'), { name: 'files', state: 'waiting', total: 5 }];
    expect(totalRemainingMs(few, NOW)).toBe(typical('map') + typical('pages'));
  });
  it('is null when all four are done', () => {
    const rows: BuildStageRow[] = (['map', 'decisions', 'pages', 'files'] as const).map((name) => ({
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

describe('the time until ready', () => {
  it('leaves out the history, which goes on after ready', () => {
    const pages: BuildStageRow = { name: 'pages', state: 'running', startedAt: NOW - 60_000, done: 9, total: 10 };
    const files: BuildStageRow = { name: 'files', state: 'running', done: 99, total: 100 };
    const history: BuildStageRow = {
      name: 'decisions',
      state: 'running',
      startedAt: NOW - 60_000,
      done: 40,
      total: 700,
    };
    const map: BuildStageRow = { name: 'map', state: 'done', ms: 40_000 };
    const without = totalRemainingMs([map, pages, files], NOW);
    expect(without).not.toBeNull();
    expect(totalRemainingMs([map, history, pages, files], NOW)).toBe(without);
    expect(totalRemainingMs([map, history], NOW)).toBeNull();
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
  it('takes the time of the files from the files of code, and the measured projects before they are counted', () => {
    expect(estimateStages({ codeRoleFiles: filesMax }).files.seconds).toBeGreaterThan(
      estimateStages({ codeRoleFiles: 40 }).files.seconds,
    );
    expect(estimateStages({}).files.moreThan).toBe(false);
    expect(estimateStages({}).ready).toEqual({
      minSeconds: readySeconds(filesMin),
      maxSeconds: readySeconds(filesMax),
      moreThan: false,
    });
  });
  it('past the measured files says that what the files take at the measured pace is a floor', () => {
    const top = estimateStages({ codeRoleFiles: filesMax });
    const over = estimateStages({ codeRoleFiles: filesMax * 10 });
    expect(top.files.moreThan).toBe(false);
    expect(over.files.moreThan).toBe(true);
    expect(over.files.seconds).toBeCloseTo(10 * top.files.seconds, -2);
    expect(over.ready).toEqual({ minSeconds: over.files.seconds, maxSeconds: over.files.seconds, moreThan: true });
    // The row that has counted them says the same, so nothing goes up when it starts.
    const row = stageRemaining({ name: 'files', state: 'running', done: 0, total: filesMax * 10 }, NOW);
    expect(row.moreThan).toBe(true);
    expect(row.ms).toBeCloseTo(over.files.seconds * 1000, -4);
  });
  it('an unknown or empty file count falls back to the measured figures', () => {
    for (const codeRoleFiles of [undefined, null, 0, Number.NaN, -1])
      expect(estimateStages({ codeRoleFiles }), String(codeRoleFiles)).toEqual(estimateStages({}));
  });
  it('the rest of the history has a time only when history is included', () => {
    expect(estimateStages({}).history).toBeNull();
    expect(estimateStages({ historyIncluded: false }).history).toBeNull();
    expect(estimateStages({ historyIncluded: true }).history?.seconds).toBeGreaterThan(0);
  });
});

describe('stageRemaining and remainingText: more than', () => {
  it('flags a files row of a project past the measured files before it has counted them', () => {
    const est = estimateStages({ codeRoleFiles: filesMax * 10 });
    expect(stageRemaining({ name: 'files', state: 'waiting' }, NOW, est).moreThan).toBe(true);
  });
  it('does not flag a row that runs on its measured pace', () => {
    expect(
      stageRemaining({ name: 'files', state: 'running', startedAt: NOW - 30_000, done: 1600, total: 8000 }, NOW)
        .moreThan,
    ).toBe(false);
  });
  it('says more than N min', () => {
    expect(remainingText(434_000, true)).toBe('more than 7 min');
    expect(remainingText(30_000, true)).toBe('more than 1 min');
    expect(remainingText(434_000)).toBe('about 7 min');
  });
});
