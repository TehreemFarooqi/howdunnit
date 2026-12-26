import { describe, expect, it } from 'vitest';
import { createStageRows } from '../../../../src/main/services/notes/stage-rows';
import { progressView } from '../../../../src/renderer/app/home/progress-rows';
import type { CoverageSummary } from '../../../../src/shared/types';
import { homeProject, notesStatus } from '../../../helpers/home-fixtures';

// A first preparation played in simulated time, second by second, as the card shows it: the files come in batch by batch,
// eight at a time, at the pace of the measured run; the guide and the history run beside them.

const PER_BATCH = 20;
const AT_ONCE = 8;
/** Seconds of the stages in a timed preparation of 20 files and in the one of 444. */
const SMALL = { map: 29, decisions: 26, pages: 81, batch: (): number => 57 };
const LARGE = { map: 46, decisions: 83, pages: 201, batch: (i: number): number => 120 + ((i * 53) % 121) };

interface Shown {
  second: number;
  /** Minutes on the card, and whether they were given as a floor. */
  minutes: number;
  text: string;
}

function play(files: number): Shown[] {
  const run = files < 100 ? SMALL : LARGE;
  const pagesAt = (part: number): number => run.map + Math.round(run.pages * part);
  let second = 0;
  const rows = createStageRows(['map', 'decisions', 'pages', 'files'], () => second * 1000);
  rows.start('map');
  rows.count('files', 0, files);
  // The summary's count is of files of code alone, fewer than the files that are gone through.
  const project = homeProject({
    summary: { codeFiles: files, codeRoleFiles: Math.ceil(files * 0.8) } as CoverageSummary,
  });
  /** When each batch comes back: eight calls side by side, each taking two to four minutes in the large project. */
  const free = new Array<number>(AT_ONCE).fill(3);
  const arrivals: number[] = [];
  for (let i = 0; i < Math.ceil(files / PER_BATCH); i++) {
    const worker = free.indexOf(Math.min(...free));
    free[worker] += run.batch(i);
    arrivals.push(free[worker]);
  }
  arrivals.sort((a, b) => a - b);
  const end = Math.max(pagesAt(1), arrivals.at(-1)!);
  const out: Shown[] = [];
  let came = 0;
  for (; second <= end; second++) {
    if (second === 3) rows.start('files', files);
    while (came < arrivals.length && arrivals[came] <= second) rows.count('files', Math.min(files, ++came * PER_BATCH));
    if (came === arrivals.length) rows.end('files');
    if (second === run.map) {
      rows.end('map');
      rows.start('decisions', 150);
      rows.start('pages', 12);
    }
    const read = (second - run.map) / run.decisions;
    if (read > 0 && read <= 1) rows.count('decisions', Math.round(150 * read));
    if (read === 1) rows.end('decisions');
    if (second === pagesAt(0.5)) rows.count('pages', 5);
    if (second === pagesAt(0.7)) rows.count('pages', 6);
    if (second === pagesAt(1)) rows.count('pages', 12);
    if (second === pagesAt(1)) rows.end('pages');
    const view = progressView(
      project,
      notesStatus({
        running: true,
        notes: [],
        progress: { written: 0, planned: 0, steps: 0, spentUsd: 0, priced: true, estimated: true, rows: rows.rows() },
      }),
      null,
      second * 1000,
    );
    const text = view?.left ?? null;
    if (text === null) continue;
    const n = /(\d{1,9}) min/.exec(text);
    out.push({ second, text, minutes: text.startsWith('Under') ? 0.5 : Number(n![1]) });
  }
  return out;
}

describe('the time left while a project is prepared', () => {
  it.each([20, 444, 5000])('never goes up by more than a tenth for %i files', (files) => {
    const shown = play(files);
    expect(shown.length).toBeGreaterThan(100);
    let lowest = shown[0];
    const rises: string[] = [];
    for (const s of shown) {
      if (s.minutes > lowest.minutes * 1.1)
        rises.push(`${lowest.text} at ${lowest.second} s, then ${s.text} at ${s.second} s`);
      if (s.minutes < lowest.minutes) lowest = s;
    }
    expect(rises.slice(0, 3)).toEqual([]);
    // Far from it at the start would be as wrong as rising later.
    expect(shown[0].minutes).toBeLessThan(2 * (shown.at(-1)!.second / 60));
    const at = (f: number): string => shown[Math.floor(f * (shown.length - 1))].text;
    console.log(`${files} files, ${shown.at(-1)!.second} s: ${[0, 0.1, 0.25, 0.5, 0.9].map(at).join(' | ')}`);
  });
});
