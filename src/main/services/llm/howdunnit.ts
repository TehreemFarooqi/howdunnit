import { howdunnitSpec } from '../../../shared/provider-specs/howdunnit';
import type { LlmEvent, ModelInfo, VerifyResult } from '../../../shared/types';
import type { LlmProvider } from './provider';

// The Howdunnit account vendor. Temporary: the real one (sign-in token, our gateway) replaces it in a later task.
export const howdunnitProvider: LlmProvider<typeof howdunnitSpec.id> = {
  id: howdunnitSpec.id,
  displayName: howdunnitSpec.displayName,
  needsApiKey: false,
  capabilities: {
    nativeCitations: true,
    promptCaching: true,
    streaming: true,
    toolUse: true,
    strictTools: true,
    cachedAgentSteps: true,
    storeOptOut: false,
  },
  async listModels(): Promise<ModelInfo[]> {
    return [...new Set(Object.values(howdunnitSpec.models))].map((id) => ({ id }));
  },
  async verify(): Promise<VerifyResult> {
    return { ok: false, message: 'Not signed in' };
  },
  // eslint-disable-next-line require-yield
  async *stream(): AsyncGenerator<LlmEvent> {
    throw new Error('not built yet');
  },
};
