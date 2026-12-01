import { tempDir } from '../../../helpers/temp';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { fakeProvider } from '../../../e2e/app/fake-llm';
import { createFixtureProject, type Fixture } from '../../../helpers/fixture-project';
import { markPrepared } from '../../../helpers/mark-prepared';

vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false },
  safeStorage: {},
  dialog: {},
  shell: {},
  ipcMain: { handle: vi.fn() },
  BrowserWindow: class {},
}));

// The build entry points. Asking a question must never reach one of them: preparing a project is the user's own act (consent, spend).
vi.mock('../../../../src/main/services/notes/build/orchestrator', async (importActual) => {
  const actual = await importActual<Record<string, unknown>>();
  // Every function the module exports is a spy, so a new entry point that ask starts is caught too.
  return Object.fromEntries(
    Object.entries(actual).map(([name, value]) => [name, typeof value === 'function' ? vi.fn() : value]),
  );
});

import { askQuestion, type AskDeps, type AskSink } from '../../../../src/main/services/ask/ask';
import { runAnswer } from '../../../../src/main/services/ask/answer-runner';
import * as orchestrator from '../../../../src/main/services/notes/build/orchestrator';

const entries = Object.entries(orchestrator).filter(([, v]) => typeof v === 'function');
let fx: Fixture;
let preparedDb: string;
let unpreparedDb: string;
beforeAll(async () => {
  fx = createFixtureProject(tempDir('ask-no-prepare-'));
  preparedDb = join(fx.base, 'prepared.db');
  unpreparedDb = join(fx.base, 'unprepared.db');
  for (const dbPath of [preparedDb, unpreparedDb])
    await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath, claudeDir: fx.claudeDir });
  markPrepared(preparedDb);
});

const depsFor = (dbPath: string): AskDeps => ({
  project: () => ({ path: fx.project }),
  indexPath: () => dbPath,
  settings: () => ({ llm: { provider: fakeProvider.id, model: 'm', maxTokens: 700 } }),
  capabilities: () => fakeProvider.capabilities,
  cancel: () => {},
  isIndexing: () => false,
  run: (sink, request) =>
    runAnswer(sink, request, {
      providerId: fakeProvider.id,
      getProvider: () => fakeProvider,
      contextFor: () => ({ apiKey: null }),
      stallMs: 15_000,
      stallCheckMs: 3_000,
    }),
});

async function ask(dbPath: string, question: string): Promise<{ done: boolean; error: string | null }> {
  const out = { done: false, error: null as string | null };
  const sink: AskSink = {
    delta: () => {},
    reference: () => {},
    done: () => (out.done = true),
    error: (m) => (out.error = m),
  };
  await askQuestion({ projectId: 'p1', question, sink }, depsFor(dbPath));
  return out;
}

describe('asking a question never starts a preparation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('the build entry points are the mocked ones (control)', () => {
    expect(entries.map(([name]) => name)).toEqual(
      expect.arrayContaining(['buildNotes', 'rebuildPage', 'rebuildSettingsPage']),
    );
    for (const [name, entry] of entries) expect(vi.isMockFunction(entry), name).toBe(true);
  });

  it.each([
    ['a prepared project', () => preparedDb, true],
    ['a project that was indexed but not prepared', () => unpreparedDb, false],
    ['a project with no index at all', () => join(fx.base, 'missing.db'), false],
  ])('%s: the question is answered or refused, and no build starts', async (_name, db, answered) => {
    const out = await ask(db(), 'Where do we claim jobs from the queue?');
    // The refusal is a reason for the user to prepare the project, not a reason for the app to do it.
    expect(out.done || out.error !== null).toBe(true);
    expect(out.done).toBe(answered);
    for (const [name, entry] of entries) expect(vi.mocked(entry as never), name).not.toHaveBeenCalled();
  });
});
