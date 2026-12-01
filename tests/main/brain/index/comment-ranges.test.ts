import { tempDir } from '../../../helpers/temp';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractFacts } from '../../../../src/main/brain/index/facts';
import { MAX_COMMENT_RANGES } from '../../../../src/main/brain/index/comments';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { blankComments } from '../../../../src/main/brain/understand/comment-free';
import { understandTools, type AgentTool, type UnderstandTools } from '../../../../src/main/brain/understand/tools';

// Comments are found by the parsers when a folder is read, and their positions are stored; a writer's tools blank exactly
// those positions. Only a comment or a docstring is ever blanked: nothing else is touched.

const blanked = async (rel: string, text: string): Promise<string> => {
  const f = await extractFacts(rel, text);
  return blankComments(text.split('\n'), f.comments ?? []).join('\n');
};

describe('comment positions per language', () => {
  // [file, text, the exact comment texts in it]: the expected result is the text with each of them replaced by spaces.
  const cases: Array<[string, string, string[]]> = [
    [
      'a.ts',
      'const a = 1; // zz trail\n/* zz block\n   zz two */\nconst url = "http://x"; const s = "// zz";\n',
      ['// zz trail', '/* zz block\n   zz two */'],
    ],
    ['a.tsx', 'const a = <div/>; // zz\n', ['// zz']],
    ['a.js', '// zz\nlet b = 2; /* zz */ let c = 3;\n', ['// zz', '/* zz */']],
    ['a.go', 'package a\n// zz\nvar x = 1 // zz\n', ['// zz', '// zz']],
    ['A.java', 'class A { /** zz */ int x; // zz\n}\n', ['/** zz */', '// zz']],
    ['A.cs', 'class A { int x; // zz\n}\n', ['// zz']],
    ['a.cpp', 'int x; // zz\n/* zz */ int y;\n', ['// zz', '/* zz */']],
    ['a.rb', 'x = 1 # zz\n# zz\n', ['# zz', '# zz']],
    ['a.rs', '/// zz doc\nfn f() {} // zz\n', ['/// zz doc', '// zz']],
    ['a.php', '<?php\n$a = 1; // zz\n# zz\n/* zz */\n', ['// zz', '# zz', '/* zz */']],
    ['a.py', 'x = 1  # zz\n', ['# zz']],
  ];
  const spaced = (s: string): string => s.replace(/[^\n]/g, ' ');
  for (const [rel, text, comments] of cases) {
    it(`blanks the comments of ${rel}, column for column, and nothing else`, async () => {
      let want = text;
      let from = 0;
      for (const c of comments) {
        const at = want.indexOf(c, from);
        want = want.slice(0, at) + spaced(c) + want.slice(at + c.length);
        from = at + c.length;
      }
      expect(await blanked(rel, text)).toBe(want);
    });
  }

  it('leaves Rust and PHP attributes alone, since they are code', async () => {
    const rs = '#[derive(Debug)]\nstruct A;\n#[cfg(test)]\nmod t {}\n';
    expect(await blanked('a.rs', rs)).toBe(rs);
    const php = '<?php\n#[Route("/x")]\nclass A {}\n';
    expect(await blanked('a.php', php)).toBe(php);
  });

  it('leaves a markdown heading inside a template literal, and inside a Python string, alone', async () => {
    const ts = 'const p = `\n# Heading in a prompt\n// not a comment\n-- nor this\n`;\n';
    expect(await blanked('a.ts', ts)).toBe(ts);
    const py = 'x = """\n# Heading\n// no\n"""\ndef f():\n    y = """\n    # not a docstring\n    """\n    return y\n';
    expect(await blanked('a.py', py)).toBe(py);
  });

  it('leaves a url in code and a comment mark in a string alone', async () => {
    const ts = 'const u = "http://x"; const v = \'#\'; const w = "//";\n';
    expect(await blanked('a.ts', ts)).toBe(ts);
  });

  it('blanks a Python docstring of a module, a class and a function, and not an ordinary string', async () => {
    const py =
      '"""zz module doc"""\nclass A:\n    """zz class\n    doc"""\n    def f(self):\n        """zz fn"""\n        s = "zz keep"\n        """zz not a docstring"""\n        return s\n';
    const out = await blanked('a.py', py);
    expect(out).not.toMatch(/zz (module|class|fn)|zz\n/);
    expect(out).toContain('s = "zz keep"');
    expect(out).toContain('"""zz not a docstring"""');
    expect(out.split('\n')).toHaveLength(py.split('\n').length);
  });

  it('keeps the line count and every code column across edge cases of comments, newlines and long lines', async () => {
    const long = `const x = "${'a'.repeat(5000)}"; // zz`;
    const out = await blanked('a.ts', `const a = 1;\r\n${long}`);
    expect(out.split('\n')).toHaveLength(2);
    expect(out.split('\n')[1]).toBe(`const x = "${'a'.repeat(5000)}";      `);
    expect(out.split('\n')[0]).toBe('const a = 1;\r');
  });

  it('keeps nothing beyond the cap: past it the file has no ranges and is read as it is', async () => {
    const f = await extractFacts(
      'a.ts',
      Array.from({ length: MAX_COMMENT_RANGES + 1 }, (_, i) => `const v${i} = 1; // c`).join('\n'),
    );
    expect(f.method).toBe('tree-sitter');
    expect(f.comments ?? []).toEqual([]);
    const ok = await extractFacts('a.ts', Array.from({ length: 5 }, (_, i) => `const v${i} = 1; // c`).join('\n'));
    expect(ok.comments).toHaveLength(5);
  });

  it('has no ranges for a language without a grammar', async () => {
    const f = await extractFacts('a.lua', '-- zz\nfunction f() end\n');
    expect(f.comments ?? []).toEqual([]);
  });
});

