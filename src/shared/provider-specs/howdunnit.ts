import type { AccountSpec } from './types';

/** The Howdunnit account: our server forwards the app's Claude requests with our key. Store build only (shared/flavour.ts). */
export const howdunnitSpec = {
  kind: 'account',
  id: 'howdunnit',
  displayName: 'Howdunnit account',
  host: 'https://api.howdunnit.com',
  apiPath: '/v1',
  models: {
    answer: 'claude-sonnet-5-5',
    question: 'claude-haiku-5-5',
    notes: 'claude-sonnet-5-5',
    extract: 'claude-haiku-5-5',
  },
} as const satisfies AccountSpec;
