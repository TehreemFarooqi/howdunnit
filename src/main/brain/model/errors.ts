/** The code of a thrown value when it is a short constant such as ENOENT; anything else could hold paths or text. */
export function errorCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : undefined;
}

/** What a log may say about an error: its name, and its code when it is a short constant. Never its message, which can hold paths or text. */
export function errorTag(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  const code = errorCode(err);
  return code === undefined ? err.name : `${err.name} (${code})`;
}
