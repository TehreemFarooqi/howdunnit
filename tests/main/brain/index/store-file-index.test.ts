import { describe, expect, it } from 'vitest';
import { REPO_SCHEMA, Store, type FileIndexInput } from '../../../../src/main/brain/index/store';
import { rawDb } from '../../../helpers/raw-sql';

const input = (path: string, rel: string, over: Partial<FileIndexInput> = {}): FileIndexInput => ({
  path,
  rel,
  lang: 'typescript',
  role: 'code',
  method: 'tree-sitter',
  lines: 10,
  pathTokens: rel.replace(/[/.]/g, ' '),
  symbolTokens: 'claimJobs claim jobs',
  symbols: [{ name: 'claimJobs', kind: 'function', startLine: 3, endLine: 9, depth: 0 }],
  imports: [{ spec: './db', kind: 'import' }],
  ...over,
});

describe('file index', () => {
  it('keeps a file id stable across re-indexing and replaces its symbols and imports', () => {
    const s = new Store(':memory:');
    const id = s.fileTable.replaceFileIndex(input('C:\\p\\src\\a.ts', 'src/a.ts'));
    const again = s.fileTable.replaceFileIndex(input('C:\\p\\src\\a.ts', 'src/a.ts', { symbols: [], imports: [] }));
    expect(again).toBe(id);
    expect(s.symbols.symbolsOfFile(id)).toEqual([]);
    expect(s.imports.importsOfFile(id)).toEqual([]);
    expect(s.fileTable.fileIndexRow('C:\\p\\src\\a.ts')).toMatchObject({
      rel: 'src/a.ts',
      stem: 'a',
      role: 'code',
      summary: '',
      rank: 0,
    });
    s.close();
  });

  it('deleteFile removes the files row and the file table row in one transaction (a failure leaves both)', () => {
    const s = new Store(':memory:');
    try {
      s.files.putFile({ path: 'C:\\p\\a.ts', kind: 'repo', size: 1, mtimeMs: 1, present: true, info: '{}' });
      s.fileTable.replaceFileIndex(input('C:\\p\\a.ts', 'a.ts'));
      const db = rawDb(s);
      db.exec("CREATE TRIGGER block_files_delete BEFORE DELETE ON files BEGIN SELECT RAISE(ABORT, 'blocked'); END");
      expect(() => s.files.deleteFile('C:\\p\\a.ts')).toThrow();
      expect(s.fileTable.fileIndexRow('C:\\p\\a.ts')).toBeDefined();
      expect(s.files.get('C:\\p\\a.ts')).toBeDefined();
      db.exec('DROP TRIGGER block_files_delete');
      s.files.deleteFile('C:\\p\\a.ts');
      expect(s.fileTable.fileIndexRow('C:\\p\\a.ts')).toBeUndefined();
      expect(s.files.get('C:\\p\\a.ts')).toBeUndefined();
    } finally {
      s.close();
    }
  });

  it('deleteFile removes the file table row, symbols, imports and edges', () => {
    const s = new Store(':memory:');
    const a = s.fileTable.replaceFileIndex(input('C:\\p\\a.ts', 'a.ts'));
    const b = s.fileTable.replaceFileIndex(input('C:\\p\\b.ts', 'b.ts'));
    s.imports.replaceEdges([{ src: a, dst: b, kind: 'import' }]);
    s.files.putFile({ path: 'C:\\p\\a.ts', kind: 'repo', size: 1, mtimeMs: 1, present: true, info: '{}' });
    s.files.deleteFile('C:\\p\\a.ts');
    expect(s.fileTable.fileIndexRow('C:\\p\\a.ts')).toBeUndefined();
    expect(s.symbols.symbolsOfFile(a)).toEqual([]);
    expect(s.imports.edgeCount()).toBe(0);
    expect(s.fileTable.fileIndexRows().map((r) => r.rel)).toEqual(['b.ts']);
    s.close();
  });

  it('gives one indexed file, and none of an empty index', () => {
    const s = new Store(':memory:');
    expect(s.fileTable.anyFile()).toBeUndefined();
    s.fileTable.replaceFileIndex(input('C:\\p\\a.ts', 'a.ts'));
    expect(s.fileTable.anyFile()).toEqual({ path: 'C:\\p\\a.ts', rel: 'a.ts' });
    s.close();
  });

  it('indexes docs line ranges from the locator', () => {
    const s = new Store(':memory:');
    s.docs.replaceSource('C:\\p\\a.ts', [
      { kind: 'code', source: 'C:\\p\\a.ts', locator: 'L5-20', ts: 1, text: 'x' },
      { kind: 'message', source: 'C:\\p\\a.ts', locator: 'sess#u1', ts: 1, text: 'y' },
    ]);
    const db = rawDb(s);
    expect(db.prepare('SELECT l0, l1 FROM docs ORDER BY id').all()).toEqual([
      { l0: 5, l1: 20 },
      { l0: null, l1: null },
    ]);
    s.close();
  });

  it('yields symbol names and import specs for the leak audit, and counts files per method', () => {
    const s = new Store(':memory:');
    s.fileTable.replaceFileIndex(input('C:\\p\\a.ts', 'src/a.ts'));
    s.fileTable.replaceFileIndex(input('C:\\p\\b.kt', 'src/b.kt', { method: 'regex', symbols: [], imports: [] }));
    expect([...s.fileTable.allSymbolTexts()].map((t) => t.text).sort()).toEqual(['./db', 'claimJobs']);
    expect(s.fileTable.methodCounts()).toEqual({ 'tree-sitter': 1, regex: 1 });
    s.close();
  });

  it('reports a current file index only after the schema number is written', () => {
    const s = new Store(':memory:');
    expect(s.fileTable.hasCurrentFileIndex()).toBe(false);
    s.meta.set('repo-schema', String(REPO_SCHEMA));
    expect(s.fileTable.hasCurrentFileIndex()).toBe(true);
    s.close();
  });
});
