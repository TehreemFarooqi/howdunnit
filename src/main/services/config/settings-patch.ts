import { KEYED_CUSTOM_ADDRESS_IDS, endpointInPatch, endpointOf } from '../../../shared/provider-endpoints';
import type { DeepPartial, Settings } from '../../../shared/types';
import { trackConfigWrite } from './config-writes';
import { setSecret } from './secrets';
import { settings } from './settings';

function normalizeUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).href.replace(/\/+$/, '');
  } catch {
    return trimmed;
  }
}

/**
 * Applies an already-validated patch. If the OpenAI-compatible base URL changes,
 * the stored OpenAI-compatible key is deleted BEFORE the new URL is saved, so a
 * compromised renderer cannot make main send that key to a host of its choosing.
 * If the delete fails, the patch is not applied. The whole patch counts as a write in progress until it is saved (config-writes.ts).
 */
export function applySettingsPatch(patch: DeepPartial<Settings>): Promise<Settings> {
  return trackConfigWrite(applyPatch(patch));
}

async function applyPatch(patch: DeepPartial<Settings>): Promise<Settings> {
  for (const id of KEYED_CUSTOM_ADDRESS_IDS) {
    const next = endpointInPatch(patch, id);
    if (next === undefined) continue;
    const current = endpointOf(settings().assertSaveable(), id) ?? '';
    if (normalizeUrl(next) !== normalizeUrl(current)) await setSecret(id, '');
  }
  return settings().set(patch);
}