describe('blankComments', () => {
  it('replaces only the given span, by column, across lines', () => {
    const lines = ['ab /* cd', 'ef', 'gh */ ij'];
    expect(blankComments(lines, [{ startRow: 0, startCol: 3, endRow: 2, endCol: 5 }])).toEqual([
      'ab      ',
      '  ',
      '      ij',
    ]);
  });
  it('clamps a span that runs past a line, and ignores one past the file', () => {
    expect(
      blankComments(
        ['abc'],
        [
          { startRow: 0, startCol: 1, endRow: 0, endCol: 99 },
          { startRow: 5, startCol: 0, endRow: 5, endCol: 3 },
        ],
      ),
    ).toEqual(['a  ']);
  });
});

describe('stored positions and what the tools show', () => {
  let base = '';
  let project = '';
  let db = '';
  let store: Store;
  let t: UnderstandTools;
  const put = (rel: string, text: string): void => {
    const p = join(project, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  };
  const call = async (name: keyof UnderstandTools['tools'], input: unknown): Promise<string> => {
    const tool = t.tools[name] as AgentTool<unknown>;
    return String(await tool.execute(tool.inputSchema.parse(input), { signal: undefined }));
  };
  const open = (): void => {
    store?.close();
    store = new Store(db);
    t = understandTools(store, { maxCalls: 1000 });
  };
  const idOf = (rel: string): number => store.fileTable.fileIndexRows().find((r) => r.rel === rel)!.id;

  beforeAll(async () => {
    base = tempDir('hd-ranges-');
    project = join(base, 'example');
    db = join(base, 'index.db');
    put(
      'src/queue.ts',
      'export function claimJobs() {\n  return 1; // zebratrail\n}\n// zebrawhole\nconst s = "// zebrakeep";\n',
    );
    put('src/run.lua', '-- zebralua\nfunction run() end\n');
    await syncProject({ git: fakeGit(), projectDir: project, dbPath: db, claudeDir: join(base, 'no-claude') });
    open();
  });
  afterAll(() => {
    store.close();
    rmSync(base, { recursive: true, force: true });
  });

  it('stores the positions with the file, and none for a file with no grammar', () => {
    expect(store.symbols.commentRangesOf(idOf('src/queue.ts'))).toEqual([
      { startRow: 1, startCol: 12, endRow: 1, endCol: 25 },
      { startRow: 3, startCol: 0, endRow: 3, endCol: 13 },
    ]);
    expect(store.symbols.commentRangesOf(idOf('src/run.lua'))).toEqual([]);
  });

  it('shows a read with comments blanked in place, trailing ones included, and strings untouched', async () => {
    const out = (await call('read_range', { path: 'src/queue.ts', start: 1, end: 5 })).split('\n').slice(1);
    expect(out).toHaveLength(5);
    expect(out[1]).toBe(`2:   return 1; ${' '.repeat(13)}`);
    expect(out[3]).toBe(`4: ${' '.repeat(13)}`);
    expect(out[4]).toContain('"// zebrakeep"');
  });

  it('shows a search result blanked the same way, while the index still finds the file by the comment', async () => {
    expect(await call('search', { query: 'zebratrail' })).not.toMatch(/zebratrail|zebrawhole/);
    expect(store.docs.search('zebratrail', 5, ['code']).length).toBeGreaterThan(0);
    const row = store.fileTable.fileIndexRows().find((r) => r.rel === 'src/queue.ts')!;
    expect(
      store.docs
        .chunksOf(row.path)
        .map((c) => c.text)
        .join('\n'),
    ).toContain('zebratrail');
  });

  it('reads a file with no stored positions (a language with no grammar, an older index) as it is', async () => {
    expect(await call('read_range', { path: 'src/run.lua', start: 1, end: 1 })).toContain('-- zebralua');
  });

  it('replaces the positions when the file is read again, and removes them with the file', async () => {
    put('src/queue.ts', 'export function claimJobs() {}\n// zebranew\n');
    await syncProject({ git: fakeGit(), projectDir: project, dbPath: db, claudeDir: join(base, 'no-claude') });
    open();
    expect(store.symbols.commentRangesOf(idOf('src/queue.ts'))).toEqual([
      { startRow: 1, startCol: 0, endRow: 1, endCol: 11 },
    ]);
    const id = idOf('src/queue.ts');
    store.fileTable.deleteFileIndex(store.fileTable.fileIndexRows().find((r) => r.rel === 'src/queue.ts')!.path);
    expect(store.symbols.commentRangesOf(id)).toEqual([]);
  });
});

describe('a link into a range with blanked lines', () => {
  it('is still accepted, because the line count does not change', async () => {
    const { resolveRef } = await import('../../../../src/main/brain/understand/page-text');
    const text = '// zz\nconst a = 1; // zz\nconst b = 2;\n';
    const f = await extractFacts('a.ts', text);
    const shown = blankComments(text.split('\n'), f.comments ?? []);
    const lines = (rel: string): number | undefined => (rel === 'a.ts' ? shown.length - 1 : undefined);
    expect(resolveRef({ file: 'a.ts', start: 1, end: 3 }, { lines, rels: () => ['a.ts'] })).toEqual({
      path: 'a.ts',
      start: 1,
      end: 3,
    });
  });
});

describe('comment positions in languages the app has no grammar for', () => {
  const spaces = (s: string): string => s.replace(/[^\n]/g, ' ');
  const expected = (text: string, comments: string[]): string =>
    comments.reduce((t, c) => t.replace(c, spaces(c)), text);

  it('blanks SQL line and block comments and the text of a COMMENT clause, and leaves strings and code alone', async () => {
    const sql = [
      '-- zz one row per item, never reused',
      "CREATE TABLE t (id INT COMMENT 'zz always 1', name STRING, note STRING DEFAULT '-- not a comment');",
      "COMMENT ON TABLE t IS 'zz table note';",
      "SELECT a /* zz inline */ , 'it''s -- still a string' AS s FROM t; -- zz trailing",
      '/* zz block',
      '   zz two */ SELECT 1;',
    ].join('\n');
    const out = await blanked('db/tables.sql', sql);
    expect(out).toBe(
      expected(sql, [
        '-- zz one row per item, never reused',
        'zz always 1',
        'zz table note',
        '/* zz inline */',
        '-- zz trailing',
        '/* zz block\n   zz two */',
      ]),
    );
    expect(out).not.toContain('zz');
    expect(out).toContain("DEFAULT '-- not a comment'");
    expect(out).toContain("'it''s -- still a string'");
  });

  it('blanks Swift and Kotlin comments, nested block comments too, and leaves strings and urls alone', async () => {
    const swift = [
      '// zz file note',
      'let url = "http://x" // zz trailing',
      'let s = "/* not a comment */"',
      '/* zz outer /* zz inner */ zz still */ let n = 1',
      'let m = """',
      '// inside a multi-line string',
      '"""',
    ].join('\n');
    const outSwift = await blanked('Sources/A.swift', swift);
    expect(outSwift).toBe(
      expected(swift, ['// zz file note', '// zz trailing', '/* zz outer /* zz inner */ zz still */']),
    );
    expect(outSwift).toContain('// inside a multi-line string');
    const kt = [
      '/** zz doc */',
      'fun f(): String = "// not a comment" // zz trailing',
      "val c = '\"' // zz after a char",
    ].join('\n');
    const outKt = await blanked('src/A.kt', kt);
    expect(outKt).toBe(expected(kt, ['/** zz doc */', '// zz trailing', '// zz after a char']));
  });

  it('shows a file as it is when its strings or comments do not close, rather than guess', async () => {
    const broken = 'let s = "never closed\n// zz would be blanked if the scan were trusted\n';
    expect(await blanked('Sources/B.swift', broken)).toBe(broken);
    const open = 'SELECT 1; /* zz never closed\nSELECT 2;\n';
    expect(await blanked('db/open.sql', open)).toBe(open);
  });

  it('keeps every line and column, with CRLF line ends', async () => {
    const text = 'let a = 1 // zz one\r\nlet b = 2\r\n/* zz two */ let c = 3\r\n';
    const out = await blanked('Sources/C.swift', text);
    expect(out.split('\n').map((l) => l.length)).toEqual(text.split('\n').map((l) => l.length));
    expect(out).toContain('let b = 2');
    expect(out).not.toContain('zz');
  });
});
