import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { rawDb } from '../../../helpers/raw-sql';

const doc = (kind: 'message' | 'commit' | 'memory' | 'code', locator: string, text: string) => ({
  kind,
  source: 'src-1',
  locator,
  ts: 1,
  text,
});

describe('a unit of work (pinned)', () => {
  it('returns what its body returns, and keeps every write of a body that ends normally', () => {
    const s = new Store(':memory:');
    const out = s.atomically(() => {
      s.meta.set('outer', '1');
      s.atomically(() => s.meta.set('inner', '1'));
      return 42;
    });
    expect(out).toBe(42);
    expect([s.meta.get('outer'), s.meta.get('inner')]).toEqual(['1', '1']);
    s.close();
  });

  it('keeps none of its writes when a failure inside a nested write is not caught', () => {
    const s = new Store(':memory:');
    expect(() =>
      s.atomically(() => {
        s.meta.set('outer', '1');
        s.atomically(() => {
          s.meta.set('inner', '1');
          throw new Error('inner');
        });
      }),
    ).toThrow('inner');
    expect([s.meta.get('outer'), s.meta.get('inner')]).toEqual([undefined, undefined]);
    s.atomically(() => s.meta.set('after', '1')); // the store still works
    expect(s.meta.get('after')).toBe('1');
    s.close();
  });
});

describe('a unit of work', () => {
  it('a failure caught inside a nested write leaves none of that write', () => {
    const s = new Store(':memory:');
    s.atomically(() => {
      s.meta.set('outer', '1');
      try {
        s.atomically(() => {
          s.meta.set('inner', '1');
          throw new Error('inner');
        });
      } catch {
        // the caller handles it
      }
    });
    expect(s.meta.get('outer')).toBe('1');
    expect(s.meta.get('inner')).toBeUndefined();
    s.close();
  });

  it('keeps a nested write that ended normally after a sibling one failed', () => {
    const s = new Store(':memory:');
    s.atomically(() => {
      try {
        s.atomically(() => {
          s.meta.set('first', '1');
          throw new Error('first');
        });
      } catch {
        // the caller handles it
      }
      s.atomically(() => s.atomically(() => s.meta.set('second', '1')));
    });
    expect([s.meta.get('first'), s.meta.get('second')]).toEqual([undefined, '1']);
    s.close();
  });

  it('reports the error that ended the body when the rollback fails too', () => {
    const s = new Store(':memory:');
    expect(() =>
      s.atomically(() => {
        rawDb(s).exec('ROLLBACK');
        throw new Error('body');
      }),
    ).toThrow('body');
    s.meta.set('after', '1'); // the store still works
    expect(s.meta.get('after')).toBe('1');
    s.close();
  });

  it('refuses an async body and keeps none of its writes', () => {
    const s = new Store(':memory:');
    expect(() =>
      s.atomically(async () => {
        s.meta.set('x', '1');
      }),
    ).toThrow(/promise/);
    expect(s.meta.get('x')).toBeUndefined();
    s.close();
  });
});

describe('the statement cache', () => {
  it('prepares one statement per query whatever the number of kinds', () => {
    const s = new Store(':memory:');
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare');
    try {
      s.docs.search('"a"', 5, ['commit']);
      s.docs.search('"a"', 5, ['commit', 'memory']);
      s.docs.search('"a"', 5, ['commit', 'memory', 'code']);
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockClear();
      s.docs.hasDocsOfKind(['commit']);
      s.docs.hasDocsOfKind(['commit', 'memory']);
      s.docs.sourceOfLocator('x', ['commit']);
      s.docs.sourceOfLocator('x', ['commit', 'memory']);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
      s.close();
    }
  });

  it('holds at most its bound of statements, dropping the oldest first', () => {
    const s = new Store(':memory:');
    const core = (s as unknown as { core: { st(sql: string): unknown; statements: Map<string, unknown> } }).core;
    const MAX = (core.constructor as unknown as { MAX_STATEMENTS: number }).MAX_STATEMENTS;
    core.statements.clear();
    for (let i = 0; i <= MAX; i++) core.st(`SELECT ${i}`);
    expect(core.statements.size).toBe(MAX);
    expect(core.statements.has('SELECT 0')).toBe(false);
    expect(core.statements.has(`SELECT ${MAX}`)).toBe(true);
    s.close();
    expect(core.statements.size).toBe(0);
  });
});

describe('reads limited to some document kinds (pinned)', () => {
  const store = (): Store => {
    const s = new Store(':memory:');
    s.docs.replaceSource('src-1', [
      doc('message', 'm1', 'zebra in a message'),
      doc('commit', 'c1', 'zebra in a commit'),
      doc('memory', 'n1', 'zebra in a memory'),
    ]);
    return s;
  };

  it('searches only the kinds given, and every kind when none is given', () => {
    const s = store();
    expect(s.docs.search('zebra', 5, ['commit']).map((h) => h.locator)).toEqual(['c1']);
    expect(
      s.docs
        .search('zebra', 5, ['commit', 'memory'])
        .map((h) => h.locator)
        .sort(),
    ).toEqual(['c1', 'n1']);
    expect(s.docs.search('zebra', 5, ['code']).map((h) => h.locator)).toEqual([]);
    expect(
      s.docs
        .search('zebra', 5)
        .map((h) => h.locator)
        .sort(),
    ).toEqual(['c1', 'm1', 'n1']);
    expect(
      s.docs
        .search('zebra', 5, [])
        .map((h) => h.locator)
        .sort(),
    ).toEqual(['c1', 'm1', 'n1']);
    s.close();
  });

  it('tells whether a document of one of the kinds exists', () => {
    const s = store();
    expect(s.docs.hasDocsOfKind(['code'])).toBe(false);
    expect(s.docs.hasDocsOfKind(['code', 'memory'])).toBe(true);
    expect(s.docs.hasDocsOfKind([])).toBe(false);
    s.close();
  });

  it('finds the source of a locator only among the kinds given', () => {
    const s = store();
    expect(s.docs.sourceOfLocator('n1', ['commit'])).toBeUndefined();
    expect(s.docs.sourceOfLocator('n1', ['commit', 'memory'])).toBe('src-1');
    expect(s.docs.sourceOfLocator('n1', [])).toBeUndefined();
    s.close();
  });
});
