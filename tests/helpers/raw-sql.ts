import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { Store } from '../../src/main/brain/index/store';

/** The database under a Store, for tests that shape or inspect rows the store's API does not reach. Production code has no such door. */
export function rawDb(store: Store): DatabaseSync {
  return (store as unknown as { core: { db: DatabaseSync } }).core.db;
}

export const rawSql = (store: Store, sql: string): StatementSync => rawDb(store).prepare(sql);

/** Records the SQL text of every statement the store's repositories prepare or reuse from now on, for tests that check which statements a read uses. */
export function recordSql(store: Store): string[] {
  const core = (store as unknown as { core: { st: (sql: string) => StatementSync } }).core;
  const original = core.st.bind(core);
  const seen: string[] = [];
  core.st = (sql: string): StatementSync => {
    seen.push(sql);
    return original(sql);
  };
  return seen;
}
