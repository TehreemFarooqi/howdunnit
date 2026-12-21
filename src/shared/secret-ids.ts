import { accountAvailable } from './flavour';
import { CLOUD_PROVIDER_IDS } from './providers';
import { KEYED_CUSTOM_ADDRESS_IDS } from './provider-endpoints';
import { KEYED_STT_IDS } from './stt-providers';

/** The shape `z.enum` accepts: at least one id. */
type NonEmptyIds = readonly [string, ...string[]];

function nonEmpty(ids: readonly string[]): NonEmptyIds {
  const [first, ...rest] = ids;
  if (first === undefined) throw new Error('No provider keeps a key.');
  return [first, ...rest];
}

// The key store accepts exactly these ids; IPC validates against the same list.
export const SECRET_IDS: NonEmptyIds = nonEmpty([...CLOUD_PROVIDER_IDS, ...KEYED_STT_IDS, ...KEYED_CUSTOM_ADDRESS_IDS]);

/**
 * The key slots a page may write or ask about. The Store build offers no provider that takes a key (answers and speech go through the
 * Howdunnit account), so it has none; the GitHub build has every slot. The account's own token is in neither list: only main writes it.
 */
export const PAGE_SECRET_IDS: readonly string[] = accountAvailable() ? [] : SECRET_IDS;
