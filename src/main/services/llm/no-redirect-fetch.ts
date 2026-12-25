import { noteAccountResponse } from './account-refusal-watch';

/**
 * Every request that carries the account session token goes through this: a redirect fails the request instead of sending the
 * token on to whatever origin the `Location` header names. A reply that refuses the session is passed on to the account watcher
 * (refusal-watch.ts), which has the account state read again; the caller still gets the whole reply.
 */
export const noRedirectFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, { ...init, redirect: 'error' });
  void noteAccountResponse(res);
  return res;
};

/**
 * How long a connection to the account server is kept without use. The turns of a meeting, each with its question check, are closer together.
 * The server was seen to keep one longer than this, so no request goes out on a connection the server is about to close.
 */
const KEEP_IDLE_MS = 90_000;

let kept: object | null = null;

/**
 * The connections of the live calls. Node's fetch has a pool that closes them after 4 seconds, and the class of that pool, undici's `Agent`,
 * takes another time. Node does not export the class, so it is taken from the pool itself, which exists once `Headers` has been read.
 */
function keptConnections(): object {
  if (!kept) {
    void globalThis.Headers;
    const pool = Reflect.get(globalThis, Symbol.for('undici.globalDispatcher.1')) as object;
    const Agent = pool.constructor as new (options: object) => object;
    kept = new Agent({ keepAliveTimeout: KEEP_IDLE_MS, keepAliveMaxTimeout: KEEP_IDLE_MS });
  }
  return kept;
}

/**
 * The same for the account's answers provider, which carries the calls a person waits for: the question check and the answer. With Node's 4
 * seconds, nearly every question of a meeting would first set up a new connection: two round trips to the server before a word is sent, and
 * a slow start for the answer's request.
 */
export const liveFetch: typeof fetch = (input, init) =>
  noRedirectFetch(input, { ...init, dispatcher: keptConnections() } as RequestInit);
