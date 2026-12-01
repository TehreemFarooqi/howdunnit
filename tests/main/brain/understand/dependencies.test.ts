import { describe, expect, it } from 'vitest';
import { Store, type FileIndexInput } from '../../../../src/main/brain/index/store';
import {
  DEPENDENCY_CAVEAT,
  MAX_DEPENDENCY_CHARS,
  dependencyTable,
  dependencyTableOf,
  type DependencyInput,
} from '../../../../src/main/brain/understand/dependencies';

// A small synthetic system: three functionalities, a shared helper nobody owns, and tests.
const OWNERS: Record<string, string[]> = {
  'src/orders/create.ts': ['orders'],
  'src/orders/rules.ts': ['orders'],
  'src/billing/invoice.ts': ['billing'],
  'src/billing/tax.ts': ['billing'],
  'src/reports/summary.ts': ['reports'],
  'src/reports/export.ts': ['reports'],
  'src/shared/format.ts': [],
  'src/shared/main.ts': [],
};
const TITLES: Record<string, string> = { orders: 'Orders', billing: 'Billing', reports: 'Reports' };
// importer -> imported
const EDGES: Array<[string, string]> = [
  ['src/billing/invoice.ts', 'src/orders/rules.ts'],
  ['src/billing/tax.ts', 'src/orders/rules.ts'],
  ['src/reports/summary.ts', 'src/orders/rules.ts'],
  ['src/reports/summary.ts', 'src/billing/invoice.ts'],
  ['src/orders/create.ts', 'src/orders/rules.ts'],
  ['src/orders/create.ts', 'src/shared/format.ts'],
  ['src/billing/invoice.ts', 'src/shared/format.ts'],
  ['src/orders/create.ts', 'src/billing/tax.ts'],
  ['tests/orders.test.ts', 'src/orders/create.ts'],
  ['tests/rules.test.ts', 'src/orders/rules.ts'],
];

const input = (own: string[], over: Partial<DependencyInput> = {}): DependencyInput => ({
  own,
  importsOf: (rel) => EDGES.filter(([a]) => a === rel).map(([, b]) => b),
  importedBy: (rel) => EDGES.filter(([, b]) => b === rel).map(([a]) => a),
  ownersOf: (rel) => OWNERS[rel] ?? [],
  titleOf: (id) => TITLES[id] ?? id,
  isTest: (rel) => rel.startsWith('tests/'),
  resolves: () => true,
  ...over,
});

describe('the dependency table of a functionality', () => {
  const table = dependencyTable(
    input(['src/orders/create.ts', 'src/orders/rules.ts'], {
      ownersOf: (rel) => (rel.startsWith('src/orders/') ? ['orders'] : (OWNERS[rel] ?? [])),
    }),
    'orders',
  );

  it('says, for each of its files, which other functionalities use it, most references first', () => {
    const rules = table.split('\n').find((l) => l.startsWith('- src/orders/rules.ts'))!;
    // billing has two importing files, reports one; the tests are counted apart; its own other file is not "another functionality".
    expect(rules).toContain('Billing (2 files), Reports (1 file)');
    expect(rules).toContain('tests');
  });

  it('says only what the index resolved: a file without a resolved importer gets no line, and nothing is called unused', () => {
    const t = dependencyTable(input(['src/orders/create.ts', 'src/shared/main.ts']), 'orders');
    expect(t.split('\n').some((l) => l.startsWith('- src/orders/create.ts'))).toBe(false);
    expect(t.split('\n').some((l) => l.startsWith('- src/shared/main.ts'))).toBe(false);
  });

  it('starts with the incomplete-coverage caveat', () => {
    expect(table.split('\n')[0]).toBe(DEPENDENCY_CAVEAT);
  });

  it('gives no table, and no sentence about it, when most files are in languages whose imports the index does not resolve', () => {
    const noC = (rel: string): boolean => rel.endsWith('.ts');
    const t = dependencyTable(input(['src/a.cs', 'src/b.cs', 'src/orders/create.ts'], { resolves: noC }), 'orders');
    expect(t).toBe('');
    const mostly = dependencyTable(
      input(['src/orders/create.ts', 'src/orders/rules.ts', 'src/a.cs'], {
        resolves: noC,
        ownersOf: (rel) => (rel.startsWith('src/orders/') ? ['orders'] : (OWNERS[rel] ?? [])),
      }),
      'orders',
    );
    expect(mostly.startsWith(DEPENDENCY_CAVEAT)).toBe(true);
  });

  it('lists what its files use outside its own set, each with the functionality that owns it', () => {
    const uses = table.slice(table.indexOf('Uses'));
    expect(uses).toContain('src/billing/tax.ts (Billing)');
    expect(uses).toContain('src/shared/format.ts (not part of any functionality)');
    expect(uses).not.toContain('src/orders/rules.ts');
  });

  it('orders by how many references there are, and is the same every time', () => {
    const a = dependencyTable(input(['src/orders/create.ts', 'src/orders/rules.ts']), 'orders');
    const b = dependencyTable(input(['src/orders/rules.ts', 'src/orders/create.ts']), 'orders');
    expect(a).toBe(b);
    const lines = a.split('\n').filter((l) => l.startsWith('- src/'));
    expect(lines[0]).toContain('src/orders/rules.ts');
  });

  it('is empty when there is nothing to say', () => {
    expect(dependencyTable(input([]), 'orders')).toBe('');
    expect(dependencyTable(input(['src/lonely.ts'], { importedBy: () => [], importsOf: () => [] }), 'orders')).toBe('');
  });

  it('is bounded: past the limit it says how many entries were left out', () => {
    const many = Array.from(
      { length: 400 },
      (_, i) => `src/orders/file-${String(i).padStart(3, '0')}-with-a-rather-long-name.ts`,
    );
    const big = dependencyTable(
      input(many, {
        ownersOf: (rel) => (rel.startsWith('src/orders/') ? ['orders'] : []),
        importedBy: (rel) => (rel.startsWith('src/orders/') ? ['src/billing/invoice.ts'] : []),
        importsOf: () => [],
      }),
      'orders',
    );
    expect(big.length).toBeLessThanOrEqual(MAX_DEPENDENCY_CHARS);
    expect(big).toMatch(/and \d+ more/);
  });

  it('does not repeat a reference to the same file', () => {
    const t = dependencyTable(
      input(['src/orders/rules.ts'], { importedBy: () => ['src/billing/invoice.ts', 'src/billing/invoice.ts'] }),
      'orders',
    );
    expect(t).toContain('Billing (1 file)');
  });
});

