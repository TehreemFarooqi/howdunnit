import type { HostedSpec } from './types';

export const anthropicSpec = {
  kind: 'hosted',
  id: 'anthropic',
  displayName: 'Anthropic (Claude)',
  host: 'https://api.anthropic.com',
  apiPath: '/v1',
  envKey: 'ANTHROPIC_API_KEY',
  models: {
    answer: 'claude-sonnet-5-5',
    question: 'claude-haiku-5-5',
    notes: 'claude-sonnet-5-5',
    extract: 'claude-haiku-5-5',
  },
} as const satisfies HostedSpec;
