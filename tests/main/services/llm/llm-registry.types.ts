import type { LlmProvider } from '../../../../src/main/services/llm/provider';
import type { BuiltInLlmProviders } from '../../../../src/main/services/llm/registry';

declare const anthropic: LlmProvider<'anthropic'>;
declare const openai: LlmProvider<'openai'>;
declare const gemini: LlmProvider<'gemini'>;
declare const ollama: LlmProvider<'ollama'>;
declare const compatible: LlmProvider<'openai-compatible'>;
declare const account: LlmProvider<'howdunnit'>;

export const complete: BuiltInLlmProviders = {
  anthropic,
  openai,
  gemini,
  ollama,
  'openai-compatible': compatible,
  howdunnit: account,
};

// A provider with a descriptor and no vendor must not compile.
// prettier-ignore
// @ts-expect-error the OpenAI-compatible vendor is missing
export const missing: BuiltInLlmProviders = { anthropic, openai, gemini, ollama, howdunnit: account };

// A vendor filed under another provider's id must not compile.
// prettier-ignore
// @ts-expect-error the Ollama entry is the Anthropic vendor
export const swapped: BuiltInLlmProviders = { anthropic, openai, gemini, ollama: anthropic, 'openai-compatible': compatible, howdunnit: account };
