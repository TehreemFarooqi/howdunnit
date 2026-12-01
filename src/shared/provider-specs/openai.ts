import type { HostedSpec } from './types';

export const openaiSpec = {
  kind: 'hosted',
  id: 'openai',
  displayName: 'OpenAI',
  host: 'https://api.openai.com',
  apiPath: '/v1',
  envKey: 'OPENAI_API_KEY',
  models: { answer: 'gpt-6.1-terra', question: 'gpt-6-luna', notes: 'gpt-6.2-sol', extract: 'gpt-6-luna' },
} as const satisfies HostedSpec;
