import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { disclosure } from '../../../../src/main/services/project/consent-text';
import { EmptyHome } from '../../../../src/renderer/app/home/EmptyHome';
import { progressView } from '../../../../src/renderer/app/home/progress-rows';
import { TYPICAL_PREPARE_MINUTES, readySeconds } from '../../../../src/shared/estimate';
import type { BuildStageRow, NotesStatus, ProjectInfo } from '../../../../src/shared/types';

const NOW = 1_000_000_000_000;
const { min, max } = TYPICAL_PREPARE_MINUTES;

describe('one estimate on every screen', () => {
  it('the empty Home, the prepare sheet and the card before the map give the same minutes', () => {
    const home = renderToStaticMarkup(
      React.createElement(EmptyHome, { onConnect: () => undefined, connecting: false }),
    );
    expect(home).toContain(`${min} to ${max} minutes`);

    const sheet = disclosure({
      providerId: 'anthropic',
      providerName: 'Anthropic',
      pricing: 'known',
    }).estimate.items.join('\n');
    expect(sheet).toContain(`${min} to ${max} minutes`);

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
    const rows: BuildStageRow[] = (['map', 'decisions', 'pages', 'system'] as const).map((name) => ({
      name,
      state: 'waiting',
    }));
    const notes = {
      running: true,
      notes: [],
      progress: { written: 0, planned: 0, steps: 0, spentUsd: 0, priced: true, estimated: true, rows },
    } as unknown as NotesStatus;
    expect(progressView(project, notes, null, NOW)!.left).toBe(`About ${min} to ${max} min left`);
  });

  it('the minutes are the model at the ends of the measured range', () => {
    expect(min).toBe(Math.round(readySeconds(5) / 60));
    expect(max).toBe(Math.round(readySeconds(30) / 60));
  });

  it('the card keeps the live pace once three pages are done', () => {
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
      { name: 'system', state: 'waiting' },
    ];
    const notes = {
      running: true,
      notes: [],
      progress: { written: 3, planned: 13, steps: 0, spentUsd: 0, priced: true, estimated: true, rows },
    } as unknown as NotesStatus;
    // 10 pages left at 10 s each, whatever the model says for 13 runs; system 0.05 x 13 x 37 = 24 s.
    expect(progressView(project, notes, null, NOW)!.rows[3].estimate).toBe('about 2 min');
  });
});
