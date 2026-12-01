import { describe, expect, it } from 'vitest';
import { pathIndex, rebuildGraph, resolveConfig, resolveImport } from '../../../../src/main/brain/index/graph';
import { pagerank } from '../../../../src/main/brain/index/rank';
import { Store } from '../../../../src/main/brain/index/store';

const ix = (...rels: string[]) => pathIndex(rels);

describe('resolveImport', () => {
  it('TypeScript: relative specs with extension probing, index files and .js to .ts', () => {
    const i = ix('src/a.ts', 'src/b.tsx', 'src/lib/index.ts', 'src/c.ts', 'src/data.json');
    expect(resolveImport('typescript', 'src/a.ts', './b', i)).toEqual(['src/b.tsx']);
    expect(resolveImport('typescript', 'src/a.ts', './lib', i)).toEqual(['src/lib/index.ts']);
    expect(resolveImport('typescript', 'src/a.ts', './c.js', i)).toEqual(['src/c.ts']);
    expect(resolveImport('typescript', 'src/a.ts', './data.json', i)).toEqual(['src/data.json']);
    expect(resolveImport('typescript', 'src/a.ts', 'react', i)).toEqual([]);
    expect(resolveImport('typescript', 'src/a.ts', '../../outside', i)).toEqual([]);
  });

  it('Python: relative dots, absolute module paths, packages', () => {
    const i = ix(
      'app/__init__.py',
      'app/models.py',
      'app/utils.py',
      'app/sub/__init__.py',
      'app/sub/deep.py',
      'other/models.py',
    );
    expect(resolveImport('python', 'app/views.py', '.models', i)).toEqual(['app/models.py']);
    expect(resolveImport('python', 'app/sub/deep.py', '..utils', i)).toEqual(['app/utils.py']);
    expect(resolveImport('python', 'app/views.py', '.sub', i)).toEqual(['app/sub/__init__.py']);
    expect(resolveImport('python', 'x.py', 'app.sub.deep', i)).toEqual(['app/sub/deep.py']);
    expect(resolveImport('python', 'x.py', 'os', i)).toEqual([]);
  });

  it('Go: a project package by the end of its import path; the standard library is skipped', () => {
    const i = ix('store/db.go', 'store/db_test.go', 'queue/queue.go');
    expect(resolveImport('go', 'queue/queue.go', 'github.com/example/billing/store', i)).toEqual(['store/db.go']);
    expect(resolveImport('go', 'queue/queue.go', 'fmt', i)).toEqual([]);
  });

  it('Rust: mod files and crate/super/self paths', () => {
    const i = ix('src/main.rs', 'src/config.rs', 'src/store/mod.rs', 'src/store/db.rs', 'src/util.rs');
    expect(resolveImport('rust', 'src/main.rs', 'mod:config', i)).toEqual(['src/config.rs']);
    expect(resolveImport('rust', 'src/main.rs', 'mod:store', i)).toEqual(['src/store/mod.rs']);
    expect(resolveImport('rust', 'src/main.rs', 'crate::store::db::Db', i)).toEqual(['src/store/db.rs']);
    expect(resolveImport('rust', 'src/main.rs', 'self::util::help', i)).toEqual(['src/util.rs']);
    expect(resolveImport('rust', 'src/main.rs', 'std::fmt', i)).toEqual([]);
  });

  it('Java: the class file whose path ends with the package path', () => {
    const i = ix('src/main/java/com/example/billing/Store.java', 'src/main/java/com/example/Util.java');
    expect(resolveImport('java', 'x/A.java', 'com.example.billing.Store', i)).toEqual([
      'src/main/java/com/example/billing/Store.java',
    ]);
    expect(resolveImport('java', 'x/A.java', 'com.example.Util.helper', i)).toEqual([
      'src/main/java/com/example/Util.java',
    ]);
    expect(resolveImport('java', 'x/A.java', 'java.util.List', i)).toEqual([]);
  });

  it('C and C++: a quoted include next to the file, else a unique header by name', () => {
    const i = ix('src/queue.h', 'src/a.cpp', 'include/shared.h', 'other/dup.h', 'more/dup.h');
    expect(resolveImport('cpp', 'src/a.cpp', 'queue.h', i)).toEqual(['src/queue.h']);
    expect(resolveImport('cpp', 'src/a.cpp', 'shared.h', i)).toEqual(['include/shared.h']);
    expect(resolveImport('cpp', 'src/a.cpp', 'dup.h', i)).toEqual([]); // ambiguous: no edge
  });

  it('Ruby and PHP: relative requires and literal include paths; C# names no files', () => {
    expect(resolveImport('ruby', 'lib/queue.rb', './helper', ix('lib/helper.rb'))).toEqual(['lib/helper.rb']);
    expect(resolveImport('php', 'src/Queue.php', 'lib/helper.php', ix('src/lib/helper.php'))).toEqual([
      'src/lib/helper.php',
    ]);
    expect(resolveImport('c-sharp', 'a.cs', 'System', ix('a.cs'))).toEqual([]);
  });
});

