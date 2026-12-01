import type { StoreCore } from './core';

/** The meta table: small named values of the index. */
export class MetaRepo {
  constructor(private readonly core: StoreCore) {}

  get(key: string): string | undefined {
    const r = this.core.st('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value;
  }

  set(key: string, value: string): void {
    this.core
      .st('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  delete(key: string): void {
    this.core.st('DELETE FROM meta WHERE key = ?').run(key);
  }

  /** Every key that starts with `prefix`, compared as plain text: LIKE would read `_` and `%` in it as wildcards. */
  deleteKeysStartingWith(prefix: string): void {
    this.core.st('DELETE FROM meta WHERE substr(key, 1, length(?)) = ?').run(prefix, prefix);
  }
}
