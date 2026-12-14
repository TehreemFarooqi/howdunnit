import { describe, expect, it } from 'vitest';
import {
  defaultAnswerModel,
  extractModelFor,
  notesModelFor,
  questionModelFor,
  roleModelsOf,
  storedModel,
} from '../../src/shared/models';

describe('role models of the account provider', () => {
  it('uses the account spec table for every role, not the answer model', () => {
    expect(defaultAnswerModel('howdunnit')).toBe('claude-sonnet-5-5');
    expect(questionModelFor('howdunnit', 'claude-sonnet-5-5')).toBe('claude-haiku-5-5');
    expect(extractModelFor('howdunnit', 'claude-sonnet-5-5')).toBe('claude-haiku-5-5');
    expect(notesModelFor('howdunnit', 'anything')).toBe('claude-sonnet-5-5');
    expect(storedModel('howdunnit', '')).toBe('claude-sonnet-5-5');
  });
  it('leaves keyed and address providers as they were', () => {
    expect(questionModelFor('anthropic', 'x')).toBe('claude-haiku-5-5');
    expect(roleModelsOf('ollama')).toBeNull();
    expect(questionModelFor('ollama', 'llama3')).toBe('llama3');
  });
});
