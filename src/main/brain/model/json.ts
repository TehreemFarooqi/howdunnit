/** A stored value that is not what its column holds: the index file is damaged, or was written by something else. */
export class CorruptIndexError extends Error {
  constructor(readonly where: string) {
    super(`A stored value could not be read (${where}).`);
    this.name = 'CorruptIndexError';
  }
}

function parse(raw: unknown): { ok: true; value: unknown } | { ok: false } {
  if (typeof raw !== 'string') return { ok: false };
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
}

/** A JSON column that must be well formed: a bad one throws, as an unchecked parse did, but never returns a value of the wrong shape. */
export function readJson<T>(raw: unknown, isT: (v: unknown) => v is T, where: string): T {
  const p = parse(raw);
  if (!p.ok || !isT(p.value)) throw new CorruptIndexError(where);
  return p.value;
}

/** A JSON column where a bad value reads as `fallback`, as these columns always have. */
export function readJsonOr<T>(raw: unknown, isT: (v: unknown) => v is T, fallback: T): T {
  const p = parse(raw);
  return p.ok && isT(p.value) ? p.value : fallback;
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** What every stored session row has, since the first version that stored one; the rest of a row is read only where it is present. */
export interface StoredSession {
  sessionId: string;
  inProjectDir: boolean;
  included: boolean;
  cwds: string[];
}
export const isSessionInfo = (v: unknown): v is StoredSession =>
  isRecord(v) &&
  typeof v.sessionId === 'string' &&
  typeof v.included === 'boolean' &&
  typeof v.inProjectDir === 'boolean' &&
  isStringArray(v.cwds);
