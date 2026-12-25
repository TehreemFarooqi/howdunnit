import { tempDir } from '../../../helpers/temp';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pathTokens, symbolTokensOf } from '../../../../src/main/brain/index/repo-index';
import { REPO_SCHEMA, Store } from '../../../../src/main/brain/index/store';
import { storeRepoFile } from '../../../../src/main/brain/index/sync';
import { syncProject as syncWithGit, type SyncOptions } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { createFixtureProject } from '../../../helpers/fixture-project';
import { SECRET_SHAPES } from '../../../helpers/secret-shapes';

// None of these tests is about git: the sync gets a runner that starts none, and the folder is walked.
const syncProject = (o: SyncOptions) => syncWithGit({ git: fakeGit(), ...o });

// Every temp folder a test makes is removed afterwards, whether the test passed or not.
const made: string[] = [];
const fixture = (prefix: string): ReturnType<typeof createFixtureProject> => {
  const dir = tempDir(prefix);
  made.push(dir);
  return createFixtureProject(dir);
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('pathTokens and symbolTokensOf', () => {
  it('splits paths and identifiers into searchable words', () => {
    expect(pathTokens('src/main/brainStore.ts')).toBe('src main brainstore brain store ts');
    expect(
      symbolTokensOf({
        lang: 'ts',
        role: 'code',
        method: 'tree-sitter',
        imports: [],
        symbols: [
          { name: 'claimJobs', kind: 'function', startLine: 1, endLine: 2, depth: 0 },
          { name: 'MAX_ITEMS', kind: 'const', startLine: 3, endLine: 3, depth: 0 },
        ],
      }),
    ).toBe('claimjobs claim jobs max_items max items');
  });
});

describe('a full sync', () => {
  it('fills the file table, symbols, imports, edges and ranks, and marks the index current', async () => {
    const fx = fixture('fi-');
    writeFileSync(
      join(fx.project, 'src', 'main.ts'),
      "import { claimJobs } from './queue';\nexport function main() { return claimJobs(1); }\n",
    );
    const db = join(fx.base, 'i.db');
    await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
    const s = new Store(db);
    try {
      expect(s.fileTable.hasCurrentFileIndex()).toBe(true);
      expect(s.meta.get('repo-schema')).toBe(String(REPO_SCHEMA));
      const rows = s.fileTable.fileIndexRows();
      expect(rows.map((r) => r.rel)).toEqual(['src/billing.ts', 'src/main.ts', 'src/notes.ts', 'src/queue.ts']);
      const queue = rows.find((r) => r.rel === 'src/queue.ts')!;
      expect(s.symbols.symbolsOfFile(queue.id).map((x) => x.name)).toContain('claimJobs');
      expect(s.imports.edgeCount()).toBe(1);
      expect(queue.rank).toBeGreaterThan(rows.find((r) => r.rel === 'src/billing.ts')!.rank);
    } finally {
      s.close();
    }
  });

  it('rebuilds an index from an older parser cleanly: old windows replaced, history kept, new tables filled', async () => {
    const fx = fixture('fi-old-');
    const db = join(fx.base, 'i.db');
    await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
    const queuePath = join(fx.project, 'src', 'queue.ts');
    let history: number;
    {
      const s = new Store(db);
      history = s.docs.count('message');
      // Put the index back into the state of an index made before the file table: legacy window docs, no file table, no schema marker.
      s.docs.replaceSource(queuePath, [
        {
          kind: 'code',
          source: queuePath,
          locator: 'L1-60',
          ts: 1,
          text: 'File: src/queue.ts (lines 1-60)\nLEGACYMARK',
        },
      ]);
      for (const r of s.fileTable.fileIndexRows()) s.fileTable.deleteFileIndex(r.path);
      s.meta.set('repo-schema', '1');
      s.close();
    }
    const old = new Store(db);
    expect(old.fileTable.hasCurrentFileIndex()).toBe(false);
    old.close();
    await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
    const s = new Store(db);
    try {
      expect([...s.docs.allTexts()].some((t) => t.text.includes('LEGACYMARK'))).toBe(false);
      expect(s.fileTable.fileIndexRows().length).toBe(3);
      expect(s.docs.count('message')).toBe(history);
      expect(s.fileTable.hasCurrentFileIndex()).toBe(true);
    } finally {
      s.close();
    }
  });

  it('removes a deleted file from the file table on the next sync, and leaves ineligible files out', async () => {
    const fx = fixture('fi-del-');
    mkdirSync(join(fx.project, 'img'), { recursive: true });
    writeFileSync(join(fx.project, 'img', 'a.png'), Buffer.from([0x89, 0x50, 0, 0]));
    writeFileSync(join(fx.project, '.env'), `API_TOKEN=${'abc'}${'12345678'}\n`);
    writeFileSync(join(fx.project, 'blank.ts'), '\n\n');
    const db = join(fx.base, 'i.db');
    const coverage = await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
    expect(coverage.repo.skipped).toMatchObject({ binary: 1, blank: 1, 'secret-file': 1 });
    let s = new Store(db);
    expect(s.fileTable.fileIndexRows().map((r) => r.rel)).toEqual(['src/billing.ts', 'src/notes.ts', 'src/queue.ts']);
    s.close();
    rmSync(join(fx.project, 'src', 'billing.ts'));
    await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
    s = new Store(db);
    expect(s.fileTable.fileIndexRows().map((r) => r.rel)).not.toContain('src/billing.ts');
    s.close();
  });

  it('redacts secret shapes that only the secretlint pass knows in a symbol name and an import spec before storing them', async () => {
    const fx = fixture('fi-leak-');
    const { slackWebhook, slackToken, npmToken, sendgridKey } = SECRET_SHAPES;
    writeFileSync(
      join(fx.project, 'src', 'hooks.ts'),
      `import a from "${slackWebhook}";
import b from "${slackToken}";
`,
    );
    writeFileSync(
      join(fx.project, 'src', 'leak.ts'),
      `import mail from "${sendgridKey}";\nexport const ${npmToken} = 1;\n`,
    );
    const db = join(fx.base, 'i.db');
    await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
    const s = new Store(db);
    try {
      const everything = [
        ...[...s.docs.allTexts()].map((t) => t.text),
        ...[...s.fileTable.allFileTexts()].map((t) => t.text),
        ...[...s.fileTable.allSymbolTexts()].map((t) => t.text),
      ]
        .join('\n')
        .toLowerCase();
      for (const secret of Object.values(SECRET_SHAPES))
        expect(everything, secret.slice(0, 8)).not.toContain(secret.toLowerCase());
      const hooks = s.fileTable.fileIndexRow(join(fx.project, 'src', 'hooks.ts'));
      expect(hooks).toBeTruthy();
      const specs = s.imports.importsOfFile(hooks!.id).map((i) => i.spec);
      expect(specs.length).toBeGreaterThan(0);
      expect(specs.some((spec) => spec.includes('[REDACTED'))).toBe(true);
    } finally {
      s.close();
    }
  });
});

describe('a file that starts with a byte order mark', () => {
  it('is indexed like any other and its first symbol is found', async () => {
    const fx = fixture('fi-bom-');
    try {
      writeFileSync(
        join(fx.project, 'src', 'bom.ts'),
        String.fromCharCode(0xfeff) + 'export function bomFirst() { return 1; }\n',
      );
      const db = join(fx.base, 'i.db');
      await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
      const s = new Store(db);
      try {
        const row = s.fileTable.fileIndexRow(join(fx.project, 'src', 'bom.ts'))!;
        expect(s.symbols.symbolsOfFile(row.id).map((x) => x.name)).toContain('bomFirst');
      } finally {
        s.close();
      }
    } finally {
      rmSync(fx.base, { recursive: true, force: true });
    }
  });
});

describe('the repo-schema marker', () => {
  it('comes off when a rebuild starts, stays off if the pass is interrupted, and is back after the next full pass', async () => {
    const fx = fixture('fi-marker-');
    try {
      const db = join(fx.base, 'i.db');
      await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
      let s = new Store(db);
      const codeDocs = s.docs.count('code');
      s.meta.set('index-version', 'older'); // forces a full re-read
      s.close();
      let seen = 0;
      await expect(
        syncProject({
          projectDir: fx.project,
          dbPath: db,
          claudeDir: fx.claudeDir,
          progress: (p) => {
            if (p.phase === 'code' && (p.done ?? 0) >= 2 && ++seen === 1) throw new Error('interrupted');
          },
        }),
      ).rejects.toThrow('interrupted');
      s = new Store(db);
      expect(s.meta.get('repo-schema')).toBe('0');
      expect(s.fileTable.hasCurrentFileIndex()).toBe(false);
      expect(s.docs.count('code')).toBeGreaterThan(0); // the older documents are still there
      expect(s.docs.count('code')).toBeLessThanOrEqual(codeDocs + 2);
      s.close();
      await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
      s = new Store(db);
      expect(s.fileTable.hasCurrentFileIndex()).toBe(true);
      expect(s.fileTable.fileIndexRows().length).toBe(3);
      s.close();
    } finally {
      rmSync(fx.base, { recursive: true, force: true });
    }
  });

  it('is never written when git cannot list the files', async () => {
    const fx = fixture('fi-nogit-');
    try {
      mkdirSync(join(fx.project, '.git')); // looks like a repository, is not one
      const db = join(fx.base, 'i.db');
      const coverage = await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
      expect(coverage.repo.problem).toBeTruthy();
      const s = new Store(db);
      try {
        expect(s.fileTable.hasCurrentFileIndex()).toBe(false);
        expect(s.meta.get('repo-schema')).toBeUndefined();
      } finally {
        s.close();
      }
    } finally {
      rmSync(fx.base, { recursive: true, force: true });
    }
  });
});

describe('storeRepoFile and file lines', () => {
  it('re-checks the size limit on what it read, and does not count the empty piece after a trailing newline', async () => {
    const fx = fixture('fi-grow-');
    try {
      const db = join(fx.base, 'i.db');
      const s = new Store(db);
      try {
        const big = join(fx.project, 'src', 'grown.ts');
        writeFileSync(big, `export const x = 1;\n${'// filler line\n'.repeat(700_000)}`);
        expect(await storeRepoFile(s, { abs: big, rel: 'src/grown.ts', size: 100, mtimeMs: 1 })).toBe('too-large');
        expect(s.fileTable.fileIndexRow(big)).toBeUndefined();
        expect(s.docs.count('code')).toBe(0);
        const two = join(fx.project, 'src', 'two.ts');
        writeFileSync(two, 'export const a = 1;\nexport const b = 2;\n');
        expect(await storeRepoFile(s, { abs: two, rel: 'src/two.ts', size: 40, mtimeMs: 1 })).toBe('text');
        expect(s.fileTable.fileIndexRow(two)!.lines).toBe(2);
      } finally {
        s.close();
      }
    } finally {
      rmSync(fx.base, { recursive: true, force: true });
    }
  });

  it('fails a windowed file as binary when a NUL byte sits past the first 64 KiB', async () => {
    const fx = fixture('fi-nul-');
    const s = new Store(join(fx.base, 'i.db'));
    try {
      const body = 'export const value = 1; // filler filler filler\n'.repeat(30_000);
      const code = join(fx.project, 'src', 'nul.ts');
      writeFileSync(code, `${body}export const x = "a\0b";\n`);
      expect(await storeRepoFile(s, { abs: code, rel: 'src/nul.ts', size: body.length + 30, mtimeMs: 1 })).toBe(
        'binary',
      );
      expect(s.fileTable.fileIndexRow(code)).toBeUndefined();
      expect(s.docs.count('code')).toBe(0);
    } finally {
      s.close();
    }
  });

  it('reads a large file of settings in windows as one of settings', async () => {
    const fx = fixture('fi-win-set-');
    const s = new Store(join(fx.base, 'i.db'));
    try {
      const body = `${'name: maple # filler filler filler filler\n'.repeat(30_000)}db_password: correcthorsebattery\n`;
      const file = join(fx.project, 'src', 'wide.yaml');
      writeFileSync(file, body);
      expect(await storeRepoFile(s, { abs: file, rel: 'src/wide.yaml', size: body.length, mtimeMs: 1 })).toBe('text');
      const hits = s.docs.search('maple', 1000);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.map((h) => h.text).join()).not.toContain('correcthorsebattery');
    } finally {
      s.close();
    }
  });

  it('reads a 1 to 8 MiB code file in windows without symbols, and skips other kinds of file of that size', async () => {
    const fx = fixture('fi-win-');
    try {
      const s = new Store(join(fx.base, 'i.db'));
      try {
        const body = 'export const value = 1; // filler filler filler\n'.repeat(30_000);
        const code = join(fx.project, 'src', 'wide.ts');
        writeFileSync(code, body);
        expect(await storeRepoFile(s, { abs: code, rel: 'src/wide.ts', size: body.length, mtimeMs: 1 })).toBe('text');
        expect(s.fileTable.fileIndexRow(code)).toMatchObject({ lines: 30_000, method: 'none', role: 'code' });
        expect(s.docs.count('code')).toBeGreaterThan(100);
        const notes = join(fx.project, 'src', 'wide.txt');
        writeFileSync(notes, body);
        expect(await storeRepoFile(s, { abs: notes, rel: 'src/wide.txt', size: body.length, mtimeMs: 1 })).toBe(
          'too-large',
        );
      } finally {
        s.close();
      }
    } finally {
      rmSync(fx.base, { recursive: true, force: true });
    }
  });
});