describe('the dependency table read from the index', () => {
  const file = (rel: string, lang = 'typescript'): FileIndexInput => ({
    path: `/p/${rel}`,
    rel,
    lang,
    role: 'code',
    method: 'regex',
    lines: 5,
    pathTokens: rel,
    symbolTokens: '',
    symbols: [],
    imports: [],
  });

  it('uses the import edges the index holds and the ownership of the map', () => {
    const s = new Store(':memory:');
    try {
      for (const rel of ['src/a/one.ts', 'src/b/two.ts', 'tests/two.test.ts']) s.fileTable.replaceFileIndex(file(rel));
      const id = (rel: string): number => s.fileTable.fileIndexRows().find((r) => r.rel === rel)!.id;
      s.imports.replaceEdges([
        { src: id('src/a/one.ts'), dst: id('src/b/two.ts'), kind: 'import' },
        { src: id('tests/two.test.ts'), dst: id('src/b/two.ts'), kind: 'import' },
      ]);
      const topic = (t: string) => ({
        id: t,
        kind: 'functionality' as const,
        parent: null,
        title: `Title ${t}`,
        summary: 's',
        importance: 3,
        aliases: [],
        depth: 0,
        status: 'planned' as const,
        updatedAt: 0,
      });
      s.topics.replaceMap(
        [topic('a'), topic('b')],
        [
          { topicId: 'a', rel: 'src/a/one.ts', role: 'entry' },
          { topicId: 'b', rel: 'src/b/two.ts', role: 'entry' },
        ],
        [],
      );
      const t = dependencyTableOf(s, 'b');
      const line = t.split('\n').find((l) => l.startsWith('- src/b/two.ts'))!;
      expect(line).toContain('Title a (1 file)');
      expect(line).toContain('tests');
      expect(dependencyTableOf(s, 'a')).toContain('src/b/two.ts (Title b)');
      // Functionalities are named by their titles; the ids of the map do not reach the writer.
      expect(dependencyTableOf(s, 'a')).not.toContain('(b)');
    } finally {
      s.close();
    }
  });

  it('gives no table for a functionality whose files are in a language the index does not resolve', () => {
    const s = new Store(':memory:');
    try {
      for (const rel of ['src/a/One.cs', 'src/a/Two.cs']) s.fileTable.replaceFileIndex(file(rel, 'csharp'));
      const topic = {
        id: 'a',
        kind: 'functionality' as const,
        parent: null,
        title: 'A',
        summary: 's',
        importance: 3,
        aliases: [],
        depth: 0,
        status: 'planned' as const,
        updatedAt: 0,
      };
      s.topics.replaceMap(
        [topic],
        [
          { topicId: 'a', rel: 'src/a/One.cs', role: 'entry' },
          { topicId: 'a', rel: 'src/a/Two.cs', role: 'core' },
        ],
        [],
      );
      expect(dependencyTableOf(s, 'a')).toBe('');
    } finally {
      s.close();
    }
  });
});
