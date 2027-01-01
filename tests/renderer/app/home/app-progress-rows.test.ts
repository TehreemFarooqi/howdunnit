import { describe, expect, it } from 'vitest';
import { backgroundLine, progressView } from '../../../../src/renderer/app/home/progress-rows';
import {
  TYPICAL_PREPARE_MINUTES,
  WAITING_ROWS,
  estimateStages,
  rangeText,
  remainingText,
  stageRemainingMs,
  totalRemainingMs,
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
  const of = (e: { seconds: number }): string => remainingText(e.seconds * 1000);
  // The history goes on after ready: its row has no time.
  return [of(typical.map), '', of(typical.pages), of(typical.files)];
};
/** The range every screen gives before the files are counted. */
const TYPICAL_RANGE_LEFT = `About ${rangeText(TYPICAL_PREPARE_MINUTES.min, TYPICAL_PREPARE_MINUTES.max)} min left`;
/** The project of these tests has no count of files with the code role. */
const EST = estimateStages({});
/** The time left for these rows and this clock: the longest way through them, the stages running side by side. */
const longest = (rows: BuildStageRow[]): string => {
  // The card estimates from the build's own count of the files.
  const est = estimateStages({ codeRoleFiles: rows.find((r) => r.name === 'files')?.total });
  return `About ${Math.round(totalRemainingMs(rows, NOW, est)! / 60_000)} min left`;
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
  it('a code-only read shows one running row, no estimate and no note', () => {
    const v = progressView(project({ indexing: true, summary: null }), null, reading, NOW)!;
    expect(v.rows).toHaveLength(1);
    expect(v.rows[0]).toMatchObject({ key: 'index', state: 'running', time: '', estimate: '' });
    expect(v.rows[0].detail).toMatch(/\b12\b.*\b40\b/);
    expect(v.left).toBeNull();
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
      ['files', 'waiting'],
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
      waiting('files'),
    ];
    const v = progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!;
    // The history row has its count and no time; the waiting rows follow the typical estimates.
    expect(v.rows.map((r) => [r.key, r.state, r.time, r.estimate])).toEqual([
      ['index', 'done', '', ''],
      ['map', 'done', '2 min 5 s', ''],
      ['decisions', 'running', '', ''],
      ['pages', 'waiting', '', remainingText(stageRemainingMs(rows[2], NOW, EST))],
      ['files', 'waiting', '', remainingText(EST.files.seconds * 1000)],
    ]);
    expect(v.rows[0].detail).toContain('412');
    expect(v.rows[1].detail).toContain('31');
    expect(v.rows[2].detail).toContain('64 of 150');
    expect(v.rows[3].detail).toContain('20');
    expect(v.rows[4].detail).toBe('');
    expect(v.note).toBe(true);
  });

  it('the total is the longest way through what each row still needs', () => {
    // The files run beside the map and the pages.
    const mapAndHistory: BuildStageRow[] = [
      done('map', 50_000),
      running('decisions', NOW - 128_000, { done: 64, total: 150 }),
      waiting('pages', { total: 4 }),
      waiting('files', { total: 40 }),
    ];
    const manyFiles: BuildStageRow[] = [
      done('map', 50_000),
      done('decisions', 140_000, { total: 150 }),
      running('pages', NOW - 100_000, { done: 2, total: 4 }),
      // All but pace: nearly every file is in.
      running('files', NOW - 1_900_000, { done: 1900, total: 2000 }),
    ];
    for (const rows of [mapAndHistory, manyFiles]) {
      const v = progressView(project(), status({ progress: progress({ rows: [...rows] }) }), null, NOW)!;
      expect(v.left).toBe(longest([...rows]));
    }
    // 100 files are left, which take longer than the parts.
    expect(totalRemainingMs(manyFiles, NOW, EST)).toBe(stageRemainingMs(manyFiles[3], NOW, EST));
  });

  it('shows a longer time left for a build with more files still to go through', () => {
    const left = (total: number): number => {
      const rows: BuildStageRow[] = [
        done('map', 1),
        done('decisions', 1),
        done('pages', 1),
        waiting('files', { total }),
      ];
      const text = progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!.left!;
      return Number(/\d+/.exec(text)![0]);
    };
    expect(left(400)).toBeLessThan(left(4000));
  });

  it('says Under 1 min left when little remains, and a row that runs long never goes below zero', () => {
    const rows: BuildStageRow[] = [
      done('map', 1),
      done('decisions', 1),
      done('pages', 1, { done: 3 }),
      running('pages', NOW - 400_000),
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
        ['files', 'waiting'],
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
      waiting('files'),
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
    expect(on.rows[2].estimate).toBe('');
  });

  it('while the folder is read before a build the waiting rows keep their typical estimates', () => {
    const v = progressView(project({ indexing: true, summary: null }), null, { ...reading, thenBuild: true }, NOW)!;
    expect(v.left).not.toBeNull();
    expect(v.rows.slice(1).map((r) => r.estimate)).toEqual(typicalEstimates());
  });

  it('has no index row without a summary', () => {
    const v = progressView(project({ summary: null }), status(), null, NOW)!;
    expect(v.rows[0].key).toBe('map');
  });

  it('a running history row is not drawn; the rows after ready belong to the background line', () => {
    const rows: BuildStageRow[] = [done('map', 1), done('files', 1), running('history', NOW, { done: 1, total: 8 })];
    const v = progressView(project(), status({ progress: progress({ rows, ready: false }) }), null, NOW)!;
    expect(v.rows.map((r) => r.key)).toEqual(['index', 'map', 'files']);
  });

  it('a done pages row shows its count and a done decisions row its pieces', () => {
    const rows: BuildStageRow[] = [
      done('decisions', 140_000, { done: 150, total: 150 }),
      done('pages', 365_000, { done: 20, total: 20 }),
      running('files', NOW - 5_000),
    ];
    const v = progressView(project(), status({ progress: progress({ rows }) }), null, NOW)!;
    expect(v.rows[1].time).toBe('2 min 20 s');
    expect(v.rows[1].detail).toContain('150');
    expect(v.rows[2].time).toBe('6 min 5 s');
    expect(v.rows[2].detail).toContain('20');
    const filesLeft = estimateStages({}).files.seconds * 1000 - 5_000;
    expect(v.rows[3]).toMatchObject({ state: 'running', detail: '', estimate: remainingText(filesLeft) });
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

  it('after the read, the count of files with the code role gives every row and one total', () => {
    const { filesMax } = TYPICAL_PREPARE_MINUTES;
    for (const files of [undefined, 0]) {
      const v = progressView(project({ summary: sized(files) }), status({ progress: progress() }), null, NOW)!;
      expect(estimates(v), String(files)).toEqual(['', ...typicalEstimates()]);
      expect(v.left, String(files)).toBe(TYPICAL_RANGE_LEFT);
    }
    const files = Math.round(filesMax / 2);
    const est = estimateStages({ codeRoleFiles: files });
    const v = progressView(project({ summary: sized(files) }), status({ progress: progress() }), null, NOW)!;
    expect(v.rows[4].estimate).toBe(remainingText(est.files.seconds * 1000));
    expect(v.left).toBe(`About ${Math.round(totalRemainingMs(WAITING_ROWS, NOW, est)! / 60_000)} min left`);
  });

  it('past the measured files an estimate reads more than', () => {
    const { filesMax } = TYPICAL_PREPARE_MINUTES;
    const rows: BuildStageRow[] = [done('map', 50_000), done('decisions', 1), waiting('pages'), waiting('files')];
    const over = progressView(
      project({ summary: sized(3 * filesMax) }),
      status({ progress: progress({ rows }) }),
      null,
      NOW,
    )!;
    expect(over.rows[4].estimate).toMatch(/^more than \d+ min$/);
    expect(over.left).toMatch(/^More than \d+ min left$/);
    // Inside the measured files nothing says more than.
    const inside = progressView(
      project({ summary: sized(filesMax) }),
      status({ progress: progress({ rows }) }),
      null,
      NOW,
    );
    expect(JSON.stringify(inside)).not.toMatch(/more than/i);
  });
});

describe('progressView: no dollar figure', () => {
  it('a priced build shows no cost and the view holds no dollar sign anywhere', () => {
    const v = progressView(project(), status(), null, NOW)!;
    expect(v).not.toHaveProperty('cost');
    expect(JSON.stringify(v)).not.toContain('$');
    const readView = progressView(
      project({ indexing: true, summary: null }),
      null,
      { ...reading, thenBuild: true },
      NOW,
    )!;
    expect(JSON.stringify(readView)).not.toContain('$');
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
    const rows: BuildStageRow[] = [done('map', 1), done('files', 1), running('history', NOW, { done: 1, total: 8 })];
    const notes = [{ id: 'n1', kind: 'overview', title: 'Overview', status: 'fresh' as const, updatedAt: NOW }];
    expect(progressView(project(), status({ notes, progress: progress({ rows, ready: true }) }), null, NOW)).toBeNull();
  });

  it('draws the rows when ready is reported but no notes are stored yet', () => {
    const rows: BuildStageRow[] = [done('map', 1), running('files', NOW)];
    expect(
      progressView(project(), status({ notes: [], progress: progress({ rows, ready: true }) }), null, NOW)!.rows.map(
        (r) => r.key,
      ),
    ).toEqual(['index', 'map', 'files']);
  });
});

describe('backgroundLine', () => {
  const ready = (rows: BuildStageRow[]): NotesStatus => status({ progress: progress({ rows, ready: true }) });
  it('names the stage after ready, with its count when known', () => {
    expect(backgroundLine(ready([done('files', 1), running('history', NOW, { done: 3, total: 8 })]))).toContain(
      '3 of 8',
    );
    expect(backgroundLine(ready([done('files', 1), running('history', NOW, { done: 20, total: 86 })]))).toContain(
      '20 of 86',
    );
  });
  it('counts the history under way, and says something else when no stage is running', () => {
    const reading = backgroundLine(ready([running('history', NOW, { done: 40, total: 700 })]));
    expect(reading).toContain('40 of 700');
    expect(backgroundLine(ready([done('files', 1)]))).not.toBe(reading);
  });
  it('leaves the counts out when they are unknown', () => {
    const noCount = backgroundLine(ready([running('history', NOW)]))!;
    expect(noCount).toBeTruthy();
    expect(noCount).not.toMatch(/\d/);
    expect(backgroundLine(ready([running('history', NOW, { done: 3 })]))).toBe(noCount);
  });
  it('has a line, without counts, when no stage is running yet', () => {
    const idle = backgroundLine(ready([done('files', 1)]))!;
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
});
