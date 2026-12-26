import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { disclosure } from '../../../../src/main/services/project/consent-text';
import { EmptyHome } from '../../../../src/renderer/app/home/EmptyHome';
import { progressView } from '../../../../src/renderer/app/home/progress-rows';
import {
  TYPICAL_PREPARE_MINUTES,
  estimateStages,
  rangeText,
  readySeconds,
  remainingText,
} from '../../../../src/shared/estimate';
import type { BuildStageRow, NotesStatus, ProjectInfo } from '../../../../src/shared/types';

const NOW = 1_000_000_000_000;
const { min, max, filesMin, filesMax } = TYPICAL_PREPARE_MINUTES;
const minutes = `${rangeText(min, max)} min`;

describe('one estimate on every screen', () => {
  it('the empty Home, the prepare sheet and the card before the files are counted give the same minutes', () => {
    const home = renderToStaticMarkup(
      React.createElement(EmptyHome, { onConnect: () => undefined, connecting: false }),
    );
    expect(home).toContain(`${minutes}utes for a project of ${rangeText(filesMin, filesMax)} files of code`);

    const sheet = disclosure({
      providerId: 'anthropic',
      providerName: 'Anthropic',
      pricing: 'known',
    }).estimate.items.join('\n');
    expect(sheet).toContain(`${minutes}utes`);

    const project = {
      id: 'p1',
      name: 'x',
      path: 'D:/x',
      indexed: true,
      hasIndexFile: true,

      active: true,
      folderExists: true,
      indexing: false,
    } as unknown as ProjectInfo;
    const rows: BuildStageRow[] = (['map', 'decisions', 'pages', 'files'] as const).map((name) => ({
      name,
      state: 'waiting',
    }));
    const notes = {
      running: true,
      notes: [],
      progress: { written: 0, planned: 0, steps: 0, spentUsd: 0, priced: true, estimated: true, rows },
    } as unknown as NotesStatus;
    expect(progressView(project, notes, null, NOW)!.left).toBe(`About ${minutes} left`);
  });

  it('the minutes are the model at the ends of the measured range', () => {
    expect(min).toBe(Math.round(readySeconds(filesMin) / 60));
    expect(max).toBe(Math.round(readySeconds(filesMax) / 60));
  });

  it('the card counts down as pages and files come in, from what a project of its size took', () => {
    const project = {
      id: 'p1',
      name: 'x',
      path: 'D:/x',
      indexed: true,
      hasIndexFile: true,
      summary: { codeFiles: 5, tookMs: 1 },
      active: true,
      folderExists: true,
      indexing: false,
    } as unknown as ProjectInfo;
    const rows: BuildStageRow[] = [
      { name: 'map', state: 'done', ms: 1, topics: 22 },
      { name: 'decisions', state: 'done', ms: 1 },
      { name: 'pages', state: 'running', startedAt: NOW - 30_000, done: 3, total: 13 },
      { name: 'files', state: 'running', startedAt: NOW - 30_000, done: 30, total: 150 },
    ];
    const notes = {
      running: true,
      notes: [],
      progress: { written: 3, planned: 13, steps: 0, spentUsd: 0, priced: true, estimated: true, rows },
    } as unknown as NotesStatus;
    const est = estimateStages({ codeRoleFiles: 150 });
    const left = (seconds: number, part: number): string => remainingText(seconds * 1000 * part);
    expect(
      progressView(project, notes, null, NOW)!
        .rows.map((r) => r.estimate)
        .slice(3),
    ).toEqual([left(est.pages.seconds, 10 / 13), left(est.files.seconds, 120 / 150)]);
  });
});
