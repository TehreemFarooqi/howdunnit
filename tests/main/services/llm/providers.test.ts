import { describe, expect, it, vi } from 'vitest';
import type { LlmRequest } from '../../../../src/shared/types';

const h = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = {
      create: async (params: unknown) => {
        h.calls.push(params);
        return (async function* () {
          yield { type: 'message_stop' };
        })();
      },
    };
  },
}));

import { getLlmProvider } from '../../../../src/main/services/llm/registry';
import { anthropicProvider } from '../../../../src/main/services/llm/anthropic';
import { estimateCost } from '../../../../src/main/services/llm/prices';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';
import { DEFAULT_ANSWER_MODELS, ROLE_MODELS, defaultAnswerModel } from '../../../../src/shared/models';

describe('provider capabilities', () => {
  it('Anthropic has citations, caching and streaming; all others stream only', () => {
    expect(getLlmProvider('anthropic').capabilities).toEqual({
      nativeCitations: true,
      promptCaching: true,
      streaming: true,
      toolUse: true,
      strictTools: true,
      cachedAgentSteps: true,
      storeOptOut: false,
      promptChars: expect.any(Number),
    });
    const toolUse = { openai: true, gemini: true, ollama: 'per-model', 'openai-compatible': 'per-model' } as const;
    for (const [id, tu] of Object.entries(toolUse)) {
      expect(getLlmProvider(id).capabilities, id).toEqual({
        nativeCitations: false,
        promptCaching: false,
        streaming: true,
        toolUse: tu,
        strictTools: false,
        cachedAgentSteps: false,
        storeOptOut: id === 'openai',
        promptChars: expect.any(Number),
      });
    }
  });
});

describe('pinned model ids', () => {
  it('every pinned id is in the price table, so cost is never silently unknown', () => {
    for (const id of Object.values(ROLE_MODELS)) expect(estimateCost(id, 1000, 100), id).not.toBeNull();
  });

  it('every default model of a priced provider is in the price table', () => {
    const ids = [...Object.values(ROLE_MODELS), ...Object.values(DEFAULT_ANSWER_MODELS)];
    for (const id of new Set(ids)) expect(estimateCost(id, 1000, 100), id).not.toBeNull();
  });

  it('the default answer model is the pinned answer model', () => {
    expect(DEFAULT_SETTINGS.llm.model).toBe(ROLE_MODELS.answer);
  });

  it("a provider the user picks starts with its own default answer model, never another provider's id", () => {
    expect(DEFAULT_ANSWER_MODELS.anthropic).toBe(ROLE_MODELS.answer);
    expect(DEFAULT_ANSWER_MODELS.openai).not.toMatch(/^claude/);
    expect(DEFAULT_ANSWER_MODELS.gemini).not.toMatch(/^claude/);
    expect(defaultAnswerModel('ollama')).toBeNull(); // user-run servers have no default: the user chooses the model
    expect(defaultAnswerModel('openai-compatible')).toBeNull();
  });

  it('the settings fallback list labels the pinned answer model as the default', async () => {
    const models = await anthropicProvider.listModels({ apiKey: null });
    const labelled = models.filter((m) => /default/i.test(m.label ?? ''));
    expect(labelled.map((m) => m.id)).toEqual([ROLE_MODELS.answer]);
  });
});

describe('temperature is never sent to Claude models', () => {
  it('the streaming call omits it for every pinned model and for a stale model id', async () => {
    h.calls.length = 0;
    const models = [...new Set(Object.values(ROLE_MODELS)), 'claude-opus-5-5', 'claude-sonnet-4-6'];
    for (const model of models) {
      const req: LlmRequest = {
        system: [{ text: 'rules', cacheable: true }],
        messages: [{ role: 'user', content: 'q' }],
        model,
        maxTokens: 50,
      };
      for await (const event of anthropicProvider.stream(req, { apiKey: 'k', signal: new AbortController().signal })) {
        void event;
      }
    }
    expect(h.calls).toHaveLength(models.length);
    for (const call of h.calls) {
      expect(Object.keys(call as object)).not.toContain('temperature');
      expect(JSON.stringify(call)).not.toContain('temperature');
    }
  });
});
