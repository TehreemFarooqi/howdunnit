import { describe, expect, it } from 'vitest';
import { backgroundLine, progressView } from '../../../../src/renderer/app/home/progress-rows';
import {
  SETTINGS_PAGE_RUNS,
  TYPICAL_FEATURES,
  TYPICAL_PREPARE_MINUTES,
  estimateStages,
  remainingText,
  stageRemainingMs,
} from '../../../../src/shared/estimate';
import type {
  BuildStageRow,
  CoverageSummary,
  IndexProgress,
  NotesStatus,
  ProjectInfo,
} from '../../../../src/shared/types';
import { homeProject, notesStatus } from '../../../helpers/home-fixtures';

const NOW = 1_000_000_000_000;

const summary = { codeFiles: 412, tookMs: 36_000 } as unknown as CoverageSummary;

const project = (over: Partial<ProjectInfo> = {}): ProjectInfo => homeProject({ summary, ...over });

type Progress = NonNullable<NotesStatus['progress']>;

const progress = (over: Partial<Progress> = {}): Progress => ({
  written: 0,
  planned: 0,
  steps: 0,
  spentUsd: 1.2,
  priced: true,
  estimated: true,
  ...over,
});

const status = (over: Partial<NotesStatus> = {}): NotesStatus =>
  notesStatus({ running: true, progress: progress(), notes: [], ...over });

/** The estimates of the four build stages before anything is known of them, as the card shows them. */
const typicalEstimates = (): string[] => {
  const typical = estimateStages({});
  return [typical.map, typical.decisions, typical.pages, typical.system].map((e) => remainingText(e.seconds * 1000));
};
/** The most features the estimate covers, and the page runs of such a project. */
const MOST_FEATURES = TYPICAL_FEATURES.max;
const MOST_PAGE_RUNS = MOST_FEATURES + SETTINGS_PAGE_RUNS;
/** The range every screen gives before the features are known. */
const TYPICAL_RANGE_LEFT = `About ${TYPICAL_PREPARE_MINUTES.min} to ${TYPICAL_PREPARE_MINUTES.max} min left`;
/** The time left for these rows and this clock: the sum of what each row still needs, at the estimates of `features` features. */
const sumOfRows = (rows: BuildStageRow[], features: number): string => {
  const est = estimateStages({ topics: features });
  const ms = rows.reduce((n, r) => n + stageRemainingMs(r, NOW, est), 0);
  return `About ${Math.round(ms / 60_000)} min left`;
};

const done = (name: BuildStageRow['name'], ms: number, extra: Partial<BuildStageRow> = {}): BuildStageRow => ({
  name,
  state: 'done',
  ms,
  ...extra,
});
const waiting = (name: BuildStageRow['name'], extra: Partial<BuildStageRow> = {}): BuildStageRow => ({
  name,
  state: 'waiting',
  ...extra,
});
const running = (
  name: BuildStageRow['name'],
  startedAt: number,
  extra: Partial<BuildStageRow> = {},
): BuildStageRow => ({ name, state: 'running', startedAt, ...extra });

const reading: IndexProgress = { projectId: 'p1', phase: 'code', done: 12, total: 40 };

describe('progressView: reading the folder', () => {
  it('a code-only read shows one running row, no estimate, no note and no cost line', () => {
    const v = progressView(project({ indexing: true, summary: null }), null, reading, NOW)!;
    expect(v.rows).toHaveLength(1);
    expect(v.rows[0]).toMatchObject({ key: 'index', state: 'running', time: '', estimate: '' });
    expect(v.rows[0].detail).toMatch(/\b12\b.*\b40\b/);
    expect(v.left).toBeNull();
    expect(v.cost).toBeNull();
    expect(v.note).toBe(false);
  });

  it('shows a running read row before the first report', () => {
    expect(progressView(project({ indexing: true, summary: null }), null, null, NOW)!.rows[0]).toMatchObject({
      key: 'index',
      state: 'running',
    });
  });

  it('a first prepare shows five rows, one running and four waiting, only when a build follows', () => {
    const v = progressView(project({ indexing: true, summary: null }), null, { ...reading, thenBuild: true }, NOW)!;
    expect(v.rows.map((r) => [r.key, r.state])).toEqual([
      ['index', 'running'],
      ['map', 'waiting'],
      ['decisions', 'waiting'],
      ['pages', 'waiting'],
      ['system', 'waiting'],
    ]);
    expect(v.note).toBe(true);
    // The features are not known yet: the range of the empty Home and the sheet, and each row at its typical estimate.
    expect(v.left).toBe(TYPICAL_RANGE_LEFT);
    expect(v.rows.slice(1).map((r) => r.estimate)).toEqual([...typicalEstimates()]);
  });

  it('a read after an earlier read of the same project does not show the old file count on the running row', () => {
    const v = progressView(project({ indexing: true }), null, { ...reading, thenBuild: true }, NOW)!;
    expect(v.rows[0]).toMatchObject({ state: 'running', time: '' });
    expect(v.rows[0].detail).toMatch(/\b12\b.*\b40\b/);
  });
});

