// The shape of one provider's descriptor. A provider is one file of this shape plus its entries in the registry (../providers.ts);
// every list, union and table about providers is derived from the registry.

/** The model a hosted provider uses for each role. */
export interface RoleModels {
  answer: string;
  question: string;
  notes: string;
  extract: string;
}

interface SpecBase {
  id: string;
  displayName: string;
}

/** A provider with a fixed host and a key: the user types no address. */
export interface HostedSpec extends SpecBase {
  kind: 'hosted';
  /** The host, with no path. */
  host: string;
  /** The version path the API is served under. */
  apiPath: string;
  /** The environment variable a key is read from; unpackaged builds only. */
  envKey: string;
  models: RoleModels;
}

/** A provider called at an address the user types. */
export interface AddressSpec extends SpecBase {
  kind: 'address';
  /** Where the address is kept in the settings: `settings.llm.endpoints[settingsKey].baseURL`. The settings type, defaults and schema are built from it. */
  settingsKey: string;
  /** The address called when the setting is empty; '' when the provider makes no call without one. */
  defaultAddress: string;
  /** The name kept beside the address (`settings.llm.endpoints[settingsKey].label`) for a provider whose endpoint the user may name. */
  defaultLabel?: string;
  /** A key is kept for this provider; it belongs to the address it was saved for, so changing the address removes it. */
  keyed: boolean;
  pricing: 'free' | 'unknown';
  field: { label: string; placeholder?: string; hint: string };
}

/** A provider reached through a signed-in account: a fixed host, a session token kept by main, no key the user types. */
export interface AccountSpec extends SpecBase {
  kind: 'account';
  host: string;
  apiPath: string;
  models: RoleModels;
}

export type ProviderSpec = HostedSpec | AddressSpec | AccountSpec;
