import type { HostedSpec } from './types';

export const geminiSpec = {
  kind: 'hosted',
  id: 'gemini',
  displayName: 'Google (Gemini)',
  host: 'https://generativelanguage.googleapis.com',
  apiPath: '/v1beta',
  envKey: 'GEMINI_API_KEY',
  models: {
    answer: 'gemini-4-hydrogen',
    question: 'gemini-3.5-flash-lite',
    notes: 'gemini-4-hydrogen',
    extract: 'gemini-3.5-flash-lite',
  },
} as const satisfies HostedSpec;