describe('progressView: preparing', () => {
  it('draws the rows main reported, in order, with the right state, time and detail', () => {
    const rows: BuildStageRow[] = [
      done('map', 125_000, { topics: 31 }),
      running('decisions', NOW - 128_000, { done: 64, total: 150 }),
      waiting('pages', { total: 20 }),
      waiting('system'),
    ];
    const v = progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!;
    // The decisions row runs at its own pace (64 done in 128 s, 86 left); the waiting rows follow the estimate for 20 features.
    const est = estimateStages({ topics: 20 });
    expect(v.rows.map((r) => [r.key, r.state, r.time, r.estimate])).toEqual([
      ['index', 'done', '', ''],
      ['map', 'done', '2 min 5 s', ''],
      ['decisions', 'running', '', 'about 3 min'],
      ['pages', 'waiting', '', remainingText(stageRemainingMs(rows[2], NOW, est))],
      ['system', 'waiting', '', remainingText(est.system.seconds * 1000)],
    ]);
    expect(v.rows[0].detail).toContain('412');
    expect(v.rows[1].detail).toContain('31');
    expect(v.rows[2].detail).toContain('64 of 150');
    expect(v.rows[3].detail).toContain('20');
    expect(v.rows[4].detail).toBe('');
    expect(v.note).toBe(true);
  });

  it('the total is the sum of what each row still needs', () => {
    // A row with three or more done runs at its own pace; a waiting row follows the estimate for the features the pages row counts.
    const running_: BuildStageRow[] = [
      done('map', 50_000),
      running('decisions', NOW - 128_000, { done: 64, total: 150 }),
      waiting('pages', { total: MOST_PAGE_RUNS }),
      waiting('system'),
    ];
    const short: BuildStageRow[] = [
      done('map', 50_000),
      done('decisions', 140_000, { total: 150 }),
      running('pages', NOW - 300_000, { done: 6, total: MOST_PAGE_RUNS }),
      waiting('system'),
    ];
    const twelve: BuildStageRow[] = [
      waiting('map'),
      waiting('decisions'),
      running('pages', NOW - 150_000, { done: 3, total: 12 }),
      waiting('system'),
    ];
    for (const [rows, features] of [
      [running_, MOST_FEATURES],
      [short, MOST_FEATURES],
      [twelve, 12],
    ] as const) {
      const v = progressView(project(), status({ progress: progress({ rows: [...rows] }) }), null, NOW)!;
      expect(v.left).toBe(sumOfRows([...rows], features));
    }
  });

  it('shows a longer time left for a build with more features still to write', () => {
    const left = (total: number): number => {
      const rows: BuildStageRow[] = [
        done('map', 1),
        done('decisions', 1),
        waiting('pages', { total }),
        waiting('system'),
      ];
      const text = progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!.left!;
      return Number(/\d+/.exec(text)![0]);
    };
    expect(left(8)).toBeLessThan(left(24));
  });

  it('says Under 1 min left when little remains, and a row that runs long never goes below zero', () => {
    const rows: BuildStageRow[] = [
      done('map', 1),
      done('decisions', 1),
      done('pages', 1, { done: 3 }),
      running('system', NOW - 400_000),
    ];
    const v = progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!;
    expect(v.left).toBe('Under 1 min left');
    expect(v.rows[4].estimate).toBe('under 1 min');
    expect(v.note).toBe(true);
  });

  it('with no rows reported yet, the four build rows wait', () => {
    for (const p of [null, progress()]) {
      const v = progressView(project(), status({ progress: p }), null, NOW)!;
      expect(v.rows.map((r) => [r.key, r.state])).toEqual([
        ['index', 'done'],
        ['map', 'waiting'],
        ['decisions', 'waiting'],
        ['pages', 'waiting'],
        ['system', 'waiting'],
      ]);
    }
  });

  it('a catch-up that has started no stage yet lists no build row and no estimate', () => {
    const v = progressView(project(), status({ progress: progress({ rows: [] }) }), null, NOW)!;
    expect(v.rows.map((r) => r.key)).toEqual(['index']);
    expect(v.left).toBeNull();
    expect(v.note).toBe(false);
  });

  it('a done project read shows the file count and no time, even when the summary stored one', () => {
    const v = progressView(project(), status(), null, NOW)!;
    expect(v.rows[0]).toMatchObject({ key: 'index', state: 'done', time: '', estimate: '' });
    expect(v.rows[0].detail).toContain('412');
  });

  it('a build that did not list its stages up front shows counts and times but no estimate or time-left line', () => {
    const rows: BuildStageRow[] = [
      done('map', 125_000, { topics: 31 }),
      running('decisions', NOW - 128_000, { done: 64, total: 150 }),
      waiting('pages', { total: 20 }),
      waiting('system'),
    ];
    const off = progressView(project(), status({ progress: progress({ rows, estimated: false }) }), null, NOW)!;
    expect(off.left).toBeNull();
    expect(off.rows.map((r) => r.estimate)).toEqual(['', '', '', '', '']);
    expect(off.rows[1].time).toBe('2 min 5 s');
    expect(off.rows[1].detail).toContain('31');
    expect(off.rows[2].detail).toContain('64 of 150');
    const missing = progressView(
      project(),
      status({ progress: { ...progress({ rows }), estimated: undefined } }),
      null,
      NOW,
    )!;
    expect(missing.left).toBeNull();
    const on = progressView(project(), status({ progress: progress({ rows, estimated: true }) }), null, NOW)!;
    expect(on.left).not.toBeNull();
    expect(on.rows[2].estimate).toBe('about 3 min');
  });

  it('while the folder is read before a build the waiting rows keep their typical estimates', () => {
    const v = progressView(project({ indexing: true, summary: null }), null, { ...reading, thenBuild: true }, NOW)!;
    expect(v.left).not.toBeNull();
    expect(v.rows.slice(1).every((r) => r.estimate !== '')).toBe(true);
  });

  it('has no index row without a summary', () => {
    const v = progressView(project({ summary: null }), status(), null, NOW)!;
    expect(v.rows[0].key).toBe('map');
  });

  it('a running history row is not drawn; the rows after ready belong to the background line', () => {
    const rows: BuildStageRow[] = [done('map', 1), done('system', 1), running('history', NOW, { done: 1, total: 8 })];
    const v = progressView(project(), status({ progress: progress({ rows, ready: false }) }), null, NOW)!;
    expect(v.rows.map((r) => r.key)).toEqual(['index', 'map', 'system']);
  });

  it('a done pages row shows its count and a done decisions row its pieces', () => {
    const rows: BuildStageRow[] = [
      done('decisions', 140_000, { done: 150, total: 150 }),
      done('pages', 365_000, { done: 20, total: 20 }),
      running('system', NOW - 5_000),
    ];
    const v = progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!;
    expect(v.rows[1].time).toBe('2 min 20 s');
    expect(v.rows[1].detail).toContain('150');
    expect(v.rows[2].time).toBe('6 min 5 s');
    expect(v.rows[2].detail).toContain('20');
    const systemLeft = estimateStages({ topics: 20 }).system.seconds * 1000 - 5_000;
    expect(v.rows[3]).toMatchObject({ state: 'running', detail: '', estimate: remainingText(systemLeft) });
  });

  it('counts the features while the row runs', () => {
    const rows: BuildStageRow[] = [running('pages', NOW, { done: 3, total: 11 })];
    expect(progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!.rows[1].detail).toContain(
      '3 of 11',
    );
  });

  it('shows a pages row that ended with the number of pages written', () => {
    const rows: BuildStageRow[] = [done('pages', 100_000, { done: 12, total: 20 })];
    const detail = progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!.rows[1].detail;
    expect(detail).toContain('12');
    expect(detail).not.toContain('20');
  });
});

