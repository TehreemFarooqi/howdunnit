import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/constants';
import {
  OLLAMA_DEFAULT_URL,
  endpointInPatch,
  endpointOf,
  ollamaUrls,
  usesCustomAddress,
} from '../../src/shared/provider-endpoints';

const settings = (ollama: string, baseURL: string) => ({
  llm: { endpoints: { ollama: { baseURL: ollama }, openaiCompatible: { baseURL } } },
});

describe('provider endpoints', () => {
  it('only ollama and openai-compatible have an address the user sets', () => {
    expect(['anthropic', 'openai', 'gemini', 'ollama', 'openai-compatible'].filter(usesCustomAddress)).toEqual([
      'ollama',
      'openai-compatible',
    ]);
  });
  it('reads the address from where each provider keeps it', () => {
    const s = settings('http://o:1', 'http://c:2/v1');
    expect(endpointOf(s, 'ollama')).toBe('http://o:1');
    expect(endpointOf(s, 'openai-compatible')).toBe('http://c:2/v1');
    expect(endpointOf(s, 'anthropic')).toBeNull();
    expect(endpointOf(settings('', ''), 'openai-compatible')).toBe('');
  });
  it('reads the address a patch sets', () => {
    expect(
      endpointInPatch({ llm: { endpoints: { openaiCompatible: { baseURL: 'http://x' } } } }, 'openai-compatible'),
    ).toBe('http://x');
    expect(endpointInPatch({ llm: { endpoints: { ollama: { baseURL: 'http://y' } } } }, 'ollama')).toBe('http://y');
    expect(endpointInPatch({ llm: {} }, 'ollama')).toBeUndefined();
    expect(endpointInPatch({}, 'openai-compatible')).toBeUndefined();
    expect(endpointInPatch({ llm: { endpoints: { ollama: { baseURL: 'http://y' } } } }, 'anthropic')).toBeUndefined();
  });
  it('the default settings use the one default Ollama address', () => {
    expect(DEFAULT_SETTINGS.llm.endpoints.ollama.baseURL).toBe(OLLAMA_DEFAULT_URL);
    expect(OLLAMA_DEFAULT_URL).toBe('http://localhost:11434');
  });
  it('gives the native and the OpenAI-style Ollama address from whatever was typed', () => {
    for (const typed of [
      'http://h:11434',
      'http://h:11434/',
      'http://h:11434/v1',
      'http://h:11434/v1/',
      'http://h:11434/V1',
    ]) {
      expect(ollamaUrls(typed)).toEqual({ native: 'http://h:11434', openAi: 'http://h:11434/v1' });
    }
  });
});
