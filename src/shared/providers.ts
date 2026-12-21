// The one registry of LLM providers. Every union, list and table about providers elsewhere is derived from here.
import { anthropicSpec } from './provider-specs/anthropic';
import { openaiSpec } from './provider-specs/openai';
import { geminiSpec } from './provider-specs/gemini';
import { ollamaSpec } from './provider-specs/ollama';
import { openaiCompatibleSpec } from './provider-specs/openai-compatible';
import { howdunnitSpec } from './provider-specs/howdunnit';
import { accountAvailable } from './flavour';
import type { HostedSpec, ProviderSpec } from './provider-specs/types';

/** Every provider the app can send a model call to, in the order the settings list them. */
export const PROVIDER_SPECS = [
  anthropicSpec,
  openaiSpec,
  geminiSpec,
  ollamaSpec,
  openaiCompatibleSpec,
  howdunnitSpec,
] as const satisfies readonly ProviderSpec[];

export type ProviderId = (typeof PROVIDER_SPECS)[number]['id'];
/** The hosted providers: a fixed host and a key, no address the user types. */
export type CloudProviderId = Extract<(typeof PROVIDER_SPECS)[number], { kind: 'hosted' }>['id'];
/** The account provider: reached through a signed-in account, with no key the user types. */
export type AccountProviderId = Extract<(typeof PROVIDER_SPECS)[number], { kind: 'account' }>['id'];
/** Providers whose destination is an address the user types. */
export type CustomAddressProviderId = Extract<(typeof PROVIDER_SPECS)[number], { kind: 'address' }>['id'];

/** The provider a fresh install answers with. Its answer model is the default model. */
export const DEFAULT_PROVIDER: CloudProviderId = anthropicSpec.id;

export const PROVIDER_IDS: readonly ProviderId[] = PROVIDER_SPECS.map((s) => s.id);
export const CLOUD_PROVIDER_IDS: readonly CloudProviderId[] = PROVIDER_SPECS.flatMap((s) =>
  s.kind === 'hosted' ? [s.id] : [],
);

/** The spec of a provider id, or undefined for a string that is not one (a test double's id, for instance). */
export function specOf(id: string): ProviderSpec | undefined {
  return (PROVIDER_SPECS as readonly ProviderSpec[]).find((s) => s.id === id);
}

export function hostedSpec(id: CloudProviderId): HostedSpec {
  const spec = specOf(id);
  if (spec?.kind !== 'hosted') throw new Error(`not a hosted provider: ${id}`);
  return spec;
}

export const isProviderId = (id: string): id is ProviderId => specOf(id) !== undefined;
export const isCloudProviderId = (id: string): id is CloudProviderId => specOf(id)?.kind === 'hosted';
export const isAccountProviderId = (id: string): id is AccountProviderId => specOf(id)?.kind === 'account';

/** The providers this build offers: the Store build only the account provider, the GitHub build every provider but it. */
export function availableProviderIds(): readonly ProviderId[] {
  const store = accountAvailable();
  return PROVIDER_IDS.filter((id) => isAccountProviderId(id) === store);
}

/** The provider a fresh install of this build answers with: the account in the Store build, `DEFAULT_PROVIDER` in the GitHub build. */
export function buildDefaultProvider(): ProviderId {
  return accountAvailable() ? howdunnitSpec.id : DEFAULT_PROVIDER;
}
