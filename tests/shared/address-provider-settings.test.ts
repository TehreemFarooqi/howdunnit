import { describe, expect, it, vi } from 'vitest';
import type * as Providers from '../../src/shared/providers';
import type { AddressSpec, ProviderSpec } from '../../src/shared/provider-specs/types';

// A provider called at an address the user types keeps that address in the settings under its descriptor's key. Here a third such
// provider is added to the registry, as a new descriptor file would add it: its address must be kept by the stored-file reader and
// accepted by the settings patch, and the defaults must hold it, without any other file naming its key.
const extra = {
  kind: 'address',
  settingsKey: 'lanServer',
  id: 'lan-server',
  displayName: 'LAN server',
  defaultAddress: 'http://lan:8080',
  keyed: false,
  pricing: 'free',
  field: { label: 'LAN server endpoint', hint: 'A server on this network.' },
} as const satisfies AddressSpec;

vi.mock('../../src/shared/providers', async (importOriginal) => {
  const real = await importOriginal<typeof Providers>();
  return { ...real, PROVIDER_SPECS: [...real.PROVIDER_SPECS, extra] };
});

const { PROVIDER_SPECS } = await import('../../src/shared/providers');
const { sanitizeStoredSettings, settingsPatchSchema } = await import('../../src/shared/settings-schema');
const { DEFAULT_SETTINGS } = await import('../../src/shared/constants');

const addressSpecs = (PROVIDER_SPECS as readonly ProviderSpec[]).filter((s): s is AddressSpec => s.kind === 'address');

describe('every address provider has its place in the settings', () => {
  it('the test registry holds the added provider', () => {
    expect(addressSpecs.map((s) => s.settingsKey)).toEqual(['ollama', 'openaiCompatible', 'lanServer']);
  });

  for (const spec of addressSpecs) {
    describe(spec.id, () => {
      const endpoints = { [spec.settingsKey]: { baseURL: 'http://box:1234' } };

      it('a stored address is kept when the file is read', () => {
        const out = sanitizeStoredSettings({ llm: { endpoints } }) as {
          llm?: { endpoints?: Record<string, { baseURL?: string }> };
        };
        expect(out.llm?.endpoints?.[spec.settingsKey]?.baseURL).toBe('http://box:1234');
      });

      it('the settings patch accepts the address', () => {
        expect(settingsPatchSchema.safeParse({ llm: { endpoints } }).success).toBe(true);
      });

      it('the defaults hold the descriptor default', () => {
        const defaults = DEFAULT_SETTINGS.llm.endpoints as unknown as Record<string, { baseURL: string }>;
        expect(defaults[spec.settingsKey]?.baseURL).toBe(spec.defaultAddress);
      });
    });
  }
});
