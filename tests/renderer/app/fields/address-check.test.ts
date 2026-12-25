import { describe, expect, it } from 'vitest';
import { addressProblem } from '../../../../src/renderer/app/fields/address-check';

describe('an address typed in Settings or setup, before it is saved', () => {
  it.each([
    'localhost:1234/v1',
    '127.0.0.1:11434',
    'www.example.com',
    'ftp://host/v1',
    'http//host',
    'https://u:p@host',
    'http:// localhost:1234/v1',
    'http://localhost:1234/a path',
  ])('%s is refused in the field, with a sentence that says how an address starts', (typed) => {
    for (const key of ['ollama', 'openaiCompatible']) {
      const problem = addressProblem(key, typed);
      expect(problem).toContain('http://');
      expect(problem).toContain('https://');
    }
  });

  it.each(['http://localhost:1234/v1', 'https://openrouter.ai/api/v1'])('%s is saved', (typed) => {
    expect(addressProblem('openaiCompatible', typed)).toBeNull();
  });

  it('an empty address is saved only where the provider has no address of its own', () => {
    expect(addressProblem('openaiCompatible', '')).toBeNull();
    expect(addressProblem('ollama', '')).not.toBeNull();
  });
});
