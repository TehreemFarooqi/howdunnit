import { tempDir } from './temp';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

/** A scratch folder for one test. */
export function scratch(): string {
  return tempDir('index-file-');
}

/** Every row of every table (shadow tables included), as an order-free digest per table. */
export function digest(path: string): Record<string, string> {
  const db = new DatabaseSync(path);
  try {
    const out: Record<string, string> = {};
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>;
    for (const { name } of tables) {
      const rows = (db.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>)
        .map((r) => JSON.stringify(r, (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v)))
        .sort();
      out[name] = createHash('sha256').update(rows.join('\n')).digest('hex');
    }
    return out;
  } finally {
    db.close();
  }
}

/** The layout version the file records (`PRAGMA user_version`). */
export function userVersion(path: string): number {
  const db = new DatabaseSync(path);
  try {
    return Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  } finally {
    db.close();
  }
}

/** Every table, index, trigger and view as its CREATE text, so a test can tell that an open ran no DDL. */
export function schemaText(path: string): string[] {
  const db = new DatabaseSync(path);
  try {
    return (
      db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all() as Array<{
        type: string;
        name: string;
        sql: string | null;
      }>
    ).map((r) => `${r.type}:${r.name}:${r.sql ?? ''}`);
  } finally {
    db.close();
  }
}
