import type { AddressSpec } from './types';

export const ollamaSpec = {
  kind: 'address',
  settingsKey: 'ollama',
  id: 'ollama',
  displayName: 'Ollama',
  defaultAddress: 'http://localhost:11434',
  keyed: false,
  pricing: 'free',
  field: {
    label: 'Ollama endpoint',
    hint: 'No account or API key needed. At the default address it runs on this PC.',
  },
} as const satisfies AddressSpec;

/** The address Ollama is called at when the setting is empty. */
export const OLLAMA_DEFAULT_URL = ollamaSpec.defaultAddress;

/**
 * The two forms of an Ollama address: `native` for its own API (`/api/chat`) and `openAi` for its OpenAI-style one (`/v1/chat/completions`).
 * Trailing slashes and a `/v1` the user may have typed are dropped first, so both forms are built from the bare server address.
 */
export function ollamaUrls(address: string): { native: string; openAi: string } {
  const native = address.replace(/\/+$/, '').replace(/\/v1$/i, '').replace(/\/+$/, '');
  return { native, openAi: `${native}/v1` };
}