describe('progressView: estimates from what is known', () => {
  const sized = (codeRoleFiles: number | undefined): CoverageSummary =>
    ({ codeFiles: 900, codeRoleFiles, tookMs: 1 }) as unknown as CoverageSummary;
  const estimates = (v: NonNullable<ReturnType<typeof progressView>>): string[] => v.rows.map((r) => r.estimate);

  it('before the folder is read the range applies, whatever an older read said', () => {
    const v = progressView(
      project({ indexing: true, summary: sized(3000) }),
      null,
      { ...reading, thenBuild: true },
      NOW,
    )!;
    expect(estimates(v)).toEqual(['', ...typicalEstimates()]);
    expect(v.left).toBe(TYPICAL_RANGE_LEFT);
  });

  it('after the read and before the map, the code-file count changes nothing: the same range and the same rows', () => {
    for (const files of [undefined, 0, 1000]) {
      const v = progressView(project({ summary: sized(files) }), status({ progress: progress() }), null, NOW)!;
      expect(estimates(v), String(files)).toEqual(['', ...typicalEstimates()]);
      expect(v.left, String(files)).toBe(TYPICAL_RANGE_LEFT);
    }
  });

  it('after the map, the feature count gives every row and one total from the same model', () => {
    const FEATURES = MOST_FEATURES - 4; // inside the measured range
    const rows: BuildStageRow[] = [
      done('map', 50_000, { topics: FEATURES }),
      done('decisions', 1),
      waiting('pages'),
      waiting('system'),
    ];
    const est = estimateStages({ topics: FEATURES });
    const v = progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!;
    expect(v.rows[3].estimate).toBe(remainingText(est.pages.seconds * 1000));
    expect(v.rows[4].estimate).toBe(remainingText(est.system.seconds * 1000));
    expect(v.left).toBe(sumOfRows(rows, FEATURES));
  });

  it('past the measured range an estimate reads more than', () => {
    const rows: BuildStageRow[] = [
      done('map', 50_000, { topics: 3 * MOST_FEATURES }),
      done('decisions', 1),
      waiting('pages', { total: 3 * MOST_FEATURES }),
      waiting('system'),
    ];
    const v = progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!;
    expect(v.rows[3].estimate).toMatch(/^more than \d+ min$/);
    expect(v.left).toMatch(/^More than \d+ min left$/);
    // Inside the range nothing says more than.
    const inside: BuildStageRow[] = [
      done('map', 50_000, { topics: MOST_FEATURES }),
      done('decisions', 1),
      waiting('pages', { total: MOST_FEATURES }),
      waiting('system'),
    ];
    expect(
      JSON.stringify(progressView(project(), status({ progress: progress({ rows: inside }) }), null, NOW)),
    ).not.toContain('more than');
  });

  it('counts features, not page runs: the pages row total includes the settings page', () => {
    // The most features plan one more page run (the settings page), and are still inside the measured range.
    const rows: BuildStageRow[] = [
      done('map', 50_000, { topics: MOST_FEATURES }),
      done('decisions', 1),
      waiting('pages', { total: MOST_PAGE_RUNS }),
      waiting('system'),
    ];
    const v = progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!;
    expect(v.left).not.toMatch(/more than/i);
    // Without the map row, the page runs less the settings run are the features.
    const noMap: BuildStageRow[] = [
      done('decisions', 1),
      waiting('pages', { total: MOST_PAGE_RUNS }),
      waiting('system'),
    ];
    expect(progressView(project(), status({ progress: progress({ rows: noMap }) }), null, NOW)!.left).toBe(v.left);
  });
});

