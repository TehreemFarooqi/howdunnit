import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Store } from '../../../../../src/main/brain/index/store';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import { buildNotes } from '../../../../../src/main/services/notes/build/orchestrator';
import type { BuildProgress, NotesBuildDeps } from '../../../../../src/main/services/notes/build/types';
import { codeStore, guideAgent, PARTS, type GuideScript } from '../../../../helpers/guide-agent';
import { outOfDate } from '../../../../helpers/changed';
import { SECRET_SHAPES } from '../../../../helpers/secret-shapes';
import { buildDeps, STEP_COST, STEP_IN, STEP_OUT } from '../../../../helpers/staged-agent';

// What a preparation leaves for the app to show: the card's rows and numbers, the result and the overview.

let store: Store;
beforeEach(() => {
  store = codeStore();
});
afterEach(() => store.close());

async function prepare(script: GuideScript = {}, over: Partial<NotesBuildDeps> = {}) {
  const agent = guideAgent(script);
  const progress: BuildProgress[] = [];
  const out = await buildNotes(
    buildDeps(store, { run: agent.run, onProgress: (p) => progress.push(structuredClone(p)), ...over }),
  );
  return { out, agent, progress };
}

const tree = (): NoteTree => new NoteTree(store);
const names = (p: BuildProgress): string[] => p.rows.map((r) => r.name);

describe('the card', () => {
  it('lists every stage from its first report, ends them done and stays ready once ready', async () => {
    const { progress } = await prepare();
    expect(names(progress[0])).toEqual(['map', 'decisions', 'pages', 'files']);
    // The first stage is at work by then; the others are listed already.
    expect(progress[0].rows.map((r) => r.state)).toEqual(['running', 'waiting', 'waiting', 'waiting']);
    const last = progress.at(-1)!;
    for (const name of ['map', 'decisions', 'pages', 'files'])
      expect(last.rows.find((r) => r.name === name)).toMatchObject({ state: 'done' });
    expect(last.rows.find((r) => r.name === 'map')).toMatchObject({ topics: PARTS.length });
    // The parts and the settings page.
    expect(last.rows.find((r) => r.name === 'pages')).toMatchObject({
      done: PARTS.length + 1,
      total: PARTS.length + 1,
    });
    const ready = progress.findIndex((p) => p.ready);
    expect(ready).toBeGreaterThan(-1);
    expect(progress.slice(ready).every((p) => p.ready)).toBe(true);
  });

  it('gets numbers only: no text of a part', async () => {
    const { progress } = await prepare();
    expect(progress.at(-1)).toMatchObject({
      pagesWritten: PARTS.length,
      pagesPlanned: PARTS.length,
    });
    expect(progress.at(-1)!.spentUsd).toBeGreaterThan(0);
    for (const p of progress) {
      const shown = JSON.stringify(p);
      for (const part of PARTS) expect(shown).not.toContain(part.title);
      expect(shown).not.toContain('Work comes in');
    }
  });

  it('leaves no row waiting when one part is written again, and counts that one', async () => {
    await prepare();
    outOfDate(store, 'deploy');
    const { progress } = await prepare();
    const last = progress.at(-1)!;
    expect(names(last)).not.toContain('system');
    expect(last.rows.filter((r) => r.state === 'waiting')).toEqual([]);
    expect(last.rows.find((r) => r.name === 'pages')).toMatchObject({ done: 1, total: 1 });
  });
});

describe('the result', () => {
  it('holds, per stage, the time, steps, tokens and estimated cost, which add up to the whole', async () => {
    const { out, agent } = await prepare();
    expect(out.stages.map((s) => s.name)).toEqual(expect.arrayContaining(['map', 'pages', 'files']));
    const steps = out.stages.reduce((a, s) => a + s.steps, 0);
    expect(steps).toBe(agent.calls.length);
    expect(out.steps).toBe(agent.calls.length);
    for (const s of out.stages) {
      expect(s).toMatchObject({ inputTokens: s.steps * STEP_IN, outputTokens: s.steps * STEP_OUT });
      expect(s.costUsd).toBeCloseTo(s.steps * STEP_COST, 10);
      expect(Number.isFinite(s.ms) && s.ms >= 0).toBe(true);
    }
    expect(out.spentUsd).toBeCloseTo(agent.calls.length * STEP_COST, 10);
  });
});

describe('the time of a stage', () => {
  it('is the time on the clock, under the sum of its calls where they run side by side', async () => {
    const { out } = await prepare(
      { onCall: (c) => c.kind !== 'files' && new Promise((r) => setTimeout(r, 500)) },
      { pageConcurrency: 4 },
    );
    const pages = out.stages.find((s) => s.name === 'pages')!;
    expect(pages.wallMs).toBeLessThan(pages.ms);
  });
});

describe('the parts and the overview', () => {
  it('writes every part of a long guide, and the overview lists them all', async () => {
    const parts = Array.from({ length: 30 }, (_, i) => ({ title: `Area ${i}`, file: PARTS[i % PARTS.length].file }));
    const { out } = await prepare(
      { parts },
      { llm: () => ({ provider: 'anthropic', model: 'm', apiKey: 'k', pricing: 'unknown' }) },
    );
    expect(out.reason).toBe('finished');
    expect(store.topics.all().filter((t) => t.status === 'written')).toHaveLength(30);
    // With the settings page.
    expect(tree().node('system')!.related).toHaveLength(31);
  });

  it('asks again for a part whose note is gone', async () => {
    await prepare();
    tree().remove('deploy');
    const { agent } = await prepare();
    expect(agent.calls.flatMap((c) => c.titles)).toEqual(['Deploy']);
    expect(tree().node('deploy')).toBeDefined();
  });

  it('titles the overview with the project name', async () => {
    await prepare();
    expect(tree().node('system')!.title).toBe('example');
  });

  it('redacts the title before it is cut, so a secret straddling the cut leaves no part', async () => {
    const secret = SECRET_SHAPES.npmToken;
    await prepare({}, { projectName: `${'T'.repeat(105)} ${secret} tail` });
    const title = tree().node('system')!.title;
    expect(title.startsWith('TTTT')).toBe(true);
    expect(title).not.toContain('npm_');
    expect(title.length).toBeLessThanOrEqual(120);
  });
});
