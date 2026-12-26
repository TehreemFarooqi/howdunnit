import type { VerifyResult } from '../../../shared/types';

/** A short, fixed message for a failed verify call. Upstream error text can echo the key or the request, so it is never returned. */
export function classifyVerifyError(err: unknown): string {
  const status = typeof err === 'object' && err !== null ? (err as { status?: unknown }).status : undefined;
  if (status === 401 || status === 403) return 'Invalid API key.';
  if (status === 429) return 'Rate limited by the provider.';
  if (typeof status === 'number') return `HTTP ${status}`;
  return 'Cannot reach the endpoint.';
}

/**
 * A cheap authenticated GET that says whether a key works, in the words every provider uses. The messages are fixed
 * sentences: upstream error text can echo the key or the request, so it is never returned.
 * A provider whose API answers in its own way gives `statusMessage` (a non-OK status) and `networkMessage` (a throw).
 */
export async function verifyByGet(o: {
  url: string;
  headers: Record<string, string>;
  fetch?: typeof fetch;
  hasKey: boolean;
  /** The provider, for the sentence of a call that could not be made. */
  name?: string;
  statusMessage?: (status: number, res: Response) => string | Promise<string>;
  networkMessage?: (err: unknown) => string;
}): Promise<VerifyResult> {
  if (!o.hasKey) return { ok: false, message: 'No API key set.' };
  try {
    const res = await (o.fetch ?? fetch)(o.url, { headers: o.headers });
    if (res.ok) return { ok: true };
    return { ok: false, message: await (o.statusMessage ?? defaultStatusMessage)(res.status, res) };
  } catch (err) {
    // The error's own text is not shown: it is in the runtime's words and can hold the address.
    const unreached = `${o.name ?? 'The server'} could not be reached. Check your internet connection.`;
    return { ok: false, message: o.networkMessage?.(err) ?? unreached };
  }
}

const defaultStatusMessage = (status: number): string => (status === 401 ? 'Invalid API key.' : `HTTP ${status}`);

/** The one line a failed model list leaves in the log: which provider and what kind of error, never the message, which can hold a key or a path. */
export function logListFailure(id: string, err: unknown): void {
  console.warn(`[models] ${id} list failed: ${err instanceof Error ? err.name : typeof err}`);
}

/** The same line for a list the provider refused: the status only, never the body, which can echo the key. */
export function logListStatus(id: string, status: number): void {
  console.warn(`[models] ${id} list failed: HTTP ${status}`);
}
