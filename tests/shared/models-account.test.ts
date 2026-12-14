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
  it('never keeps a stored model the account does not serve, and keeps one it does', () => {
    for (const stored of ['claude-opus-5-5', 'gpt-6.2-sol', 'something-unknown']) {
      expect(storedModel('howdunnit', stored)).toBe('claude-sonnet-5-5');
      expect(notesModelFor('howdunnit', stored)).toBe('claude-sonnet-5-5');
      expect(questionModelFor('howdunnit', stored)).toBe('claude-haiku-5-5');
      expect(extractModelFor('howdunnit', stored)).toBe('claude-haiku-5-5');
    }
    expect(storedModel('howdunnit', 'claude-haiku-5-5')).toBe('claude-haiku-5-5');
    expect(storedModel('howdunnit', 'claude-sonnet-5-5')).toBe('claude-sonnet-5-5');
  });
  it('leaves keyed and address providers as they were', () => {
    expect(storedModel('anthropic', 'claude-opus-5-5')).toBe('claude-opus-5-5');
    expect(storedModel('ollama', 'llama3')).toBe('llama3');
    expect(questionModelFor('anthropic', 'x')).toBe('claude-haiku-5-5');
    expect(roleModelsOf('ollama')).toBeNull();
    expect(questionModelFor('ollama', 'llama3')).toBe('llama3');
  });
});
