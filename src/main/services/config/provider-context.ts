import { effectiveAddress, endpointOf } from '../../../shared/provider-endpoints';
import { isAccountProviderId, specOf } from '../../../shared/providers';
import type { Settings } from '../../../shared/types';
import type { ProviderContext } from '../llm/provider';
import { readAccountToken } from '../account/account-token';
import { accountHost } from './account-host';
import { getSecret } from './secrets';

/** How often a model call may be retried. Unset leaves the SDK's own number; services/registry.ts sets it once at start, before any call. */
let maxRetries: number | undefined;

export function setMaxRetries(n: number | undefined): void {
  maxRetries = n;
}

/** Resolve the per-provider context (key + endpoint) from settings and the key store. */
export function providerContext(id: string, settings: Settings): Omit<ProviderContext, 'signal'> {
  // The account's address is the build's own, never a setting, and its token is returned only for the origin that issued it.
  // This is the only way the host reaches the account vendors.
  if (isAccountProviderId(id)) {
    const host = accountHost();
    return { apiKey: readAccountToken(host), baseURL: host, ...(maxRetries !== undefined ? { maxRetries } : {}) };
  }
  const spec = specOf(id);
  const baseURL = effectiveAddress(id, endpointOf(settings, id) ?? '') || undefined;
  // No base URL means no key: the SDK would otherwise fall back to a host from its environment.
  if (spec?.kind === 'address' && spec.keyed && !baseURL) return { apiKey: null, baseURL };
  return { apiKey: getSecret(id), baseURL, ...(maxRetries !== undefined ? { maxRetries } : {}) };
}
