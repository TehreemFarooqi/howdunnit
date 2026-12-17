import { noteAccountResponse } from '../account/refusal-watch';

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
