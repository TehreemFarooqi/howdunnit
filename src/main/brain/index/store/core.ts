import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openSchema } from './schema';

/**
 * SQLite's generic error (code 1): how a MATCH expression FTS5 cannot parse fails, which a search reads as no hits.
 * Corruption (11), I/O (10) and busy (5) are not. Code 1 also covers a missing table, so a missing FTS table reads as
 * empty too; the layout version the index records, checked at open, is what guards that case.
 */
export const isFtsQueryError = (err: unknown): boolean =>
  (err as { code?: unknown } | null)?.code === 'ERR_SQLITE_ERROR' &&
  ((err as { errcode?: number }).errcode ?? -1) % 256 === 1;

/**
 * Open settings. `waitForLockMs` replaces the default busy timeout once the index is open (0: fail at once on a lock).
 * `cacheMb` replaces SQLite's page cache of 2 MB, for a connection that writes a whole index.
 */
export interface StoreOptions {
  waitForLockMs?: number;
  cacheMb?: number;
}

/** The database handle with its statement cache and transactions. */
export class StoreCore {
  /**
   * At least twice the number of places the repositories prepare a statement (a test keeps it so), so every fixed query stays
   * cached. A query built from varying text cannot grow the cache without end: past the bound the statement prepared first
   * is dropped (first in, first out, not least recently used).
   */
  private static readonly MAX_STATEMENTS = 512;
  readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private depth = 0;

  constructor(dbPath: string, opts: StoreOptions = {}) {
    if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    try {
      openSchema(this.db);
      if (opts.waitForLockMs !== undefined)
        this.db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(opts.waitForLockMs))}`);
      // A negative cache_size is a size in KiB, not a number of pages.
      if (opts.cacheMb !== undefined) this.db.exec(`PRAGMA cache_size = -${Math.floor(opts.cacheMb * 1024)}`);
    } catch (err) {
      this.db.close(); // a file that is not a database, or an index this version cannot read, must not stay locked
      throw err;
    }
  }

  st(sql: string): StatementSync {
    const cached = this.statements.get(sql);
    if (cached) return cached;
    if (this.statements.size >= StoreCore.MAX_STATEMENTS) {
      const oldest = this.statements.keys().next().value;
      if (oldest !== undefined) this.statements.delete(oldest);
    }
    const s = this.db.prepare(sql);
    this.statements.set(sql, s);
    return s;
  }

  /** One unit of work. Nested, it is a savepoint: a failure the caller catches undoes only the nested part. Returns what `fn` returns. */
  tx<T>(fn: () => T): T {
    const depth = this.depth;
    const savepoint = `tx${depth}`;
    this.db.exec(depth === 0 ? 'BEGIN' : `SAVEPOINT ${savepoint}`);
    this.depth = depth + 1;
    try {
      const out = fn();
      // An async body would commit before its awaits and write after the transaction ended.
      if (out instanceof Promise) throw new Error('A transaction body must not return a promise.');
      this.db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`);
      return out;
    } catch (err) {
      try {
        this.db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
      } catch {
        // SQLite rolls back on its own after some failures (a full disk, an I/O error); the error that ended the body is the one to report.
      }
      throw err;
    } finally {
      this.depth = depth;
    }
  }

  close(): void {
    this.statements.clear();
    this.db.close();
  }
}
