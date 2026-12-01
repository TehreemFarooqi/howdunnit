// Content security policy for every renderer page. Scripts and styles come from
// the page's own bundle only; no network, no plugins, no forms, no inline script.
export const PROD_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** Dev server only: Vite's React refresh preamble is an inline module script, its CSS updates use inline styles, and HMR uses a websocket. */
export function devCsp(prod: string = PROD_CSP): string {
  return prod
    .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
    .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
    .replace("connect-src 'none'", "connect-src 'self' ws://localhost:* http://localhost:*");
}