describe('progressView: the cost line', () => {
  it('a priced build shows the spend so far as an estimate', () => {
    expect(progressView(project(), status(), null, NOW)!.cost).toContain('$1.20');
    expect(progressView(project(), status({ progress: progress({ spentUsd: 1.236 }) }), null, NOW)!.cost).toContain(
      '$1.24',
    );
    expect(progressView(project(), status(), null, NOW)!.cost).not.toContain('NaN');
  });

  it('an unpriced build shows no cost line, and the view holds no dollar sign anywhere', () => {
    const rows: BuildStageRow[] = [
      done('map', 1),
      running('decisions', NOW - 1000, { done: 1, total: 4 }),
      waiting('pages'),
      waiting('system'),
    ];
    const v = progressView(project(), status({ progress: progress({ priced: false, spentUsd: 0, rows }) }), null, NOW)!;
    expect(v.cost).toBeNull();
    expect(JSON.stringify(v)).not.toContain('$');
  });

  it('shows no figure while it is not known whether the provider is priced', () => {
    expect(progressView(project(), status({ progress: null }), null, NOW)!.cost).toBeNull();
    expect(
      progressView(project({ indexing: true, summary: null }), null, { ...reading, thenBuild: true }, NOW)!.cost,
    ).toBeNull();
  });
});

