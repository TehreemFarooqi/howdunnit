import { accountAvailable } from './flavour';

/**
 * Meetings listen through the Howdunnit account in the Store build, which offers no other way: a meeting needs no transcription key, and
 * main asks the account server for a pass for each audio stream. The GitHub build's meetings work with the user's own keys.
 */
export const listensThroughAccount = (): boolean => accountAvailable();

/** A lower-case UUID: the one form of a meeting id sent to the account server and of the session id it answers with. */
export const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
