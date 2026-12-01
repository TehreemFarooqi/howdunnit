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
import { link, stagedAgent } from './staged-agent';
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
/** The map of the fixture project: topics a and b (their pages link FQ and FN) and c (its page links FQ only). Importance 5, 4, 3. */
export const fixtureMap = {
  systemPicture: 'The system bills work, writes release notes and queues jobs.',
  topics: [
    {
      id: 'a',
      title: 'Billing',
      summary: 'About a.',
      importance: 5,
      files: [{ path: 'src/billing.ts', role: 'entry' }],
    },
    { id: 'b', title: 'Release notes', summary: 'About b.', importance: 4, files: [{ path: FN, role: 'entry' }] },
    { id: 'c', title: 'Queue', summary: 'About c.', importance: 3, files: [{ path: FQ, role: 'entry' }] },
  ],
};
export const fixturePage = (id: string): string =>
  [
    '# ' + id,
    '## Summary',
    `The ${id} topic. ${link(FQ, 1, 3)}${id === 'c' ? '' : ` ${link(FN, 1, 3)}`}`,
    '## How it works',
    `Steps. ${link(FQ, 2, 6)}`,
  ].join('\n');
export const fixtureOverview = {
  text: ['# Example', '## Purpose', `A billing service. ${link(FQ, 1, 3)}`, '## Everyday words', 'billing'].join('\n'),
};
/** The staged build's stand-in for the agent loop, over the fixture project; it logs each model call as kind:id. */
export function fixtureRun(log: string[] = []): NonNullable<NotesDeps['run']> {
  return stagedAgent({
    map: fixtureMap,
    page: fixturePage,
    system: () => fixtureOverview,
    onCall: (c) => c.kind !== 'mining' && log.push(c.id ? `${c.kind}:${c.id}` : c.kind),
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
