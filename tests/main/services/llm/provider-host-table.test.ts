import { describe, expect, it } from 'vitest';
import { HOSTS, PROVIDER_HOSTS, apiUrl } from '../../../../src/main/services/llm/hosts';
import { CLOUD_PROVIDER_IDS } from '../../../../src/shared/providers';

describe('provider host table', () => {
  it('has a host for every cloud provider and nothing else', () => {
    expect(Object.keys(HOSTS).sort()).toEqual([...CLOUD_PROVIDER_IDS].sort());
    expect(Object.keys(PROVIDER_HOSTS).sort()).toEqual([...CLOUD_PROVIDER_IDS].sort());
  });
  it("names each provider's API host", () => {
    expect(HOSTS).toEqual({
      anthropic: 'https://api.anthropic.com',
      openai: 'https://api.openai.com',
      gemini: 'https://generativelanguage.googleapis.com',
    });
  });
  it('derives the SDK base URLs from the hosts', () => {
    expect(PROVIDER_HOSTS).toEqual({
      anthropic: 'https://api.anthropic.com/v1',
      openai: 'https://api.openai.com/v1',
      gemini: 'https://generativelanguage.googleapis.com/v1beta',
    });
    for (const id of CLOUD_PROVIDER_IDS) expect(PROVIDER_HOSTS[id].startsWith(HOSTS[id])).toBe(true);
  });
  it('builds fetch URLs under the API path', () => {
    expect(apiUrl('anthropic', '/models?limit=1')).toBe('https://api.anthropic.com/v1/models?limit=1');
    expect(apiUrl('gemini', '/models?pageSize=1')).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
    );
  });
});
