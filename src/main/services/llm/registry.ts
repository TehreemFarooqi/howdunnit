import { availableProviderIds, type ProviderId } from '../../../shared/providers';
import type { ProviderInfo } from '../../../shared/types';
import type { LlmProvider } from './provider';
import { anthropicProvider } from './anthropic';
import { openaiProvider, openaiCompatibleProvider } from './openai-like';
import { geminiProvider } from './gemini';
import { ollamaProvider } from './ollama';
import { howdunnitProvider } from './howdunnit';

// How to add a provider: docs/extending/llm-provider.md.

/** One vendor under each provider id. A provider with no vendor, or a vendor under another id, does not compile. */
export type BuiltInLlmProviders = { readonly [K in ProviderId]: LlmProvider<K> };

const BUILT_IN: BuiltInLlmProviders = {
  anthropic: anthropicProvider,
  openai: openaiProvider,
  gemini: geminiProvider,
  ollama: ollamaProvider,
  'openai-compatible': openaiCompatibleProvider,
  howdunnit: howdunnitProvider,
};

/** Providers added at run time, after the built-in ones. Only the end-to-end test build adds one. */
const registered: LlmProvider[] = [];

/** Every provider in the order the settings list them: the descriptors' order, then any registered at run time. */
function all(): LlmProvider[] {
  return [...availableProviderIds().map((id): LlmProvider => BUILT_IN[id]), ...registered];
}

export function getLlmProvider(id: string): LlmProvider {
  const p = all().find((p) => p.id === id);
  if (!p) throw new Error(`Unknown LLM provider: ${id}`);
  return p;
}

export function listLlmProviders(): ProviderInfo[] {
  return all().map(({ id, displayName, needsApiKey }) => ({ id, displayName, needsApiKey }));
}

/** Adds a provider once. Only the end-to-end test build uses it (tests/e2e/app/install.ts, through src/main/test-loader.ts). */
export function registerLlmProvider(p: LlmProvider): void {
  if (!all().includes(p)) registered.push(p);
}
