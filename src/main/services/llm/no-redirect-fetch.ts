/**
 * Every request that carries the account session token goes through this: a redirect fails the request instead of sending the
 * token on to whatever origin the `Location` header names.
 */
export const noRedirectFetch: typeof fetch = (input, init) => fetch(input, { ...init, redirect: 'error' });
