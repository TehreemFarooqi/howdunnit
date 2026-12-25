import { tempDir } from './temp';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { syncProject } from '../../src/main/brain/sync-project';
import { fakeGit } from './fake-git';
import { Store } from '../../src/main/brain/index/store';
import { buildEpisodes } from '../../src/main/brain/understand/episodes';
import { NoteTree } from '../../src/main/brain/understand/tree';
import { NotesService, type NotesDeps } from '../../src/main/services/notes/notes';
import type { AgentProvider } from '../../src/main/services/llm/ai-sdk';
import { estimateCost } from '../../src/main/services/llm/prices';
import { createFixtureProject, type Fixture } from './fixture-project';
import { guideAgent, type GuidePartScript, type GuideScript } from './guide-agent';
import { rawSql } from './raw-sql';

export let fx: Fixture;
export let dbPath: string;
/** What the sync left: the tables with no rows and the meta keys. A test writes more than that, and nothing it writes is kept for the next. */
let pristine: { emptyTables: string[]; metaKeys: string[] };
export const MODEL = 'claude-sonnet-5-5';

beforeAll(async () => {
  fx = createFixtureProject(tempDir('hd-notes-svc-'));
  dbPath = join(fx.base, 'index.db');
  await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath, claudeDir: fx.claudeDir });
  const s = new Store(dbPath);
  const tables = (
    rawSql(s, "SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'").all() as Array<{
      name: string;
    }>
  )
    .map((r) => r.name)
    .filter((n) => !/_(?:content|data|idx|docsize|config)$/.test(n) && !n.startsWith('sqlite_'));
  pristine = {
    emptyTables: tables.filter((n) => (rawSql(s, `SELECT count(*) AS n FROM "${n}"`).get() as { n: number }).n === 0),
    metaKeys: (rawSql(s, 'SELECT key FROM meta').all() as Array<{ key: string }>).map((r) => r.key),
  };
  s.close();
});
afterAll(() => rmSync(fx.base, { recursive: true, force: true }));

export const usage = {
  inputTokens: 1000,
  outputTokens: 100,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  estimatedCost: estimateCost(MODEL, 1000, 100),
};
export const overview = [
  '# T',
  '## Purpose',
  'A billing service. [src/queue.ts:1-3]',
  '## Everyday words',
  'billing',
].join('\n');

export const FQ = 'src/queue.ts';
export const FN = 'src/notes.ts';
/** The parts of the guide of the fixture project: a and b (their text names FQ and FN) and c (FQ only). */
export const fixtureParts: GuidePartScript[] = [
  { title: 'A', file: 'src/billing.ts' },
  { title: 'B', file: FN },
  { title: 'C', file: FQ },
];
export const fixturePart = (title: string): string =>
  `## ${title}\n\nThe ${title.toLowerCase()} work is done in \`${FQ}\`${title === 'C' ? '' : ` and \`${FN}\``}. It is done step by step.`;
/**
 * The stand-in for the model over the fixture project. It logs each call that writes a note: `opening`, `page:<id>` for each
 * part asked for and `chapters`.
 */
export function fixtureRun(log: string[] = [], script: GuideScript = {}): NonNullable<NotesDeps['run']> {
  return guideAgent({
    parts: fixtureParts,
    ...script,
    reply: (c) => {
      const said = script.reply?.(c);
      if (said !== undefined) return said;
      return c.kind === 'parts' ? c.titles.map(fixturePart).join('\n\n') : undefined;
    },
    onCall: (c) => {
      if (c.kind === 'parts') log.push(...c.titles.map((t) => `page:${t.toLowerCase()}`));
      else if (c.kind === 'opening' || c.kind === 'chapters') log.push(c.kind);
      // The parts a call asks to look at again, by the headings their paragraphs stand under.
      else if (c.kind === 'refresh') log.push(...c.titles.map((t) => `page:${t.toLowerCase()}`));
      return script.onCall?.(c);
    },
  }).run;
}
export const goodRun: NonNullable<NotesDeps['run']> = fixtureRun();

export function setup(over: Partial<NotesDeps> = {}) {
  const state = {
    provider: 'anthropic',
    key: 'k-test' as string | null,
    indexing: false,
    meeting: false,
    model: 'tiny',
  };
  const stores: Store[] = [];
  const deps: NotesDeps = {
    project: (id) => (id === 'p1' ? { id: 'p1', name: 'example' } : undefined),
    openStore: (id) => {
      if (id !== 'p1') return null;
      const s = new Store(dbPath);
      stores.push(s);
      return s;
    },
    provider: () => state.provider,
    llm: () => {
      if (state.provider === 'ollama')
        return state.model ? { provider: 'ollama', model: state.model, apiKey: null, pricing: 'free' } : null;
      return state.key
        ? { provider: state.provider as AgentProvider, model: MODEL, apiKey: state.key, pricing: 'known' }
        : null;
    },
    isIndexing: () => state.indexing,
    meetingActive: () => state.meeting,
    run: goodRun,
    ...over,
  };
  return {
    svc: new NotesService(deps),
    state,
    deps,
    close: () =>
      stores.forEach((s) => {
        try {
          s.close();
        } catch {
          /* already closed */
        }
      }),
  };
}

/** Every test starts from the index as the sync left it. The tables that were empty are emptied and the meta keys a test added are removed, so a build's mined decisions, pages and map records do not reach the next test. */
beforeEach(() => {
  const s = new Store(dbPath);
  new NoteTree(s).clear();
  for (const table of pristine.emptyTables) rawSql(s, `DELETE FROM "${table}"`).run();
  const keep = new Set(pristine.metaKeys);
  for (const { key } of rawSql(s, 'SELECT key FROM meta').all() as Array<{ key: string }>)
    if (!keep.has(key)) rawSql(s, 'DELETE FROM meta WHERE key = ?').run(key);
  s.close();
});

/** Writes a consent record as an earlier version, or the page's data, may have left it: the app itself has no way to turn consent off. */
export const storeRecord = (rec: Record<string, unknown>): void => {
  const s = new Store(dbPath);
  s.meta.set('notes-consent', JSON.stringify(rec));
  s.close();
};

export const settled = async (svc: NotesService, id = 'p1'): Promise<void> => {
  for (let i = 0; i < 200 && svc.status(id).running; i++) await new Promise((r) => setTimeout(r, 10));
};

/** Marks every piece of the fixture's history as mined, so a build has no history stage to run. Each test starts with none mined. */
export function markHistoryMined(): void {
  const s = new Store(dbPath);
  for (const e of buildEpisodes(s)) s.decisions.putDecisions({ id: e.id, hash: e.hash }, []);
  s.close();
}
