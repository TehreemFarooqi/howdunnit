import { accountAvailable } from './flavour';
import { isAccountProviderId } from './providers';

/**
 * Meetings listen through the Howdunnit account: only in the Store build, and only while answers use the account. Then a meeting needs no
 * transcription key, and main asks the account server for a pass for each audio stream. Everywhere else meetings work as with own keys.
 */
export const listensThroughAccount = (llmProvider: string): boolean =>
  accountAvailable() && isAccountProviderId(llmProvider);

/** A lower-case UUID: the one form of a meeting id sent to the account server and of the session id it answers with. */
export const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
