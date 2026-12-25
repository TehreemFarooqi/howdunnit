import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { LlmEvent, LlmRequest } from '../../../../src/shared/types';
import { tempDir } from '../../../helpers/temp';

// One question through the dependencies the app itself uses, so that a part left out of that wiring is noticed. Only what
// reaches outside the process is replaced: the project list, the settings, the provider and the model on the laptop.

const at = vi.hoisted(() => ({ project: '', db: '', asked: [] as string[], seen: [] as LlmRequest[] }));

vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false },
  safeStorage: {},
  dialog: {},
  shell: {},
  ipcMain: { handle: vi.fn() },
  BrowserWindow: class {},
}));
vi.mock('../../../../src/main/services/project/projects', () => ({
  getProject: () => ({ path: at.project }),
  indexPathFor: () => at.db,
}));
vi.mock('../../../../src/main/services/config/settings', () => ({
  settings: () => ({ get: () => ({ llm: { provider: 'fake', model: 'm', maxTokens: 700 } }) }),
}));
vi.mock('../../../../src/main/services/config/provider-context', () => ({
  providerContext: () => ({ apiKey: null }),
}));
vi.mock('../../../../src/main/services/llm/registry', () => ({
  getLlmProvider: () => ({
    id: 'fake',
    displayName: 'Fake',
    capabilities: { nativeCitations: true },
    async *stream(req: LlmRequest): AsyncIterable<LlmEvent> {
      at.seen.push(req);
      yield { type: 'delta', text: 'By zeppelin.' };
      yield { type: 'done', end: 'complete' };
    },
  }),
}));
vi.mock('../../../../src/main/services/notes/semantic', () => ({
  loadedEmbedder: () => ({
    model: 'snowflake-arctic-embed-s-q8',
    embed: async (text: string) => {
      at.asked.push(text);
      return new Float32Array(384);
    },
    close: async () => {},
  }),
  warmSemantic: () => {},
}));

import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { sectionVectorsComplete, syncSectionVectors } from '../../../../src/main/brain/understand/section-vectors';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { askQuestion } from '../../../../src/main/services/ask/ask';
import { fakeGit } from '../../../helpers/fake-git';
import { createFixtureProject } from '../../../helpers/fixture-project';
import { markPrepared } from '../../../helpers/mark-prepared';

const QUESTION = 'Where do we claim jobs from the queue?';
const MODEL = 'snowflake-arctic-embed-s-q8';

beforeAll(async () => {
  const fx = createFixtureProject(tempDir('ask-defaults-'));
  at.project = fx.project;
  at.db = join(fx.base, 'index.db');
  await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath: at.db, claudeDir: fx.claudeDir });
  markPrepared(at.db);
  const store = new Store(at.db);
  new NoteTree(store).attachChild('system', {
    id: 'claiming',
    kind: 'feature',
    title: 'Claiming jobs',
    text: '## What it does\nWorkers claim jobs from the queue.',
    links: [],
    related: [],
    status: 'ok',
    model: 'm',
  });
  await syncSectionVectors(store, { model: MODEL, embed: async () => new Float32Array(384).fill(0.05) } as never);
  expect(sectionVectorsComplete(store, MODEL)).toBe(true);
  store.close();
});

describe('a question through the dependencies the app uses', () => {
  it('sends the code that was looked up, and makes the vector of the question once', async () => {
    let failed: string | null = null;
    await askQuestion({
      projectId: 'p1',
      question: QUESTION,
      sink: { delta: () => {}, reference: () => {}, done: () => {}, error: (m) => (failed = m) },
    });
    expect(failed).toBeNull();
    const sent = JSON.stringify(at.seen[0].documents);
    expect(sent).toContain('"Code and settings"');
    expect(sent).toContain('src/queue.ts');
    expect(at.asked.filter((t) => t === QUESTION)).toHaveLength(1);
  });
});
