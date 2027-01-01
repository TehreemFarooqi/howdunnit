/** The code of a thrown value when it is a short constant such as ENOENT; anything else could hold paths or text. */
export function errorCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : undefined;
}

/** SQLite's result code for a full disk; the extended codes keep it in their low byte. */
const SQLITE_FULL = 13;

/** Whether a write failed because the disk is full, as the system or SQLite says it. */
export function isDiskFull(err: unknown): boolean {
  const { errcode } = (err ?? {}) as { errcode?: number };
  return errorCode(err) === 'ENOSPC' || (errcode !== undefined && (errcode & 0xff) === SQLITE_FULL);
}

/** SQLite's result codes for a file that is damaged, or is no database: SQLITE_CORRUPT and SQLITE_NOTADB. */
const SQLITE_DAMAGED: ReadonlySet<number> = new Set([11, 26]);

export function isDamaged(err: unknown): boolean {
  const { errcode } = (err ?? {}) as { errcode?: number };
  return errcode !== undefined && SQLITE_DAMAGED.has(errcode & 0xff);
}

/** SQLite's result codes for a file another connection holds: SQLITE_BUSY and SQLITE_LOCKED. */
const SQLITE_HELD: ReadonlySet<number> = new Set([5, 6]);

/** Whether a file could not be used because another program has it open. */
export function isBusy(err: unknown): boolean {
  const { errcode } = (err ?? {}) as { errcode?: number };
  return errorCode(err) === 'EBUSY' || (errcode !== undefined && SQLITE_HELD.has(errcode & 0xff));
}

/** What a log or a screen may say about an error: its name, and its code when it is a short constant. Never its message, which can hold paths or text. */
export function errorTag(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  const code = errorCode(err);
  const name = /^[\w.]{1,60}$/.test(err.name) ? err.name : 'Error';
  return code === undefined ? name : `${name} (${code})`;
}
