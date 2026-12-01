import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { isFtsQueryError } from '../../../../src/main/brain/index/store/core';
import { errorCode, errorTag } from '../../../../src/main/brain/model/errors';
import { CorruptIndexError, isStringArray, readJson, readJsonOr } from '../../../../src/main/brain/model/json';
import type { Decision } from '../../../../src/main/brain/model/decision';
import type { NewNote } from '../../../../src/main/brain/model/note';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { rawSql } from '../../../helpers/raw-sql';
import { tempDir } from '../../../helpers/temp';

const note: NewNote = {
  id: 'n1',
  kind: 'feature',
  parent: null,
  title: 'Hello',
  text: '## Overview\nhello world',
  links: [],
  related: [],
  status: 'ok',
  model: 'm',
};
const decision = {
  id: 'd1',
  episode: 'e1',
  title: 'Hello',
  statement: 'hello',
  reason: 'r',
  alternatives: [],
  kind: 'choice',
  anchors: [],
  evidence: [{ ref: 'a', quote: 'q' }],
  status: 'active',
  statusNote: null,
  decidedAt: 1,
  supersededBy: null,
  replaces: null,
  model: 'm',
} as unknown as Decision;

function seeded(path = ':memory:'): Store {
  const s = new Store(path);
  s.docs.replaceSource('a.md', [{ kind: 'doc', source: 'a.md', locator: 'L1', ts: 1, text: 'hello world' }]);
  new NoteTree(s).put(note);
  s.decisions.putDecisions({ id: 'e1', hash: 'h' }, [decision]);
  return s;
}

describe('searches over a damaged index', () => {
  it.each([
    ['docs_fts', (s: Store) => s.docs.search('"hello"', 5)],
    ['note_sections_fts', (s: Store) => s.notes.searchSections('hello', 5)],
  ])('a corrupt %s surfaces from its search instead of reading as no hits', (table, run) => {
    const path = join(tempDir('store-errors-'), 'index.db');
    const first = seeded(path);
    expect(run(first).length).toBeGreaterThan(0);
    first.close();
    // node:sqlite opens with SQLite's defensive mode on, which refuses writes to an FTS shadow table; a damaged file needs it off.
    const db = new DatabaseSync(path, { defensive: false });
    db.prepare(`DELETE FROM ${table}_data WHERE id = 10`).run(); // the FTS5 structure record
    db.close();
    const s = new Store(path);
    try {
      // The app classifies SQLite errors by code, never by wording (which changes between SQLite versions): 11 is SQLITE_CORRUPT.
      let thrown: { code?: string; errcode?: number } | undefined;
      try {
        run(s);
      } catch (err) {
        thrown = err as { code?: string; errcode?: number };
      }
      expect(thrown?.code).toBe('ERR_SQLITE_ERROR');
      expect((thrown?.errcode ?? -1) % 256).toBe(11);
    } finally {
      s.close();
    }
  });

  it('a query FTS cannot parse still reads as no hits', () => {
    const s = seeded();
    try {
      expect(s.docs.search('"unterminated', 5)).toEqual([]);
    } finally {
      s.close();
    }
  });
});

describe('JSON columns', () => {
  it('a decision row with evidence of the wrong shape throws CorruptIndexError', () => {
    const s = seeded();
    try {
      rawSql(s, "UPDATE decisions SET evidence = '[1]'").run();
      expect(() => s.decisions.all()).toThrow(CorruptIndexError);
    } finally {
      s.close();
    }
  });

  it('a note whose list columns hold JSON that is not a list reads as none', () => {
    const s = seeded();
    try {
      rawSql(s, "UPDATE notes SET links = '{}', related = '5', history = 'null'").run();
      const n = new NoteTree(s).node('n1')!;
      expect([n.links, n.related, n.history]).toEqual([[], [], []]);
    } finally {
      s.close();
    }
  });

  it('readJson refuses a value of the wrong shape and readJsonOr falls back', () => {
    expect(readJson('["a"]', isStringArray, 'x')).toEqual(['a']);
    expect(() => readJson('[1]', isStringArray, 'x')).toThrow(CorruptIndexError);
    expect(() => readJson('{', isStringArray, 'x')).toThrow(CorruptIndexError);
    expect(() => readJson(null, isStringArray, 'x')).toThrow(CorruptIndexError);
    expect(readJsonOr('[1]', isStringArray, [])).toEqual([]);
  });
});

describe('errorTag', () => {
  it('names the error and a constant code, never the message', () => {
    expect(errorTag(Object.assign(new Error('C:\\Users\\x\\secret'), { code: 'ERR_SQLITE_ERROR' }))).toBe(
      'Error (ERR_SQLITE_ERROR)',
    );
    expect(errorTag(new TypeError('a b'))).toBe('TypeError');
    expect(errorTag(Object.assign(new Error('x'), { code: 'C:\\secret' }))).toBe('Error');
    expect(errorTag('text with C:\\secret')).toBe('string');
  });

  it('errorCode gives the code only when it is a short constant, of any thrown value', () => {
    expect(errorCode(Object.assign(new Error('x'), { code: 'ENOENT' }))).toBe('ENOENT');
    expect(errorCode({ code: 'ERR_SQLITE_ERROR' })).toBe('ERR_SQLITE_ERROR');
    expect(errorCode(Object.assign(new Error('x'), { code: 'C:\\secret' }))).toBeUndefined();
    expect(errorCode(Object.assign(new Error('x'), { code: 'A'.repeat(41) }))).toBeUndefined();
    expect(errorCode(Object.assign(new Error('x'), { code: 5 }))).toBeUndefined();
    expect(errorCode(null)).toBeUndefined();
    expect(errorCode('ENOENT')).toBeUndefined();
  });

  it('isFtsQueryError is true only for the generic SQLite error', () => {
    expect(isFtsQueryError({ code: 'ERR_SQLITE_ERROR', errcode: 1 })).toBe(true);
    expect(isFtsQueryError({ code: 'ERR_SQLITE_ERROR', errcode: 267 })).toBe(false); // corruption
    expect(isFtsQueryError(new Error('x'))).toBe(false);
    expect(isFtsQueryError(null)).toBe(false);
  });
});
