import { effectiveAddress, endpointOf } from '../../../shared/provider-endpoints';
import { specOf } from '../../../shared/providers';
import type { Settings } from '../../../shared/types';
import type { ProviderContext } from '../llm/provider';
import { getSecret } from './secrets';

/** How often a model call may be retried. Unset leaves the SDK's own number; services/registry.ts sets it once at start, before any call. */
let maxRetries: number | undefined;

export function setMaxRetries(n: number | undefined): void {
  maxRetries = n;
}

/** Resolve the per-provider context (key + endpoint) from settings and the key store. */
export function providerContext(id: string, settings: Settings): Omit<ProviderContext, 'signal'> {
  const spec = specOf(id);
  const baseURL = effectiveAddress(id, endpointOf(settings, id) ?? '') || undefined;
  // No base URL means no key: the SDK would otherwise fall back to a host from its environment.
  if (spec?.kind === 'address' && spec.keyed && !baseURL) return { apiKey: null, baseURL };
  return { apiKey: getSecret(id), baseURL, ...(maxRetries !== undefined ? { maxRetries } : {}) };
}
