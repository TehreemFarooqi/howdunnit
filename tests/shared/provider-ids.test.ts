import { describe, expect, it } from 'vitest';
import {
  CLOUD_PROVIDER_IDS,
  PROVIDER_IDS,
  availableProviderIds,
  isAccountProviderId,
  isCloudProviderId,
  isProviderId,
  specOf,
} from '../../src/shared/providers';
import { SECRET_IDS } from '../../src/shared/secret-ids';
import { listLlmProviders } from '../../src/main/services/llm/registry';

describe('provider ids', () => {
  it('lists every provider once, and the registry has exactly the ones this build offers', () => {
    expect(new Set(PROVIDER_IDS).size).toBe(PROVIDER_IDS.length);
    expect(
      listLlmProviders()
        .map((p) => p.id)
        .sort(),
    ).toEqual(
      availableProviderIds()
        .filter((id) => !isAccountProviderId(id))
        .sort(),
    );
    // The test build is the GitHub build: no account provider is offered.
    expect(availableProviderIds()).toEqual(PROVIDER_IDS.filter((id) => !isAccountProviderId(id)));
  });
  it('the settings list each provider under its descriptor name, and only the cloud providers need a key', () => {
    for (const p of listLlmProviders()) expect(p.displayName).toBe(specOf(p.id)?.displayName);
    expect(
      listLlmProviders()
        .filter((p) => p.needsApiKey)
        .map((p) => p.id)
        .sort(),
    ).toEqual([...CLOUD_PROVIDER_IDS].sort());
  });
  it('the cloud ids are the providers with a fixed host', () => {
    expect([...CLOUD_PROVIDER_IDS].sort()).toEqual(['anthropic', 'gemini', 'openai']);
    for (const id of CLOUD_PROVIDER_IDS) expect(PROVIDER_IDS).toContain(id);
  });
  it('guards', () => {
    expect(isProviderId('ollama')).toBe(true);
    expect(isProviderId('fake')).toBe(false);
    expect(isCloudProviderId('gemini')).toBe(true);
    expect(isCloudProviderId('ollama')).toBe(false);
  });
  it('the key ids are the cloud providers, Deepgram and the OpenAI-compatible endpoint', () => {
    expect([...SECRET_IDS].sort()).toEqual([...CLOUD_PROVIDER_IDS, 'deepgram', 'openai-compatible'].sort());
  });
});
