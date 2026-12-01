import type { SttProviderInfo } from '../../../shared/types';
import type { SttProvider } from './provider';
import { deepgramProvider } from './deepgram';

// Register STT vendors here.
const providers: SttProvider[] = [deepgramProvider];

export function getSttProvider(id: string): SttProvider {
  const p = providers.find((p) => p.id === id);
  if (!p) throw new Error(`Unknown STT provider: ${id}`);
  return p;
}

export function listSttProviders(): SttProviderInfo[] {
  return providers.map(({ id, name, displayName, needsApiKey }) => ({ id, name, displayName, needsApiKey }));
}

/** Adds a provider once. Only the end-to-end test build uses it (tests/e2e/app/install.ts, through src/main/test-loader.ts). */
export function registerSttProvider(p: SttProvider): void {
  if (!providers.includes(p)) providers.push(p);
}
