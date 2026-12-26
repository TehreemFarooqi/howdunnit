// What the tests of a build share: an invented project, its topics, the dependencies of a build and a clock that does not wait.

import { Store, REPO_SCHEMA, type FileIndexInput } from '../../src/main/brain/index/store';
import { importantFiles } from '../../src/main/brain/understand/important-files';
import type { NotesBuildDeps } from '../../src/main/services/notes/build/types';
import type { Clock } from '../../src/main/services/temporary';

export const FILES = [
  'src/app.ts',
  'src/queue.ts',
  'src/billing.ts',
  'src/deploy.ts',
  'src/extra.ts',
  'src/junk.ts',
  'tests/queue.test.ts',
];
export const MODEL = 'claude-sonnet-5-5';
export const STEP_COST = 0.05;
export const STEP_IN = 100;
export const STEP_OUT = 10;

export interface Topic5 {
  id: string;
  file: string;
  importance: number;
}
/** Five topics, by importance 5, 5, 4, 3, 2 (ties by id). */
export const TOPICS: Topic5[] = [
  { id: 'queue', file: 'src/queue.ts', importance: 5 },
  { id: 'app', file: 'src/app.ts', importance: 5 },
  { id: 'billing', file: 'src/billing.ts', importance: 4 },
  { id: 'deploy', file: 'src/deploy.ts', importance: 3 },
  { id: 'extra', file: 'src/extra.ts', importance: 2 },
];
export function newStore(path = ':memory:', files: string[] = FILES): Store {
  const store = new Store(path);
  store.meta.set('repo-schema', String(REPO_SCHEMA));
  for (const rel of files) {
    const f: FileIndexInput = {
      path: `/p/${rel}`,
      rel,
      lang: 'typescript',
      role: 'code',
      method: 'regex',
      lines: 20,
      pathTokens: rel,
      symbolTokens: '',
      symbols: [],
      imports: [],
    };
    store.fileTable.replaceFileIndex(f);
  }
  return store;
}

/** A clock whose waits end at once and move the time forward by what was asked, so a provider's temporary trouble costs no real time. */
export function instantClock(): Clock & { t: number; slept: number[] } {
  const c = {
    t: 1_000_000,
    slept: [] as number[],
    now: () => c.t,
    random: () => 1,
    sleep: async (ms: number) => {
      c.slept.push(ms);
      c.t += ms;
    },
  };
  return c;
}

export function buildDeps(store: Store, over: Partial<NotesBuildDeps> = {}): NotesBuildDeps {
  return {
    store,
    projectName: 'example',
    llm: () => ({ provider: 'anthropic', model: MODEL, apiKey: 'test-key-value', pricing: 'known' }),
    currentProvider: () => 'anthropic',
    consent: () => ({ on: true }),
    isIndexing: () => false,
    meetingActive: () => false,
    // One page at a time unless a test says otherwise: most tests assert what happens page by page. The app's default is PAGE_CONCURRENCY.
    pageConcurrency: 1,
    clock: instantClock(),
    ...over,
  };
}

/** A map as a first build leaves it (every topic planned, the planner not needed again), so a test can begin at the pages. */
export function seedMap(store: Store, topics: Topic5[] = TOPICS): void {
  const important = importantFiles(store);
  const now = Date.now();
  store.topics.replaceMap(
    topics.map((t) => ({
      id: t.id,
      kind: 'functionality' as const,
      parent: null,
      title: `Title ${t.id}`,
      summary: `About ${t.id}.`,
      importance: t.importance,
      aliases: [],
      depth: 0,
      status: 'planned' as const,
      updatedAt: now,
    })),
    topics.map((t) => ({ topicId: t.id, rel: t.file, role: 'core' as const })),
    [],
  );
  store.meta.set('map-seen', JSON.stringify(important));
}
