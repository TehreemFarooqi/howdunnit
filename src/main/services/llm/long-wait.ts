// The Anthropic and OpenAI clients sleep through a refusal's `retry-after` before they try again. A person is waiting for these calls,
// and the answer's own time limit would end the sleep as "took too long". So a long wait is not slept: the refusal comes out at once.

/** The longest wait a live call sits out. */
const LONGEST_WAIT_MS = 3_000;

/** The wait a reply asks for, read as the two SDKs read it, or 0. */
function askedWaitMs(headers: Headers): number {
  const ms = parseFloat(headers.get('retry-after-ms') ?? '');
  if (!Number.isNaN(ms)) return ms;
  const after = headers.get('retry-after');
  if (after === null) return 0;
  const seconds = parseFloat(after);
  return (Number.isNaN(seconds) ? Date.parse(after) - Date.now() : seconds * 1000) || 0;
}

/** A rate limit, and a server that is busy: both may name a wait. */
const WAITING = new Set([429, 503, 529]);

/** `send`, with a refusal that asks for a long wait marked as not to be retried (the header both SDKs obey). */
export function failOnLongWait(send: typeof fetch): typeof fetch {
  return async (input, init) => {
    const res = await send(input, init);
    if (!WAITING.has(res.status) || askedWaitMs(res.headers) <= LONGEST_WAIT_MS) return res;
    const headers = new Headers(res.headers);
    headers.set('x-should-retry', 'false');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  };
}
