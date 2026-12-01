import { describe, expect, it } from 'vitest';
import { NOTES_MODELS, notesModelFor } from '../../src/shared/models';
import { estimateCost, pricingOf } from '../../src/main/services/llm/prices';

describe('notes model per provider', () => {
  it('uses the table for cloud providers and the user model for local ones', () => {
    expect(notesModelFor('anthropic', 'whatever')).toBe('claude-sonnet-5-5');
    expect(notesModelFor('openai', '')).toBe(NOTES_MODELS.openai);
    expect(notesModelFor('gemini', '')).toBe(NOTES_MODELS.gemini);
    expect(notesModelFor('ollama', 'qwen3:14b')).toBe('qwen3:14b');
    expect(notesModelFor('ollama', '')).toBeNull();
    expect(notesModelFor('openai-compatible', 'm')).toBe('m');
    expect(notesModelFor('openai-compatible', '')).toBeNull();
  });

  it('every notes model has a price', () => {
    for (const m of Object.values(NOTES_MODELS)) expect(estimateCost(m, 1000, 1000), m).not.toBeNull();
  });
});

describe('pricingOf', () => {
  it('classifies by provider and price table', () => {
    expect(pricingOf('ollama', 'x')).toBe('free');
    expect(pricingOf('openai-compatible', 'x')).toBe('unknown');
    expect(pricingOf('openai', NOTES_MODELS.openai)).toBe('known');
    expect(pricingOf('openai', 'no-such-model')).toBe('unknown');
  });
});

describe('the role models of each provider', () => {
  it('is one table: notes writer, answers, question call and decision extraction', async () => {
    const m = await import('../../src/shared/models');
    expect(m.NOTES_MODELS).toEqual({
      anthropic: 'claude-sonnet-5-5',
      openai: 'gpt-6.2-sol',
      gemini: 'gemini-4-hydrogen',
    });
    expect(m.DEFAULT_ANSWER_MODELS).toEqual({
      anthropic: 'claude-sonnet-5-5',
      openai: 'gpt-6.1-terra',
      gemini: 'gemini-4-hydrogen',
    });
    expect(m.DEFAULT_QUESTION_MODELS).toEqual({
      anthropic: 'claude-haiku-5-5',
      openai: 'gpt-6-luna',
      gemini: 'gemini-3.5-flash-lite',
    });
    expect(m.EXTRACT_MODELS).toEqual(m.DEFAULT_QUESTION_MODELS);
    expect(m.ROLE_MODELS.question).toBe('claude-haiku-5-5');
  });

  it('every role model has a price', async () => {
    const m = await import('../../src/shared/models');
    for (const t of [m.NOTES_MODELS, m.DEFAULT_ANSWER_MODELS, m.DEFAULT_QUESTION_MODELS, m.EXTRACT_MODELS])
      for (const id of Object.values(t)) expect(estimateCost(id, 1000, 1000), id).not.toBeNull();
  });

  it('is the provider table, else the answer model; there is no setting for it', async () => {
    const { questionModelFor } = await import('../../src/shared/models');
    expect(questionModelFor('anthropic', 'answer-m')).toBe('claude-haiku-5-5');
    expect(questionModelFor('openai', 'gpt-x')).toBe('gpt-6-luna');
    expect(questionModelFor('gemini', 'g')).toBe('gemini-3.5-flash-lite');
    expect(questionModelFor('ollama', 'qwen3:14b')).toBe('qwen3:14b');
    expect(questionModelFor('ollama', '')).toBeNull();
  });
});