describe('progressView: when nothing is running', () => {
  it('gives null for a build that is not running, even when its last report still holds a running row', () => {
    const rows: BuildStageRow[] = [running('pages', NOW - 1000, { done: 2, total: 9 })];
    expect(progressView(project(), status({ running: false, progress: progress({ rows }) }), null, NOW)).toBeNull();
    expect(progressView(project(), null, null, NOW)).toBeNull();
    expect(progressView(project(), status({ running: false, progress: null }), null, NOW)).toBeNull();
  });

  it('gives null once the project is ready: the rest is one quiet line', () => {
    const rows: BuildStageRow[] = [done('map', 1), done('system', 1), running('history', NOW, { done: 1, total: 8 })];
    const notes = [{ id: 'n1', kind: 'overview', title: 'Overview', status: 'fresh' as const, updatedAt: NOW }];
    expect(progressView(project(), status({ notes, progress: progress({ rows, ready: true }) }), null, NOW)).toBeNull();
  });

  it('draws the rows when ready is reported but no notes are stored yet', () => {
    const rows: BuildStageRow[] = [done('map', 1), running('system', NOW)];
    expect(
      progressView(project(), status({ notes: [], progress: progress({ rows, ready: true }) }), null, NOW)!.rows.map(
        (r) => r.key,
      ),
    ).toEqual(['index', 'map', 'system']);
  });
});

describe('backgroundLine', () => {
  const ready = (rows: BuildStageRow[]): NotesStatus => status({ progress: progress({ rows, ready: true }) });
  it('names the stage after ready, with its count when known', () => {
    expect(backgroundLine(ready([done('system', 1), running('history', NOW, { done: 3, total: 8 })]))).toContain(
      '3 of 8',
    );
    expect(backgroundLine(ready([done('system', 1), running('history', NOW, { done: 20, total: 86 })]))).toContain(
      '20 of 86',
    );
  });
  it('leaves the counts out when they are unknown', () => {
    const noCount = backgroundLine(ready([running('history', NOW)]))!;
    expect(noCount).toBeTruthy();
    expect(noCount).not.toMatch(/\d/);
    expect(backgroundLine(ready([running('history', NOW, { done: 3 })]))).toBe(noCount);
  });
  it('has a line, without counts, when no stage is running yet', () => {
    const idle = backgroundLine(ready([done('system', 1)]))!;
    expect(idle).toBeTruthy();
    expect(idle).not.toMatch(/\d/);
    expect(backgroundLine(status({ progress: progress({ ready: true }) }))).toBe(idle);
  });
  it('is null when the build is not running or is not ready', () => {
    expect(backgroundLine({ ...ready([running('history', NOW)]), running: false })).toBeNull();
    expect(backgroundLine(status({ progress: progress({ rows: [running('map', NOW)] }) }))).toBeNull();
    expect(backgroundLine(status({ progress: null }))).toBeNull();
  });
});

describe('progressView: display guards', () => {
  it('a done row with no ms, or one that is not a finite number, shows no time', () => {
    for (const ms of [undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      const rows: BuildStageRow[] = [{ name: 'map', state: 'done', ms, topics: 2 }, running('decisions', NOW)];
      const v = progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!;
      expect(v.rows[1]).toMatchObject({ key: 'map', time: '' });
      expect(v.rows[1].detail).toContain('2');
    }
  });
  it('done greater than total is shown as total of total', () => {
    const rows: BuildStageRow[] = [
      running('decisions', NOW, { done: 160, total: 150 }),
      running('pages', NOW, { done: 9, total: 8 }),
    ];
    const v = progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!;
    expect(v.rows[1].detail).toContain('150 of 150');
    expect(v.rows[2].detail).toContain('8 of 8');
  });
  it('a spend that is not a finite number gives no cost line and does not throw', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, undefined as unknown as number]) {
      expect(progressView(project(), status({ progress: progress({ spentUsd: bad }) }), null, NOW)!.cost).toBeNull();
    }
  });
});
