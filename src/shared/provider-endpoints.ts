// Which providers are called at an address the user typed, and where that address lives in the settings. Pure: no Electron, no I/O,
// so the main process and the settings screen read it the same way.

import { PROVIDER_SPECS, specOf, type CustomAddressProviderId } from './providers';

type AddressSpecs = Extract<(typeof PROVIDER_SPECS)[number], { kind: 'address' }>;
/** The keys of `settings.llm.endpoints`: one per address provider, from its descriptor. */
export type EndpointKey = AddressSpecs['settingsKey'];

/** What `settings.llm.endpoints` holds: each address provider's address under its settings key, with the endpoint's name when its descriptor has a default one. */
export type EndpointsSettings = {
  [S in AddressSpecs as S['settingsKey']]: S extends { defaultLabel: string }
    ? { baseURL: string; label: string }
    : { baseURL: string };
};
/** The addresses alone, for code that reads where a call would go. */
export type EndpointAddresses = { readonly [K in EndpointKey]: { readonly baseURL: string } };

/** The providers called at an address the user types, in the order of the registry. */
export function addressSpecs(): AddressSpecs[] {
  return PROVIDER_SPECS.filter((s): s is AddressSpecs => s.kind === 'address');
}

function addressSpecOf(id: string): AddressSpecs | undefined {
  return addressSpecs().find((s) => s.id === id);
}

/** The addresses before the user sets any: each provider's default address, and its default name when it keeps one. */
export function defaultEndpoints(): EndpointsSettings {
  return Object.fromEntries(
    addressSpecs().map((s) => [
      s.settingsKey,
      'defaultLabel' in s ? { baseURL: s.defaultAddress, label: s.defaultLabel } : { baseURL: s.defaultAddress },
    ]),
  ) as EndpointsSettings;
}

export type { CustomAddressProviderId };
export { OLLAMA_DEFAULT_URL, ollamaUrls } from './provider-specs/ollama';

type KeyedAddressProviderId = Extract<(typeof PROVIDER_SPECS)[number], { kind: 'address'; keyed: true }>['id'];

/** The custom-address providers that may hold a key. Their key belongs to the address it was saved for, so it is deleted when the address changes. */
export const KEYED_CUSTOM_ADDRESS_IDS: readonly KeyedAddressProviderId[] = PROVIDER_SPECS.flatMap((s) =>
  s.kind === 'address' && s.keyed ? [s.id] : [],
);

export const usesCustomAddress = (id: string): id is CustomAddressProviderId => specOf(id)?.kind === 'address';

interface EndpointSettings {
  llm: { endpoints: EndpointAddresses };
}
interface EndpointPatch {
  llm?: { endpoints?: { readonly [K in EndpointKey]?: { readonly baseURL?: string } } };
}

/** The address the user set for a provider, exactly as stored ('' when none), or null for a provider that has no address setting. */
export function endpointOf(settings: EndpointSettings, id: string): string | null {
  const spec = addressSpecOf(id);
  return spec ? settings.llm.endpoints[spec.settingsKey].baseURL : null;
}

/** The address a settings patch sets for a provider, or undefined when the patch leaves it alone (or the provider has none). */
export function endpointInPatch(patch: EndpointPatch, id: string): string | undefined {
  const spec = addressSpecOf(id);
  return spec ? patch.llm?.endpoints?.[spec.settingsKey]?.baseURL : undefined;
}

/** The address the app would actually call: the configured value, or the provider's default when it is empty. '' for a hosted provider, and for a provider with no default and none set (it makes no call then). Never a key. */
export function effectiveAddress(id: string, configured: string): string {
  const spec = specOf(id);
  return spec?.kind === 'address' ? configured.trim() || spec.defaultAddress : '';
}
