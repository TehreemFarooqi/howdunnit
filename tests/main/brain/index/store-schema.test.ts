import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { IndexSchemaError, SCHEMA_VERSION } from '../../../../src/main/brain/index/store/schema';
import { digest, schemaText, scratch, userVersion } from '../../../helpers/index-file';

const raw = (path: string, sql: string): void => {
  const db = new DatabaseSync(path);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
};

const schemaCookie = (path: string): number => {
  const db = new DatabaseSync(path);
  try {
    return Number((db.prepare('PRAGMA schema_version').get() as { schema_version: number }).schema_version);
  } finally {
    db.close();
  }
};

/** The error a throwing call raised. */
const caught = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected a throw');
};

describe('the index layout version', () => {
  it('stamps a new index with the current version', () => {
    const f = join(scratch(), 'index.db');
    new Store(f).close();
    expect(userVersion(f)).toBe(SCHEMA_VERSION);
  });

  it('runs no DDL when an index at the current version opens again', () => {
    const f = join(scratch(), 'index.db');
    new Store(f).close();
    const cookie = schemaCookie(f);
    const text = schemaText(f);
    new Store(f).close();
    expect(schemaCookie(f)).toBe(cookie);
    expect(schemaText(f)).toEqual(text);
  });

  it('opens an index that still holds a table the baseline no longer makes', () => {
    const f = join(scratch(), 'index.db');
    new Store(f).close();
    raw(f, 'CREATE VIRTUAL TABLE notes_fts USING fts5(title, vocabulary, body)');
    const s = new Store(f);
    try {
      expect(userVersion(f)).toBe(SCHEMA_VERSION);
      s.meta.set('kept', '1');
      expect(s.meta.get('kept')).toBe('1');
    } finally {
      s.close();
    }
  });

  it.each([2, 7, 99])('refuses an index stamped %i, which is not this layout, and leaves it as it was', (stamp) => {
    const f = join(scratch(), 'index.db');
    const s = new Store(f);
    s.meta.set('kept', '1');
    s.close();
    raw(f, `PRAGMA user_version = ${stamp}`);
    const before = digest(f);
    const text = schemaText(f);
    const err = caught(() => new Store(f));
    expect(err).toBeInstanceOf(IndexSchemaError);
    expect((err as IndexSchemaError).reason).toBe('other-version');
    expect(userVersion(f)).toBe(stamp);
    expect(digest(f)).toEqual(before);
    expect(schemaText(f)).toEqual(text);
  });

  it('treats a file with no tables and no stamp as a new index', () => {
    const f = join(scratch(), 'index.db');
    raw(f, 'PRAGMA user_version = 0');
    const s = new Store(f);
    s.meta.set('kept', '1');
    s.close();
    expect(userVersion(f)).toBe(SCHEMA_VERSION);
    const again = new Store(f);
    expect(again.meta.get('kept')).toBe('1');
    again.close();
  });

  it.each([
    ['a table of another layout', 'CREATE TABLE docs (id INTEGER PRIMARY KEY, text TEXT)'],
    ['a table of no known name', 'CREATE TABLE unrelated (x)'],
  ])('refuses an unstamped file that holds %s, at open, and leaves it as it was', (_name, ddl) => {
    const f = join(scratch(), 'index.db');
    raw(f, ddl);
    const before = digest(f);
    const text = schemaText(f);
    const err = caught(() => new Store(f));
    expect(err).toBeInstanceOf(IndexSchemaError);
    expect((err as IndexSchemaError).reason).toBe('unstamped');
    expect(userVersion(f)).toBe(0);
    expect(digest(f)).toEqual(before);
    expect(schemaText(f)).toEqual(text);
  });

  it('refuses an index whose stamp was cleared, so no later query can meet a missing column', () => {
    const f = join(scratch(), 'index.db');
    new Store(f).close();
    raw(f, 'PRAGMA user_version = 0');
    expect((caught(() => new Store(f)) as IndexSchemaError).reason).toBe('unstamped');
  });
});

describe('looking up a piece of history by its locator', () => {
  const plan = (path: string): string => {
    const db = new DatabaseSync(path);
    try {
      const rows = db
        .prepare("EXPLAIN QUERY PLAN SELECT kind FROM docs WHERE source = 'git' AND locator = 'abc' ORDER BY id")
        .all() as { detail: string }[];
      return rows.map((r) => r.detail).join(' | ');
    } finally {
      db.close();
    }
  };

  it('searches an index on the locator instead of reading every commit', () => {
    const f = join(scratch(), 'index.db');
    new Store(f).close();
    expect(plan(f)).toContain('locator=?');
  });

  it('gains that index when an index made without it opens', () => {
    const f = join(scratch(), 'index.db');
    new Store(f).close();
    raw(f, 'DROP INDEX IF EXISTS docs_locator');
    expect(plan(f)).not.toContain('locator=?');
    new Store(f).close();
    expect(plan(f)).toContain('locator=?');
  });
});
