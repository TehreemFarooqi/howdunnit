import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { fakeProvider } from '../../../e2e/app/fake-llm';
import type { LlmProvider } from '../../../../src/main/services/llm/provider';
import type { LlmEvent, LlmRequest } from '../../../../src/shared/types';
import { createFixtureProject } from '../../../helpers/fixture-project';
import { markPrepared } from '../../../helpers/mark-prepared';
import { tempDir } from '../../../helpers/temp';

vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false },
  safeStorage: {},
  dialog: {},
  shell: {},
  ipcMain: { handle: vi.fn() },
  BrowserWindow: class {},
}));

import { askQuestion, type AskDeps } from '../../../../src/main/services/ask/ask';
import { runAnswer } from '../../../../src/main/services/ask/answer-runner';
import { HOSTED_ANSWER_MAX_TOKENS } from '../../../../src/shared/constants';

let project = '';
let dbPath = '';
beforeAll(async () => {
  const fx = createFixtureProject(tempDir('ask-account-'));
  project = fx.project;
  dbPath = join(fx.base, 'index.db');
  await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath, claudeDir: fx.claudeDir });
  markPrepared(dbPath);
});

function recorder(id: string, seen: LlmRequest[]): LlmProvider {
  return {
    ...fakeProvider,
    id,
    async *stream(req): AsyncIterable<LlmEvent> {
      seen.push(req);
      yield { type: 'delta', text: 'ok' };
      yield { type: 'usage', inputTokens: 1, outputTokens: 1 };
      yield { type: 'done', end: 'complete' };
    },
  };
}

async function maxTokensSentFor(providerId: string): Promise<number[]> {
  const seen: LlmRequest[] = [];
  const provider = recorder(providerId, seen);
  const deps: AskDeps = {
    project: (id) => (id === 'p1' ? { path: project } : undefined),
    indexPath: () => dbPath,
    settings: () => ({ llm: { provider: providerId, model: 'm', maxTokens: 150000 } }),
    capabilities: () => provider.capabilities,
    cancel: () => {},
    isIndexing: () => false,
    run: (sink, request) =>
      runAnswer(sink, request, {
        providerId,
        getProvider: () => provider,
        contextFor: () => ({ apiKey: null }),
        stallMs: 15_000,
        stallCheckMs: 3_000,
      }),
  };
  const sink = { delta: () => {}, reference: () => {}, done: () => {}, error: () => {} };
  await askQuestion({ projectId: 'p1', question: 'Where do we claim jobs from the queue?', sink }, deps);
  return seen.map((r) => r.maxTokens);
}

describe('the answer length limit', () => {
  it('is the hosted limit for the account provider, whatever the setting says', async () => {
    expect(await maxTokensSentFor('howdunnit')).toEqual([HOSTED_ANSWER_MAX_TOKENS]);
  });
  it('is the setting for any other provider', async () => {
    expect(await maxTokensSentFor('anthropic')).toEqual([150000]);
  });
});
