import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import type { LlmProvider } from '../../../../src/main/services/llm/provider';
import type { AnswerDone, LlmEvent, LlmRequest } from '../../../../src/shared/types';
import { createFixtureProject, type Fixture } from '../../../helpers/fixture-project';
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

import { askQuestion, type AskDeps, type AskSink } from '../../../../src/main/services/ask/ask';
import { runAnswer } from '../../../../src/main/services/ask/answer-runner';
import { NotesService, type NotesDeps } from '../../../../src/main/services/notes/notes';
import { modelNeededSentence } from '../../../../src/main/services/config/llm-gap';

let fx: Fixture;
let dbPath: string;
beforeAll(async () => {
  fx = createFixtureProject(tempDir('empty-model-'));
  dbPath = join(fx.base, 'index.db');
  await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath, claudeDir: fx.claudeDir });
  markPrepared(dbPath); // a question is answered only for a prepared project
});

function recording(seen: LlmRequest[]): LlmProvider {
  return {
    id: 'rec',
    displayName: 'Recorder',
    needsApiKey: false,
    capabilities: {
      nativeCitations: true,
      promptCaching: false,
      streaming: true,
      toolUse: true,
      strictTools: false,
      cachedAgentSteps: false,
      storeOptOut: false,
    },
    listModels: async () => [],
    verify: async () => ({ ok: true }),
    async *stream(req): AsyncIterable<LlmEvent> {
      seen.push(req);
      yield { type: 'delta', text: 'Claimed in claimJobs.' };
      yield { type: 'usage', inputTokens: 1, outputTokens: 1 };
      yield { type: 'done', end: 'complete' };
    },
  };
}

function depsWith(model: string, seen: LlmRequest[]): AskDeps {
  const provider = recording(seen);
  return {
    project: (id) => (id === 'p1' ? { path: fx.project } : undefined),
    indexPath: () => dbPath,
    settings: () => ({ llm: { provider: 'rec', model, maxTokens: 700 } }),
    capabilities: () => provider.capabilities,
    cancel: () => {},
    isIndexing: () => false,
    run: (sink, request) =>
      runAnswer(sink, request, {
        providerId: 'rec',
        getProvider: () => provider,
        contextFor: () => ({ apiKey: null }),
        stallMs: 15_000,
        stallCheckMs: 3_000,
      }),
  };
}

function collect() {
  const out = { text: '', done: null as AnswerDone | null, error: null as string | null };
  const sink: AskSink = {
    delta: (t) => (out.text += t),
    reference: () => {},
    done: (d) => (out.done = d),
    error: (m) => (out.error = m),
  };
  return { out, sink };
}

describe('an answer with no model chosen', () => {
  const question = 'Where do we claim jobs from the queue?';

  it('a typed question makes no provider call and says a model is needed', async () => {
    const seen: LlmRequest[] = [];
    const c = collect();
    await askQuestion({ projectId: 'p1', question, sink: c.sink }, depsWith('', seen));
    expect(seen).toHaveLength(0);
    expect(c.out.done).toBeNull();
    expect(c.out.error).toBe(modelNeededSentence('rec'));
  });

  it('a meeting question makes no provider call and says a model is needed', async () => {
    const seen: LlmRequest[] = [];
    const c = collect();
    await askQuestion({ projectId: 'p1', question, heard: [question], sink: c.sink }, depsWith('   ', seen));
    expect(seen).toHaveLength(0);
    expect(c.out.done).toBeNull();
    expect(c.out.error).toBe(modelNeededSentence('rec'));
  });

  it('with a model the same question is answered', async () => {
    const seen: LlmRequest[] = [];
    const c = collect();
    await askQuestion({ projectId: 'p1', question, sink: c.sink }, depsWith('m', seen));
    expect(seen).toHaveLength(1);
    expect(c.out.error).toBeNull();
  });
});

describe('llmGap with an empty model', () => {
  const gapFor = (provider: string, model: string, key: boolean) => {
    const deps: NotesDeps = {
      project: () => undefined,
      openStore: () => null,
      provider: () => provider,
      // A cloud provider writes notes with its own table model, so llm() is usable whatever the answer model is.
      llm: () =>
        key || provider === 'ollama'
          ? { provider: provider as 'anthropic', model: 'notes-model', apiKey: key ? 'secret' : null, pricing: 'known' }
          : null,
      hasKey: () => key,
      answerModel: () => model,
      isIndexing: () => false,
      meetingActive: () => false,
    };
    return new NotesService(deps).llmGap();
  };

  for (const provider of ['anthropic', 'openai', 'gemini', 'ollama', 'openai-compatible']) {
    it(`${provider}: an empty answer model needs a model`, () => {
      expect(gapFor(provider, '', true)?.needs).toBe('model');
      expect(gapFor(provider, '  ', true)?.needs).toBe('model');
    });
  }

  it('a chosen model leaves no gap, and a missing key still comes first', () => {
    expect(gapFor('anthropic', 'claude-sonnet-5-5', true)).toBeNull();
    expect(gapFor('anthropic', '', false)?.needs).toBe('key');
  });
});
