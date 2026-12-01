import type { AddressSpec } from './types';

export const openaiCompatibleSpec = {
  kind: 'address',
  settingsKey: 'openaiCompatible',
  id: 'openai-compatible',
  displayName: 'OpenAI-compatible endpoint',
  defaultAddress: '',
  defaultLabel: 'OpenAI-compatible',
  keyed: true,
  pricing: 'unknown',
  field: {
    label: 'Base URL',
    placeholder: 'http://localhost:1234/v1',
    hint: 'Examples: http://localhost:1234/v1 (LM Studio) or https://openrouter.ai/api/v1. Changing the URL removes the stored key for this endpoint; enter it again.',
  },
} as const satisfies AddressSpec;