describe('resolveConfig', () => {
  it('matches a unique config file by its name or tail', () => {
    const i = ix('conf/app.yaml', 'a/x.yaml', 'b/x.yaml', 'src/a.ts');
    const configs = new Set(['conf/app.yaml', 'a/x.yaml', 'b/x.yaml']);
    expect(resolveConfig('conf/app.yaml', i, configs)).toEqual(['conf/app.yaml']);
    expect(resolveConfig('app.yaml', i, configs)).toEqual(['conf/app.yaml']);
    expect(resolveConfig('x.yaml', i, configs)).toEqual([]);
  });
});

describe('rebuildGraph', () => {
  const put = (
    s: Store,
    rel: string,
    imports: { spec: string; kind: 'import' | 'config' }[] = [],
    over: { lang?: string; role?: 'code' | 'config' | 'other' } = {},
  ): number =>
    s.fileTable.replaceFileIndex({
      path: `C:\\p\\${rel.replace(/\//g, '\\')}`,
      rel,
      lang: over.lang ?? 'typescript',
      role: over.role ?? 'code',
      method: 'tree-sitter',
      lines: 5,
      pathTokens: rel,
      symbolTokens: '',
      symbols: [],
      imports,
    });

  it('stores resolved import and config edges and ranks the widely imported module first', () => {
    const s = new Store(':memory:');
    const core = put(s, 'src/core.ts');
    const a = put(s, 'src/a.ts', [
      { spec: './core', kind: 'import' },
      { spec: 'conf/config.json', kind: 'config' },
    ]);
    const b = put(s, 'src/b.ts', [
      { spec: './core', kind: 'import' },
      { spec: 'left-pad', kind: 'import' },
    ]);
    const c = put(s, 'src/c.ts', [{ spec: './core', kind: 'import' }]);
    const cfg = put(s, 'conf/config.json', [], { role: 'config' });
    expect(rebuildGraph(s)).toEqual({ edges: 4, files: 5 });
    const rank = (id: number): number => s.fileTable.fileIndexRows().find((x) => x.id === id)!.rank;
    expect(rank(core)).toBeGreaterThan(rank(a));
    expect(rank(core)).toBeGreaterThan(rank(b));
    expect(rank(core)).toBeGreaterThan(rank(c));
    expect(rank(cfg)).toBeGreaterThan(rank(c)); // configuration files get the config bonus
    expect(rebuildGraph(s)).toEqual({ edges: 4, files: 5 }); // idempotent
    s.close();
  });

  it('copes with an empty index', () => {
    const s = new Store(':memory:');
    expect(rebuildGraph(s)).toEqual({ edges: 0, files: 0 });
    s.close();
  });
});

describe('hostile specs', () => {
  const i = ix('src/a.ts', 'src/b.ts', 'secret.ts', 'app/models.py', 'src/lib/helper.php', 'src/util.rs', 'x.h');
  const langs = [
    'typescript',
    'tsx',
    'javascript',
    'python',
    'go',
    'rust',
    'java',
    'cpp',
    'ruby',
    'php',
    'c-sharp',
    'unknown',
  ];
  const bs = String.fromCharCode(92);
  const specs = [
    '../../secret',
    '../secret.ts',
    '/etc/passwd',
    `C:${bs}Windows${bs}win.ini`,
    'C:/x/secret.ts',
    `${bs}${bs}server${bs}share${bs}f`,
    `..${bs}..${bs}secret`,
    '',
    '.',
    '..',
    '...',
    'mod:..',
    'crate::..::secret',
    '__proto__',
    'constructor::x',
    '/abs/../x.h',
  ];
  it('never returns a path outside the index and never throws', () => {
    for (const l of langs)
      for (const s of specs) {
        const r = resolveImport(l, 'src/a.ts', s, i);
        expect(r.length).toBeLessThanOrEqual(3);
        for (const t of r) expect(i.files.has(t)).toBe(true);
      }
    expect(resolveImport('typescript', 'src/a.ts', '../../secret', i)).toEqual([]);
    expect(resolveImport('typescript', 'src/a.ts', '/etc/passwd', i)).toEqual([]);
  });
});

// A Map that counts how often its entries are looked up, so a test can bound the work of a function
// by what it does, not by how long a loaded machine takes to do it.
class CountingLinks extends Map<string, { uses: string[]; usedBy: string[] }> {
  gets = 0;
  override get(key: string) {
    this.gets++;
    return super.get(key);
  }
}

describe('rank determinism and bound', () => {
  const chain = (n: number) => {
    const files = Array.from({ length: n }, (_, k) => `f${k}.ts`);
    return {
      files,
      link: new CountingLinks(
        files.map((f, k) => [f, { uses: k + 1 < n ? [files[k + 1]] : [], usedBy: [] as string[] }]),
      ),
    };
  };

  it('does linear work on a large chain', () => {
    // 10,000 files in one chain: a walk of every file's whole chain would do work that grows with the square of the number of files
    // (100 million lookups here, against the 310,000 allowed). Thirty passes over the chain at 20,000 files took 1.4 s alone on a quiet
    // machine, which a loaded run could stretch past the test limit; the count shows the same fault at half the size.
    const n = 10000;
    const passes = 30;
    const { files, link } = chain(n);
    expect(pagerank(files, link).size).toBe(n);
    expect(link.gets).toBeLessThanOrEqual(passes * n + n);
    expect(pagerank([], new Map()).size).toBe(0);
  });

  it('gives the same ranks twice', () => {
    const { files, link } = chain(2000);
    expect([...pagerank(files, link)]).toEqual([...pagerank(files, link)]);
  });
});
