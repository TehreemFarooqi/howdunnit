import type { PROVIDER_SPECS } from '../../../src/shared/providers';
import type { AddressSpec, HostedSpec, ProviderSpec } from '../../../src/shared/provider-specs/types';
// A hosted provider must name a model for every role: this must not compile.
// prettier-ignore
// @ts-expect-error notes and extract are missing
export const incomplete: HostedSpec = { kind: 'hosted', id: 'x', displayName: 'X', host: 'https://x', apiPath: '/v1', envKey: 'X_KEY', models: { answer: 'a', question: 'q' } };

// A spec written straight into a list checked the way PROVIDER_SPECS is checked must be complete as well: this must not compile.
export const inList = [
  // prettier-ignore
  // @ts-expect-error notes and extract are missing
  { kind: 'hosted', id: 'x', displayName: 'X', host: 'https://x', apiPath: '/v1', envKey: 'X_KEY', models: { answer: 'a', question: 'q' } },
] as const satisfies readonly ProviderSpec[];

// Every entry of the registry is a complete spec.
export const everySpecComplete: (typeof PROVIDER_SPECS)[number] extends ProviderSpec ? true : never = true;

// Whether an address change removes the stored key follows from `keyed` alone: a descriptor cannot carry a second flag that could disagree.
export const oneKeyRule: AddressSpec = {
  kind: 'address',
  settingsKey: 'x',
  id: 'x',
  displayName: 'X',
  defaultAddress: '',
  keyed: true,
  pricing: 'unknown',
  // @ts-expect-error there is no separate flag for removing the key
  field: { label: 'X', hint: 'X', removesKeyOnChange: false },
};
