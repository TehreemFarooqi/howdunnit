import { tempDir } from '../../../helpers/temp';
import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncProject as syncWithGit, type SyncOptions } from '../../../../src/main/brain/sync-project';
import { syncIndex } from '../../../../src/main/brain/index/sync';
import { runGit, type GitRunner } from '../../../../src/main/brain/index/git';
import { failingFs } from '../../../helpers/failing-fs';
import { coverageSummary, formatCoverage } from '../../../../src/main/brain/index/coverage';
import { ClaudeCodeSource } from '../../../../src/main/brain/index/sources/claude-code';
import { CursorSource } from '../../../../src/main/brain/index/sources/cursor';
import type { Coverage } from '../../../../src/main/brain/types';
import { fakeGit, fakeGitOver, filesUnder } from '../../../helpers/fake-git';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';
import { Store } from '../../../../src/main/brain/index/store';
import { toFtsQuery } from '../../../../src/main/brain/retrieve/query';
import { encodeProjectPath } from '../../../../src/main/brain/index/paths';
import type { DocKind } from '../../../../src/main/brain/types';

function setup() {
  const base = tempDir('sync-');
  const project = join(base, 'example');
  mkdirSync(join(project, 'src'), { recursive: true });
  writeFileSync(join(project, 'README.md'), '# Example\n\nBilling service.\n');
  writeFileSync(join(project, 'src', 'queue.ts'), 'export function claimJobs() { /* Postgres SKIP LOCKED */ }\n');
  const claude = join(base, 'claude');
  const dir = join(claude, 'projects', encodeProjectPath(project));
  mkdirSync(dir, { recursive: true });
  let n = 0;
  const line = (cwd: string, text: string) =>
    JSON.stringify({
      type: 'user',
      cwd,
      timestamp: '2026-10-01T10:00:00Z',
      uuid: `u${++n}`,
      message: { content: text },
    });
  const session = (id: string, lines: string[], folder = dir) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${id}.jsonl`), lines.join('\n'));
    return join(folder, `${id}.jsonl`);
  };
  return { base, project, claude, dir, line, session, db: join(base, 'index.db') };
}

/**
 * A sync that starts no git: the folder reads as one git does not know, so it is walked. A test about what git lists, reads
 * or reports passes `git: runGit` and gets the real git.
 */
const syncProject = (o: SyncOptions) => syncWithGit({ git: fakeGit(), ...o });

const find = (db: string, q: string) => {
  const s = new Store(db);
  try {
    return s.docs.search(toFtsQuery(q) ?? '""', 10).map((h) => h.text);
  } finally {
    s.close();
  }
};

const nl = String.fromCharCode(10);

describe('syncProject', () => {
  it('indexes code and the project’s own sessions, and reports coverage', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'We deploy with shipit')]);
    writeFileSync(join(t.project, 'notes.dat'), Buffer.from('saved as UTF-16', 'utf16le'));
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(c.sessions.included).toBe(1);
    expect(c.historyAvailable).toBe(true);
    expect(c.repo.files).toBe(1);
    expect(c.repo.skipped.binary).toBe(1);
    expect(find(t.db, 'shipit').join()).toContain('We deploy with shipit');
    expect(find(t.db, 'claimJobs').join()).toContain('claimJobs');
  });

  it('leaves prose documentation out of the index and counts it', async () => {
    const t = setup();
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(c.repo.skipped.documentation).toBe(1);
    expect(c.repo.files).toBe(1);
    expect(find(t.db, 'readme words billing service').join()).not.toContain('Billing service');
    const s = new Store(t.db);
    try {
      expect(s.files.all('repo').map((r) => r.path)).toEqual([join(t.project, 'src', 'queue.ts')]);
    } finally {
      s.close();
    }
  });

  it('keeps the pieces of a file that did not change, and drops those of one that is gone', async () => {
    const t = setup();
    writeFileSync(join(t.project, 'src', 'gone.ts'), 'export const gone = 1;\n');
    const ids = async (): Promise<Array<[string, number]>> => {
      await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
      const s = new Store(t.db);
      try {
        return s.pieces.all().map((p) => [p.rel, p.id]);
      } finally {
        s.close();
      }
    };
    const first = await ids();
    expect(new Set(first.map(([rel]) => rel))).toEqual(new Set(['src/gone.ts', 'src/queue.ts']));
    expect(await ids()).toEqual(first);
    rmSync(join(t.project, 'src', 'gone.ts'));
    expect(new Set((await ids()).map(([rel]) => rel))).toEqual(new Set(['src/queue.ts']));
  });

  it('gives no piece for a secret file, an ignored one or a document', async () => {
    const t = setup();
    mkdirSync(join(t.project, 'private'), { recursive: true });
    writeFileSync(join(t.project, '.env'), 'PIECEMARK_ENV=1\n');
    writeFileSync(join(t.project, 'private', 'notes.ts'), 'export const PIECEMARK_PRIVATE = 1;\n');
    writeFileSync(join(t.project, 'notes.md'), '# PIECEMARK_DOCUMENT\n');
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude, excludeGlobs: ['private'] });
    const s = new Store(t.db);
    try {
      expect(s.pieces.all().length).toBeGreaterThan(0);
      expect(s.pieces.all().filter((p) => p.text.includes('PIECEMARK'))).toEqual([]);
    } finally {
      s.close();
    }
  });

  it('skips a file with a generated header, counts it, and still counts it on a later sync', async () => {
    const t = setup();
    writeFileSync(
      join(t.project, 'src', 'schema.pb.go'),
      '// Code generated by protoc-gen-go. DO NOT EDIT.\npackage schema\nfunc ProtoUniqueMarker() {}\n',
    );
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(c.repo.skipped.generated).toBe(1);
    expect(c.repo.files).toBe(1);
    expect(find(t.db, 'ProtoUniqueMarker')).toEqual([]);
    const again = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(again.repo.skipped.generated).toBe(1);
  });

  it(
    'indexes a generated-looking file the user re-included with -linguist-generated',
    async () => {
      const t = setup();
      const git = (...a: string[]) =>
        execFileSync('git', ['-C', t.project, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], {
          stdio: 'pipe',
        });
      git('init', '-q');
      writeFileSync(join(t.project, '.gitattributes'), 'src/kept.pb.go -linguist-generated\n');
      writeFileSync(
        join(t.project, 'src', 'kept.pb.go'),
        '// Code generated by hand. DO NOT EDIT.\nfunc KeptUniqueMarker() {}\n',
      );
      const c = await syncProject({ git: runGit, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
      expect(c.repo.skipped.generated).toBeUndefined();
      expect(find(t.db, 'KeptUniqueMarker').join()).toContain('KeptUniqueMarker');
    },
    REAL_GIT_LIMIT,
  );

  it('indexes a minified file the user re-included with a ! glob, but still skips binary and non-UTF-8', async () => {
    const t = setup();
    mkdirSync(join(t.project, 'dist'), { recursive: true });
    writeFileSync(join(t.project, 'dist', 'bundle.min.js'), 'function BundleUniqueMarker(){}'.padEnd(6000, ';'));
    writeFileSync(join(t.project, 'dist', 'blob.js'), Buffer.from([0x66, 0x00, 0x67]));
    writeFileSync(join(t.project, 'dist', 'latin.js'), Buffer.from([0x63, 0xc3, 0x28]));
    const c = await syncProject({
      git: fakeGitOver(t.project),
      projectDir: t.project,
      dbPath: t.db,
      claudeDir: t.claude,
      excludeGlobs: ['!dist/**'],
    });
    expect(find(t.db, 'BundleUniqueMarker').join()).toContain('BundleUniqueMarker');
    expect(c.repo.skipped.binary).toBe(1);
    expect(c.repo.skipped['not-utf8']).toBe(1);
  });

  it('indexes a linker-script .map and a long-lined .ts file, and skips JSON source maps', async () => {
    const t = setup();
    writeFileSync(join(t.project, 'src', 'x.exports.map'), 'LinkerScriptMarker {\n  global: foo;\n  local: *;\n};\n');
    writeFileSync(join(t.project, 'src', 'app.js.map'), '{"version":3,"sources":["zqsrcmark.ts"],"mappings":"AAAA"}');
    writeFileSync(join(t.project, 'src', 'x.map'), '{"version":3,"sources":["zqjsonmark.ts"],"mappings":"AAAA"}');
    const wide = Array.from({ length: 4 }, (_, i) => `export const table${i} = "${'w'.repeat(5000)}";`).join('\n');
    writeFileSync(join(t.project, 'src', 'wide.ts'), `${wide}\nexport function WideTsMarker() {}\n`);
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(find(t.db, 'LinkerScriptMarker').join()).toContain('LinkerScriptMarker');
    expect(find(t.db, 'WideTsMarker').join()).toContain('WideTsMarker');
    expect(find(t.db, 'zqjsonmark')).toEqual([]);
    expect(find(t.db, 'zqsrcmark')).toEqual([]);
    expect(c.repo.skipped.minified).toBe(2);
  });

  it('does not index documentation even when a ! pattern names it', async () => {
    const t = setup();
    mkdirSync(join(t.project, 'docs'), { recursive: true });
    writeFileSync(join(t.project, 'docs', 'a.md'), 'DocsUniqueMarker prose\n');
    const c = await syncProject({
      git: fakeGitOver(t.project),
      projectDir: t.project,
      dbPath: t.db,
      claudeDir: t.claude,
      excludeGlobs: ['!docs/**', '!README.md'],
    });
    expect(find(t.db, 'DocsUniqueMarker')).toEqual([]);
    expect(c.repo.skipped.documentation).toBe(2);
  });

  it('drops documentation rows that an older index already held', async () => {
    const t = setup();
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    const readme = join(t.project, 'README.md');
    const s = new Store(t.db);
    try {
      s.files.putFile({ path: readme, kind: 'repo', size: 1, mtimeMs: 1, present: true, info: '{}' });
      s.docs.replaceSource(readme, [
        { kind: 'doc', source: readme, locator: 'L1', ts: 0, text: 'OLD-README-ROWS from an older index' },
      ]);
    } finally {
      s.close();
    }
    expect(find(t.db, 'OLD-README-ROWS')).toHaveLength(1);
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(find(t.db, 'OLD-README-ROWS')).toEqual([]);
  });

  it('reads a file again that an older index recorded as too large, once the repo schema moved on', async () => {
    const t = setup();
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    const queue = join(t.project, 'src', 'queue.ts');
    const s = new Store(t.db);
    try {
      // What an older index holds for a file it refused: no rows, and a files row that says why.
      const row = s.files.get(queue);
      s.docs.deleteSource(queue);
      s.fileTable.deleteFileIndex(queue);
      s.files.putFile({ ...row!, info: '{"skipped":"too-large"}' });
      s.meta.set('repo-schema', '2'); // the schema value before prose docs left the index
    } finally {
      s.close();
    }
    expect(find(t.db, 'claimJobs')).toEqual([]);
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(find(t.db, 'claimJobs')).toHaveLength(1);
    expect(c.repo.skipped['too-large']).toBeUndefined();
  });

  it('re-parses unchanged sessions once when the index was written by an older parser', async () => {
    const t = setup();
    const path = t.session('s1', [t.line(t.project, 'We deploy with shipit')]);
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    const s = new Store(t.db);
    try {
      // What an older parser stored: no parser version in the signature, and docs the current parser would not write.
      const sig = JSON.parse(s.meta.get('classification') ?? '[]') as unknown[];
      s.meta.set('classification', JSON.stringify(typeof sig[0] === 'number' ? sig.slice(1) : sig));
      s.docs.replaceSource(path, [
        { kind: 'message', source: path, locator: 's1#old', ts: 0, text: 'STALE-THINKING from an old parser' },
      ]);
    } finally {
      s.close();
    }
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(find(t.db, 'STALE-THINKING')).toEqual([]);
    expect(find(t.db, 'shipit').join()).toContain('We deploy with shipit');
  });

  it('applies the current rules to snippets kept from sessions Claude Code has deleted', async () => {
    const t = setup();
    const path = t.session('s1', [t.line(t.project, 'We deploy with shipit')]);
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    const s = new Store(t.db);
    try {
      // What an older parser stored: no parser version in the signature, thinking blocks and another folder's content.
      const sig = JSON.parse(s.meta.get('classification') ?? '[]') as unknown[];
      s.meta.set('classification', JSON.stringify(typeof sig[0] === 'number' ? sig.slice(1) : sig));
      s.docs.replaceSource(path, [
        { kind: 'message', source: path, locator: 's1#a', ts: 0, text: 'User: We deploy with shipit' },
        { kind: 'thinking' as DocKind, source: path, locator: 's1#b', ts: 0, text: 'brooding-thoughts' },
        {
          kind: 'action',
          source: path,
          locator: 's1#c',
          ts: 0,
          text: 'Read\nfile: D:\\other\\plan.md\n→ OLD-OUTSIDE-CONTENT',
        },
        { kind: 'action', source: path, locator: 's1#d', ts: 0, text: 'Bash: Run tests\n$ npm test\n→ 12 passed' },
        {
          kind: 'message',
          source: path,
          locator: 's1#e',
          ts: 0,
          text: `User: the maps key is ${['AIza', 'Sy', 'D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T'].join('')}`,
        },
      ]);
    } finally {
      s.close();
    }
    rmSync(path);
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(c.sessions.keptFromDeleted).toBe(1);
    const all = find(t.db, 'shipit thinking block other content plan read run tests passed').join('\n');
    expect(all).toContain('We deploy with shipit');
    expect(all).toContain('Bash: Run tests\n$ npm test\n→ 12 passed');
    expect(all).toContain('Read\n[outside this project: not indexed]');
    expect(all).not.toContain('brooding-thoughts');
    expect(all).not.toContain('OLD-OUTSIDE-CONTENT');
    // Snippets kept from a deleted session get today's redaction too.
    expect(find(t.db, 'maps key').join('\n')).toContain('the maps key is [REDACTED:api-key]');
  });

  it('leaves out other sessions’ scratch files when another folder shares the project’s Claude Code name', async () => {
    const base = tempDir('sync-');
    const project = join(base, 'example-app');
    mkdirSync(project);
    writeFileSync(join(project, 'README.md'), '# Example\n');
    mkdirSync(join(base, 'example_app')); // a different project that Claude Code files under the same name
    const claude = join(base, 'claude');
    const dir = join(claude, 'projects', encodeProjectPath(project));
    mkdirSync(dir, { recursive: true });
    const scratch = `C:\\Users\\x\\AppData\\Local\\Temp\\claude\\${encodeProjectPath(project)}\\other-sid\\scratchpad\\a.txt`;
    const rec = (o: Record<string, unknown>, uuid: string) =>
      JSON.stringify({ cwd: project, timestamp: '2026-10-01T10:00:00Z', uuid, ...o });
    writeFileSync(
      join(dir, 's1.jsonl'),
      [
        rec(
          {
            type: 'assistant',
            message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: scratch } }] },
          },
          'u1',
        ),
        rec(
          {
            type: 'user',
            message: {
              content: [{ type: 'tool_result', tool_use_id: 't1', content: 'SCRATCH-OUT from the other project' }],
            },
          },
          'u2',
        ),
      ].join('\n'),
    );
    const db = join(base, 'index.db');
    await syncProject({ projectDir: project, dbPath: db, claudeDir: claude });
    const s = new Store(db);
    try {
      expect([...s.docs.allTexts()].map((d) => d.text).join('\n')).not.toContain('SCRATCH-OUT');
    } finally {
      s.close();
    }
  });

  it('leaves out sessions recorded in a separate git repository inside the project', async () => {
    const t = setup();
    const lib = join(t.project, 'vendor', 'lib');
    mkdirSync(join(lib, '.git'), { recursive: true });
    t.session('s1', [t.line(t.project, 'Main project work')]);
    t.session(
      's2',
      [t.line(lib, 'NESTED-WORK in the vendored library')],
      join(t.claude, 'projects', encodeProjectPath(lib)),
    );
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(c.sessions.included).toBe(1);
    expect(c.excludedSessions).toEqual([expect.objectContaining({ sessionId: 's2', reason: 'nested-repo' })]);
    expect(find(t.db, 'NESTED-WORK')).toEqual([]);
  });

  it('reports no history when Claude Code has none for the folder', async () => {
    const t = setup();
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(c.historyAvailable).toBe(false);
    expect(c.sessions.included).toBe(0);
    expect(c.repo.files).toBe(1);
  });

  it('never mixes in a look-alike project or a session that wandered outside', async () => {
    const t = setup();
    const lookalike = join(t.base, 'example2');
    t.session(
      'other',
      [t.line(lookalike, 'flamingo ledger')],
      join(t.claude, 'projects', encodeProjectPath(lookalike)),
    );
    t.session('mixed', [t.line(t.project, 'start'), t.line(lookalike, 'wanderedoff note')]);
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(find(t.db, 'flamingo')).toEqual([]);
    expect(find(t.db, 'wanderedoff')).toEqual([]);
    expect(c.excludedSessions.map((e) => e.sessionId)).toEqual(['mixed']); // the look-alike's own session is not reported
  });

  it('uses a previous location only after the user confirms it', async () => {
    const t = setup();
    const old = join(t.base, 'old-laptop', 'example');
    t.session('old', [t.line(old, 'oldlocation note')]);
    const first = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(first.suggestedPreviousLocations).toEqual([old]);
    expect(find(t.db, 'oldlocation')).toEqual([]);
    const second = await syncProject({
      projectDir: t.project,
      dbPath: t.db,
      claudeDir: t.claude,
      previousLocations: [old],
    });
    expect(second.suggestedPreviousLocations).toEqual([]);
    expect(find(t.db, 'oldlocation').join()).toContain('oldlocation note');
  });

  it('includes sessions recorded in a registered git worktree of the project', async () => {
    const t = setup();
    const wt = join(t.base, 'wt', 'feature');
    mkdirSync(wt, { recursive: true });
    t.session('wt', [t.line(wt, 'worktreenote about flags')], join(t.claude, 'projects', encodeProjectPath(wt)));
    // What git prints for a worktree list: howdunnit reads the `worktree <path>` lines; git itself is not under test.
    const git = fakeGit({
      files: () => filesUnder(t.project),
      worktrees: `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`,
    });
    const c = await syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(c.sessions.included).toBe(1);
    expect(find(t.db, 'worktreenote')).toHaveLength(1);
  });

  it(
    'does not widen to an enclosing git repo when the project is a plain folder inside it',
    async () => {
      const base = tempDir('home-');
      const home = join(base, 'home');
      const project = join(home, 'projects', 'example');
      const clientb = join(home, 'projects', 'clientb');
      mkdirSync(project, { recursive: true });
      mkdirSync(clientb, { recursive: true });
      const git = (...args: string[]) =>
        execFileSync('git', ['-C', home, '-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
          stdio: 'pipe',
        });
      git('init', '-q');
      writeFileSync(join(clientb, 'pricing.md'), 'pricing\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'clientb pricing sheet');
      writeFileSync(join(project, 'app.ts'), 'export const example = 1;\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'example app');
      const claude = join(base, 'claude');
      let n = 0;
      const session = (cwd: string, text: string) => {
        const dir = join(claude, 'projects', encodeProjectPath(cwd));
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, `s${++n}.jsonl`),
          JSON.stringify({
            type: 'user',
            cwd,
            timestamp: '2026-10-01T10:00:00Z',
            uuid: `u${n}`,
            message: { content: text },
          }),
        );
      };
      session(clientb, 'CLIENTB confidential pricing');
      session(home, 'homenote from the home folder');
      session(project, 'examplenote about the app');
      const db = join(base, 'index.db');
      const c = await syncProject({ git: runGit, projectDir: project, dbPath: db, claudeDir: claude });
      expect(c.sessions.included).toBe(1);
      expect(find(db, 'CLIENTB')).toEqual([]);
      expect(find(db, 'homenote')).toEqual([]);
      expect(find(db, 'pricing sheet')).toEqual([]);
      expect(find(db, 'example app').join()).toContain('example app');
    },
    REAL_GIT_LIMIT,
  );

  it('counts commits, not the chunks of a long commit message', async () => {
    const t = setup();
    const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const body = Array.from({ length: 400 }, (_, i) => `detail line ${i}`).join(nl);
    const git = fakeGit({
      files: () => filesUnder(t.project),
      commitLog: `${sha}\x1f2026-10-01T10:00:00+00:00\x1flong change\x1f${body}\x1e`,
    });
    expect((await syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude })).commits).toBe(1);
  });

  it('keeps a worktree’s sessions after the worktree is removed', async () => {
    const t = setup();
    const wt = join(t.base, 'wt', 'feature');
    mkdirSync(wt, { recursive: true });
    t.session('wt', [t.line(wt, 'worktreenote about flags')], join(t.claude, 'projects', encodeProjectPath(wt)));
    let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
    await syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    listed = `worktree ${t.project}${nl}`; // git no longer lists it
    const c = await syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(c.sessions.included).toBe(1);
    expect(find(t.db, 'worktreenote')).toHaveLength(1);
  });

  it('does not take in new sessions from a worktree that git no longer lists, and keeps the ones it already had', async () => {
    const t = setup();
    const wt = join(t.base, 'wt', 'feature');
    mkdirSync(wt, { recursive: true });
    const wtHistory = join(t.claude, 'projects', encodeProjectPath(wt));
    t.session('wt', [t.line(wt, 'worktreenote about flags')], wtHistory);
    let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
    await syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    listed = `worktree ${t.project}${nl}`; // git no longer lists it: the folder is now someone else's
    t.session('wt-later', [t.line(wt, 'laterworktreenote about another repo')], wtHistory);
    const c = await syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(c.sessions.included).toBe(1);
    expect(find(t.db, 'worktreenote')).toHaveLength(1);
    expect(find(t.db, 'laterworktreenote')).toEqual([]);
    // Listed again, its new sessions are the project's again.
    listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
    expect(
      (await syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude })).sessions.included,
    ).toBe(2);
    expect(find(t.db, 'laterworktreenote')).toHaveLength(1);
  });

  it('keeps a worktree it remembers as it was written, not as where a link there leads now', async () => {
    const t = setup();
    const wt = join(t.base, 'wt', 'feature');
    const other = join(t.base, 'other');
    mkdirSync(wt, { recursive: true });
    mkdirSync(other, { recursive: true });
    let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
    const sync = () => syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    await sync();
    rmSync(wt, { recursive: true });
    symlinkSync(other, wt, 'junction');
    listed = `worktree ${t.project}${nl}`;
    await sync();
    const store = new Store(t.db);
    const remembered = store.meta.get('worktrees') ?? '';
    store.close();
    expect(remembered).toContain('feature');
    expect(remembered).not.toContain(JSON.stringify(realpathSync(other)).slice(1, -1));
  });

  // A history folder's name does not tell a retired worktree from a live root's own subfolder: `.`, `-` and `\` all encode
  // to `-`, so these folders also start with the live root's name. A new file there is judged against the live roots only.
  for (const [layout, rel] of [
    ['sibling folder', (project: string) => join(project, '..', 'example-feature')],
    ['subfolder', (project: string) => join(project, '.claude', 'worktrees', 'x')],
  ] as const) {
    it(`takes no new session from a retired worktree that is a ${layout} of the project root, and keeps the ones it had`, async () => {
      const t = setup();
      const wt = rel(t.project);
      mkdirSync(wt, { recursive: true });
      const wtHistory = join(t.claude, 'projects', encodeProjectPath(wt));
      t.session('wt', [t.line(wt, 'worktreenote about flags')], wtHistory);
      let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
      const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
      await syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
      listed = `worktree ${t.project}${nl}`;
      t.session('wt-later', [t.line(wt, 'laterworktreenote about another repo')], wtHistory);
      const c = await syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
      expect(c.sessions.included).toBe(1);
      expect(find(t.db, 'worktreenote')).toHaveLength(1);
      expect(find(t.db, 'laterworktreenote')).toEqual([]);
    });
  }

  // History whose only owner is a retired worktree is frozen as it was when the worktree retired: the folder may belong to
  // another repository now, so a changed file there is never read again, and a row that excluded a session grants nothing.
  for (const [layout, rel] of [
    ['separate folder', (project: string) => join(project, '..', 'wt', 'feature')],
    ['sibling folder', (project: string) => join(project, '..', 'example-feature')],
    ['subfolder', (project: string) => join(project, '.claude', 'worktrees', 'x')],
  ] as const) {
    const retiredSetup = () => {
      const t = setup();
      const wt = rel(t.project);
      mkdirSync(wt, { recursive: true });
      const history = join(t.claude, 'projects', encodeProjectPath(wt));
      let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
      const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
      const sync = () => syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
      const retire = () => void (listed = `worktree ${t.project}${nl}`);
      const grow = (id: string, lines: string[]) => {
        const p = t.session(id, lines, history);
        utimesSync(p, new Date(), new Date(Date.now() + 60_000)); // a new mtime as well as a new size
        return p;
      };
      const relist = () => void (listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`);
      const syncWith = (extra: Partial<SyncOptions>) =>
        syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude, ...extra });
      return { t, wt, sync, retire, grow, relist, syncWith, history };
    };

    it(`never includes a retired worktree's session once it grows (${layout}) after it was left out`, async () => {
      const { t, wt, sync, retire, grow } = retiredSetup();
      await sync(); // git lists the worktree once, so it is a known root when it retires
      retire();
      grow('later', [t.line(wt, 'laterworktreenote about another repo')]);
      expect((await sync()).sessions.included).toBe(0);
      grow('later', [
        t.line(wt, 'laterworktreenote about another repo'),
        t.line(wt, 'grownworktreenote with more text'),
      ]);
      const c = await sync();
      expect(c.sessions.included).toBe(0);
      expect(find(t.db, 'grownworktreenote')).toEqual([]);
      expect(find(t.db, 'laterworktreenote')).toEqual([]);
    });

    it(`keeps what a session held while its worktree was listed and reads none of its new text (${layout})`, async () => {
      const { t, wt, sync, retire, grow } = retiredSetup();
      grow('wt', [t.line(wt, 'originalworktreenote about flags')]);
      expect((await sync()).sessions.included).toBe(1);
      retire();
      grow('wt', [
        t.line(wt, 'originalworktreenote about flags'),
        t.line(wt, 'replacedworktreenote from another project'),
      ]);
      const c = await sync();
      expect(c.sessions.included).toBe(1);
      expect(find(t.db, 'originalworktreenote')).toHaveLength(1);
      expect(find(t.db, 'replacedworktreenote')).toEqual([]);
      // Refreshing again changes nothing and the session stays on disk, not marked deleted.
      await sync();
      expect(find(t.db, 'originalworktreenote')).toHaveLength(1);
      expect(find(t.db, 'replacedworktreenote')).toEqual([]);
    });

    it(`keeps a mixed session's stored text once a retired worktree owns it, takes none of its new text (${layout})`, async () => {
      const { t, wt, sync, retire, grow } = retiredSetup();
      grow('mix', [t.line(wt, 'storedmixednote about flags')]);
      await sync();
      retire();
      grow('mix', [
        t.line(wt, 'storedmixednote about flags'),
        t.line(join(t.base, 'other-project'), 'strayothernote from elsewhere'),
      ]);
      expect((await sync()).sessions.included).toBe(1);
      expect(find(t.db, 'storedmixednote')).toHaveLength(1);
      expect(find(t.db, 'strayothernote')).toEqual([]);
    });

    it(`reads what was written while the worktree was retired once git lists it again (${layout})`, async () => {
      const { t, wt, sync, retire, relist, grow } = retiredSetup();
      grow('wt', [t.line(wt, 'beforeretirenote about flags')]);
      await sync();
      retire();
      grow('wt', [t.line(wt, 'beforeretirenote about flags'), t.line(wt, 'whileretirednote written meanwhile')]);
      await sync();
      expect(find(t.db, 'whileretirednote')).toEqual([]);
      relist();
      await sync();
      expect(find(t.db, 'whileretirednote')).toHaveLength(1);
    });

    it(`takes no new text from an excluded session of a retired worktree, even if it records its path (${layout})`, async () => {
      const { t, wt, sync, retire, grow } = retiredSetup();
      grow('away', [t.line(join(t.base, 'other-project'), 'awaynote from elsewhere')]);
      expect((await sync()).sessions.included).toBe(0);
      retire();
      grow('away', [t.line(wt, 'nowinsidenote claims the worktree')]);
      expect((await sync()).sessions.included).toBe(0);
      expect(find(t.db, 'nowinsidenote')).toEqual([]);
    });

    it(`re-redacts the stored text of a frozen session and a frozen memory note, and drops a user-excluded one (${layout})`, async () => {
      const { t, wt, sync, syncWith, retire, grow, history } = retiredSetup();
      const memory = join(history, 'memory');
      mkdirSync(memory, { recursive: true });
      writeFileSync(join(memory, 'MEMORY.md'), 'memory note about flags\n');
      const path = grow('wt', [t.line(wt, 'sessionnote about flags')]);
      await sync();
      retire();
      const key = ['AIza', 'Sy', 'D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T'].join('');
      const s = new Store(t.db);
      try {
        s.docs.replaceSource(path, [
          { kind: 'message', source: path, locator: 'wt#1', ts: 0, text: `User: the maps key is ${key}` },
        ]);
        s.docs.replaceSource(join(memory, 'MEMORY.md'), [
          {
            kind: 'memory',
            source: join(memory, 'MEMORY.md'),
            locator: 'MEMORY.md',
            ts: 0,
            text: `Memory note MEMORY.md
the memory key is ${key}`,
          },
        ]);
        s.meta.set('classification', '');
        s.meta.set('index-version', '0');
      } finally {
        s.close();
      }
      await sync();
      const text = [
        ...(() => {
          const st = new Store(t.db);
          try {
            return [...st.docs.allTexts()];
          } finally {
            st.close();
          }
        })(),
      ]
        .map((d) => d.text)
        .join('\n');
      expect(text).not.toContain(key);
      expect(text).toContain('the maps key is [REDACTED:api-key]');
      expect(text).toContain('the memory key is [REDACTED:api-key]');
      await syncWith({ excludeSessions: ['wt'] });
      expect(find(t.db, 'maps')).toEqual([]);
    });
  }

  it('keeps reading a session of the project’s own folder that moved into a worktree git no longer lists', async () => {
    const t = setup();
    const wt = join(t.base, 'wt', 'feature');
    mkdirSync(wt, { recursive: true });
    let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
    const sync = () => syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    t.session('main', [t.line(t.project, 'projectnote about flags'), t.line(wt, 'firstworktreenote')]);
    await sync();
    listed = `worktree ${t.project}${nl}`;
    const p = t.session('main', [
      t.line(t.project, 'projectnote about flags'),
      t.line(wt, 'firstworktreenote'),
      t.line(wt, 'laterworktreenote still the project’s own'),
    ]);
    utimesSync(p, new Date(), new Date(Date.now() + 60_000));
    await sync();
    expect(find(t.db, 'laterworktreenote')).toHaveLength(1);
  });

  // `my-app` and `my\app` both encode to `my-app`: a retired root's path can name the live project's own history folder.
  const collisionSetup = () => {
    const base = tempDir('collide-');
    const project = join(base, 'my-app');
    const wt = join(base, 'my', 'app');
    mkdirSync(project, { recursive: true });
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(project, 'README.md'), '# My app\n');
    const claude = join(base, 'claude');
    const dir = join(claude, 'projects', encodeProjectPath(project));
    mkdirSync(dir, { recursive: true });
    let listed = `worktree ${project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => filesUnder(project), worktrees: () => listed });
    const db = join(base, 'index.db');
    const sync = () => syncProject({ git, projectDir: project, dbPath: db, claudeDir: claude });
    const write = (id: string, cwds: string[], text: string) => {
      const p = join(dir, `${id}.jsonl`);
      writeFileSync(
        p,
        cwds
          .map((cwd, i) =>
            JSON.stringify({
              type: 'user',
              cwd,
              timestamp: '2026-10-01T10:00:00Z',
              uuid: `${id}${i}`,
              message: { content: `${text} ${i}` },
            }),
          )
          .join('\n'),
      );
      utimesSync(p, new Date(), new Date(Date.now() + 60_000));
    };
    return { project, wt, db, sync, write, retire: () => void (listed = `worktree ${project}${nl}`) };
  };

  it('does not let a retired root vouch for a foreign session whose history folder name collides with the project’s', async () => {
    const c = collisionSetup();
    await c.sync();
    c.retire();
    c.write('foreign', [c.wt], 'collidingforeignnote from a reused path');
    expect((await c.sync()).sessions.included).toBe(0);
    expect(find(c.db, 'collidingforeignnote')).toEqual([]);
  });

  it('judges a session first seen after a worktree retired against the live roots when it goes into the retired path', async () => {
    const c = collisionSetup();
    await c.sync();
    c.retire();
    c.write('fresh', [c.project, c.wt], 'freshstraynote after retirement');
    expect((await c.sync()).sessions.included).toBe(0);
    expect(find(c.db, 'freshstraynote')).toEqual([]);
  });

  it('applies a user exclusion to a session in a folder under a retired root’s name that no root owns', async () => {
    const t = setup();
    const wt = join(t.base, 'wt', 'feature');
    const sub = join(wt, 'sub');
    mkdirSync(sub, { recursive: true });
    const history = join(t.claude, 'projects', encodeProjectPath(sub));
    let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
    const sync = (extra: Partial<SyncOptions> = {}) =>
      syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude, ...extra });
    t.session('inner', [t.line(sub, 'subfoldernote about flags')], history);
    await sync();
    expect(find(t.db, 'subfoldernote')).toHaveLength(1);
    listed = `worktree ${t.project}${nl}`;
    await sync({ excludeSessions: ['inner'] });
    expect(find(t.db, 'subfoldernote')).toEqual([]);
  });

  it('keeps a session started in a subfolder of a retired worktree when its rules change, and reads none of its new text', async () => {
    const t = setup();
    const wt = join(t.base, 'wt', 'feature');
    const sub = join(wt, 'sub');
    mkdirSync(sub, { recursive: true });
    const history = join(t.claude, 'projects', encodeProjectPath(sub));
    let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
    const sync = (extra: Partial<SyncOptions> = {}) =>
      syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude, ...extra });
    const file = t.session('inner', [t.line(sub, 'subfoldernote about flags')], history);
    await sync();
    expect(find(t.db, 'subfoldernote')).toHaveLength(1);
    listed = `worktree ${t.project}${nl}`;
    await sync();
    await sync({ excludeSessions: ['someotherid'] });
    expect(find(t.db, 'subfoldernote')).toHaveLength(1);
    writeFileSync(
      file,
      [t.line(sub, 'subfoldernote about flags'), t.line(sub, 'subfoldernewtext from another project')].join(nl),
    );
    utimesSync(file, new Date(), new Date(Date.now() + 60_000));
    await sync();
    expect(find(t.db, 'subfoldernote')).toHaveLength(1);
    expect(find(t.db, 'subfoldernewtext')).toEqual([]);
  });

  it('keeps the project part of a session started in a project subfolder that also went into a worktree retired since', async () => {
    const t = setup();
    const wt = join(t.base, 'wt', 'feature');
    mkdirSync(wt, { recursive: true });
    const history = join(t.claude, 'projects', encodeProjectPath(join(t.project, 'src')));
    let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
    const sync = (extra: Partial<SyncOptions> = {}) =>
      syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude, ...extra });
    t.session(
      'mixed',
      [t.line(join(t.project, 'src'), 'projectsrcnote about flags'), t.line(wt, 'worktreepartnote')],
      history,
    );
    await sync();
    expect(find(t.db, 'projectsrcnote')).toHaveLength(1);
    listed = `worktree ${t.project}${nl}`;
    await sync();
    expect(find(t.db, 'projectsrcnote')).toHaveLength(1);
    await sync({ excludeSessions: ['someotherid'] });
    expect(find(t.db, 'projectsrcnote')).toHaveLength(1);
  });

  it('freezes a sibling folder named after a retired worktree instead of judging it against every root', async () => {
    const t = setup();
    const wt = join(t.base, 'example-feature');
    mkdirSync(wt, { recursive: true });
    const history = join(t.claude, 'projects', encodeProjectPath(wt));
    let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
    const sync = () => syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    const file = t.session('sib', [t.line(wt, 'siblingoldnote about flags')], history);
    await sync();
    listed = `worktree ${t.project}${nl}`;
    writeFileSync(
      file,
      [t.line(wt, 'siblingoldnote about flags'), t.line(t.project, 'siblingnewnote from another project')].join(nl),
    );
    utimesSync(file, new Date(), new Date(Date.now() + 60_000));
    await sync();
    expect(find(t.db, 'siblingoldnote')).toHaveLength(1);
    expect(find(t.db, 'siblingnewnote')).toEqual([]);
  });

  it('keeps the stored text of a subagent run of a retired worktree and reads none of its new text', async () => {
    const t = setup();
    const wt = join(t.base, 'wt', 'feature');
    mkdirSync(wt, { recursive: true });
    const history = join(t.claude, 'projects', encodeProjectPath(wt));
    let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
    const sync = () => syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    t.session('parent', [t.line(wt, 'parentnote about flags')], history);
    const subDir = join(history, 'parent', 'subagents');
    mkdirSync(subDir, { recursive: true });
    const sub = join(subDir, 'agent-1.jsonl');
    writeFileSync(sub, t.line(wt, 'subagentoldnote about flags'));
    await sync();
    expect(find(t.db, 'subagentoldnote')).toHaveLength(1);
    listed = `worktree ${t.project}${nl}`;
    writeFileSync(
      sub,
      [t.line(wt, 'subagentoldnote about flags'), t.line(wt, 'subagentnewnote from another project')].join('\n'),
    );
    utimesSync(sub, new Date(), new Date(Date.now() + 60_000));
    await sync();
    expect(find(t.db, 'subagentoldnote')).toHaveLength(1);
    expect(find(t.db, 'subagentnewnote')).toEqual([]);
  });

  it('still reads a changed session of a worktree that git lists', async () => {
    const t = setup();
    const wt = join(t.base, 'wt', 'feature');
    mkdirSync(wt, { recursive: true });
    const history = join(t.claude, 'projects', encodeProjectPath(wt));
    const git = fakeGit({
      files: () => filesUnder(t.project),
      worktrees: `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`,
    });
    const sync = () => syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    t.session('wt', [t.line(wt, 'firstlivenote about flags')], history);
    await sync();
    const p = t.session(
      'wt',
      [t.line(wt, 'firstlivenote about flags'), t.line(wt, 'secondlivenote added later')],
      history,
    );
    utimesSync(p, new Date(), new Date(Date.now() + 60_000));
    await sync();
    expect(find(t.db, 'secondlivenote')).toHaveLength(1);
  });

  it('keeps the indexed memory note of a retired worktree when another project reuses the folder and rewrites it', async () => {
    const t = setup();
    const wt = join(t.base, 'wt', 'feature');
    mkdirSync(wt, { recursive: true });
    const memory = join(t.claude, 'projects', encodeProjectPath(wt), 'memory');
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(memory, 'MEMORY.md'), 'originalmemorytext about flags\n');
    let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
    const sync = () => syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect((await sync()).memoryFiles).toBe(1);
    listed = `worktree ${t.project}${nl}`;
    writeFileSync(join(memory, 'MEMORY.md'), 'replacedmemorytext from another project with more words\n');
    utimesSync(join(memory, 'MEMORY.md'), new Date(), new Date(Date.now() + 60_000));
    const c = await sync();
    expect(c.memoryFiles).toBe(1);
    expect(find(t.db, 'originalmemorytext')).toHaveLength(1);
    expect(find(t.db, 'replacedmemorytext')).toEqual([]);
  });

  it('keeps the memory notes of a retired worktree it already had and takes no new one', async () => {
    const t = setup();
    const wt = join(t.base, 'wt', 'feature');
    mkdirSync(wt, { recursive: true });
    const memory = join(t.claude, 'projects', encodeProjectPath(wt), 'memory');
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(memory, 'old.md'), 'oldmemorynote about flags\n');
    let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
    await syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    listed = `worktree ${t.project}${nl}`;
    writeFileSync(join(memory, 'new.md'), 'newmemorynote about another repo\n');
    await syncProject({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(find(t.db, 'oldmemorynote')).toHaveLength(1);
    expect(find(t.db, 'newmemorynote')).toEqual([]);
  });

  it('leaves out memory notes from a history folder another path also writes to, and says so', async () => {
    const base = tempDir('twin-');
    const project = join(base, 'example-app');
    const twin = join(base, 'example_app'); // Claude Code files both under the same folder name
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'README.md'), '# Example app\n');
    const claude = join(base, 'claude');
    const dir = join(claude, 'projects', encodeProjectPath(project));
    mkdirSync(join(dir, 'memory'), { recursive: true });
    const rec = (cwd: string, text: string, n: number) =>
      JSON.stringify({
        type: 'user',
        cwd,
        timestamp: '2026-10-01T10:00:00Z',
        uuid: `u${n}`,
        message: { content: text },
      });
    writeFileSync(join(dir, 'own.jsonl'), rec(project, 'ownnote about the app', 1));
    writeFileSync(join(dir, 'twin.jsonl'), rec(twin, 'twinnote from client B', 2));
    writeFileSync(join(dir, 'memory', 'MEMORY.md'), 'TWINMEMORY: client B billing contact\n');
    const db = join(base, 'index.db');
    const c = await syncProject({ projectDir: project, dbPath: db, claudeDir: claude });
    expect(find(db, 'ownnote')).toHaveLength(1);
    expect(find(db, 'TWINMEMORY')).toEqual([]);
    expect(c.memoryFiles).toBe(0);
    expect(c.sharedHistoryWith).toEqual([twin]);
  });

  it('reports a session that started in a subfolder and later left the project', async () => {
    const t = setup();
    const scripts = join(t.project, 'scripts');
    t.session(
      'roam',
      [t.line(scripts, 'start in scripts'), t.line(join(t.base, 'shared-lib'), 'then elsewhere')],
      join(t.claude, 'projects', encodeProjectPath(scripts)),
    );
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(c.excludedSessions.map((e) => e.sessionId)).toEqual(['roam']);
  });

  it('says the history folder could not be read instead of claiming sessions were deleted', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'readablenote')]);
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    const bad = join(t.base, 'claude-bad');
    mkdirSync(bad);
    writeFileSync(join(bad, 'projects'), 'x'); // a file where the history folder should be
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: bad });
    expect(c.historyProblem).toMatch(/could not read/);
    expect(c.sessions).toMatchObject({ included: 1, keptFromDeleted: 0 });
  });

  it('keeps snippets from sessions Claude Code deleted, unless asked not to', async () => {
    const t = setup();
    const f = t.session('s1', [t.line(t.project, 'keptnote about deploys')]);
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    rmSync(f);
    const kept = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(kept.sessions).toMatchObject({ included: 0, keptFromDeleted: 1 });
    expect(find(t.db, 'keptnote')).toHaveLength(1);
    const dropped = await syncProject({
      projectDir: t.project,
      dbPath: t.db,
      claudeDir: t.claude,
      keepDeletedHistory: false,
    });
    expect(dropped.sessions.keptFromDeleted).toBe(0);
    expect(find(t.db, 'keptnote')).toEqual([]);
  });

  it('leaves indexed sessions alone while their history folder cannot be listed, and syncs them normally once it can', async () => {
    const t = setup();
    t.session('s1', [
      t.line(t.project, 'unlistednote about deploys'),
      JSON.stringify({
        type: 'assistant',
        cwd: t.project,
        timestamp: '2026-10-01T10:00:01Z',
        uuid: 'a1',
        message: { content: [{ type: 'text', text: 'Reply about deploys.' }] },
      }),
    ]);
    const fails: Record<string, string> = {};
    const o = {
      projectDir: t.project,
      dbPath: t.db,
      keepDeletedHistory: false,
      sources: [new ClaudeCodeSource(t.claude, failingFs(fails))],
    };
    await syncProject(o);
    expect(find(t.db, 'unlistednote')).toHaveLength(1);
    fails[t.dir] = 'EACCES';
    const c = await syncProject(o);
    expect(c.sessions.included).toBe(1);
    expect(find(t.db, 'unlistednote')).toHaveLength(1);
    const s = new Store(t.db);
    try {
      expect(s.files.all('session').map((r) => r.present)).toEqual([true]);
      expect(s.history.exchangesOfSource(join(t.dir, 's1.jsonl'))).toHaveLength(1);
    } finally {
      s.close();
    }
    delete fails[t.dir];
    t.session('s2', [t.line(t.project, 'secondnote about queues')]);
    await syncProject(o);
    expect(find(t.db, 'secondnote')).toHaveLength(1);
    expect(find(t.db, 'unlistednote')).toHaveLength(1);
  });

  it('still removes a session the user excluded while its history folder cannot be listed', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'excludedwhileheld note')]);
    const fails: Record<string, string> = {};
    const o = { projectDir: t.project, dbPath: t.db, sources: [new ClaudeCodeSource(t.claude, failingFs(fails))] };
    await syncProject(o);
    expect(find(t.db, 'excludedwhileheld')).toHaveLength(1);
    fails[t.dir] = 'EACCES';
    await syncProject({ ...o, excludeSessions: ['s1'] });
    expect(find(t.db, 'excludedwhileheld')).toEqual([]);
  });

  it('applies today’s rules to the stored snippets of a held session, but not its stamps, until the folder reads again', async () => {
    const t = setup();
    const path = t.session('s1', [t.line(t.project, 'We deploy with shipit')]);
    const fails: Record<string, string> = {};
    const o = { projectDir: t.project, dbPath: t.db, sources: [new ClaudeCodeSource(t.claude, failingFs(fails))] };
    await syncProject(o);
    const s = new Store(t.db);
    let oldSig: string;
    try {
      oldSig = JSON.stringify(['older rules']);
      s.meta.set('classification', oldSig);
      s.meta.set('index-version', 'older parser');
      s.docs.replaceSource(path, [
        { kind: 'message', source: path, locator: 's1#a', ts: 0, text: 'User: ancientsnippet' },
        { kind: 'thinking' as DocKind, source: path, locator: 's1#b', ts: 0, text: 'brooding-thoughts' },
      ]);
    } finally {
      s.close();
    }
    fails[t.dir] = 'EACCES';
    await syncProject(o);
    expect(find(t.db, 'brooding-thoughts')).toEqual([]);
    expect(find(t.db, 'ancientsnippet')).toHaveLength(1);
    const held = new Store(t.db);
    try {
      expect(held.files.all('session').map((r) => r.present)).toEqual([true]);
      expect(held.meta.get('classification')).toBe(oldSig);
      expect(held.meta.get('index-version')).toBe('older parser');
    } finally {
      held.close();
    }
    delete fails[t.dir];
    await syncProject(o);
    expect(find(t.db, 'ancientsnippet')).toEqual([]);
    expect(find(t.db, 'shipit')).toHaveLength(1);
  });

  it('prunes a deleted memory note when only a subagents folder could not be listed', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'some session text')]);
    mkdirSync(join(t.dir, 's1', 'subagents'), { recursive: true });
    const memory = join(t.dir, 'memory');
    mkdirSync(memory);
    writeFileSync(join(memory, 'note.md'), 'prunablememo about deploys');
    const fails: Record<string, string> = {};
    const o = { projectDir: t.project, dbPath: t.db, sources: [new ClaudeCodeSource(t.claude, failingFs(fails))] };
    await syncProject(o);
    expect(find(t.db, 'prunablememo')).toHaveLength(1);
    rmSync(join(memory, 'note.md'));
    fails[join(t.dir, 's1', 'subagents')] = 'EPERM';
    await syncProject(o);
    expect(find(t.db, 'prunablememo')).toEqual([]);
  });

  it('keeps a stored memory note and indexes a new one when only a subagents folder could not be listed', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'some session text')]);
    mkdirSync(join(t.dir, 's1', 'subagents'), { recursive: true });
    const memory = join(t.dir, 'memory');
    mkdirSync(memory);
    writeFileSync(join(memory, 'kept.md'), 'livememo about deploys');
    const fails: Record<string, string> = {};
    const o = { projectDir: t.project, dbPath: t.db, sources: [new ClaudeCodeSource(t.claude, failingFs(fails))] };
    await syncProject(o);
    expect(find(t.db, 'livememo')).toHaveLength(1);
    writeFileSync(join(memory, 'added.md'), 'newmemo about queues');
    fails[join(t.dir, 's1', 'subagents')] = 'EPERM';
    const c = await syncProject(o);
    expect(c.memoryFiles).toBe(2);
    expect(find(t.db, 'livememo')).toHaveLength(1);
    expect(find(t.db, 'newmemo')).toHaveLength(1);
  });

  it('keeps memory notes in a retired-worktree folder when one subfolder cannot be listed', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'some session text')]);
    mkdirSync(join(t.dir, 's1', 'subagents'), { recursive: true });
    const wt = join(t.base, 'wt', 'feature');
    mkdirSync(wt, { recursive: true });
    const wtMemory = join(t.claude, 'projects', encodeProjectPath(wt), 'memory');
    mkdirSync(wtMemory, { recursive: true });
    writeFileSync(join(wtMemory, 'wt.md'), 'retiredwtmemo about deploys\n');
    let listed = `worktree ${t.project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => filesUnder(t.project), worktrees: () => listed });
    const fails: Record<string, string> = {};
    const o = {
      git,
      projectDir: t.project,
      dbPath: t.db,
      sources: [new ClaudeCodeSource(t.claude, failingFs(fails))],
    };
    expect((await syncProject(o)).memoryFiles).toBe(1);
    expect(find(t.db, 'retiredwtmemo')).toHaveLength(1);
    listed = `worktree ${t.project}${nl}`;
    fails[join(t.dir, 's1', 'subagents')] = 'EPERM';
    const c = await syncProject(o);
    expect(c.memoryFiles).toBe(1);
    expect(find(t.db, 'retiredwtmemo')).toHaveLength(1);
  });

  it('drops a session the user excludes while parsing it throws', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'excludeonthrow note')]);
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(find(t.db, 'excludeonthrow')).toHaveLength(1);
    class ThrowParse extends ClaudeCodeSource {
      override async parse(): Promise<never> {
        throw Object.assign(new Error('database disk image is malformed'), { code: 'EIO' });
      }
    }
    await syncProject({
      projectDir: t.project,
      dbPath: t.db,
      sources: [new ThrowParse(t.claude)],
      excludeSessions: ['s1'],
    });
    expect(find(t.db, 'excludeonthrow')).toEqual([]);
    const row = new Store(t.db);
    try {
      const info = JSON.parse(row.files.all('session')[0]?.info ?? '{}') as { reason?: string };
      expect(info.reason).toBe('excluded-by-user');
    } finally {
      row.close();
    }
  });

  it('records the failing file when a parse throws and parses only that file again on the next sync', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'retryme note')]);
    t.session('s2', [t.line(t.project, 'healthy note')]);
    const cursor = join(t.base, 'cursor-empty');
    mkdirSync(cursor, { recursive: true });
    const sources = [new ClaudeCodeSource(t.claude), new CursorSource(cursor)];
    await syncProject({ projectDir: t.project, dbPath: t.db, sources });
    const previous = join(t.base, 'old-place');
    mkdirSync(previous);
    class ThrowOneParse extends ClaudeCodeSource {
      override async parse(...args: Parameters<ClaudeCodeSource['parse']>): ReturnType<ClaudeCodeSource['parse']> {
        if (args[0].sessionId === 's1') {
          throw Object.assign(new Error('database disk image is malformed'), { code: 'EIO' });
        }
        return super.parse(...args);
      }
    }
    await syncProject({
      projectDir: t.project,
      dbPath: t.db,
      previousLocations: [previous],
      sources: [new ThrowOneParse(t.claude), new CursorSource(cursor)],
    });
    expect(find(t.db, 'retryme')).toHaveLength(1);
    const meta = (() => {
      const store = new Store(t.db);
      try {
        return {
          incomplete: JSON.parse(store.meta.get('history-incomplete') ?? 'null') as unknown,
          retryFiles: JSON.parse(store.meta.get('history-retry-files') ?? '[]') as string[],
        };
      } finally {
        store.close();
      }
    })();
    expect(meta.incomplete).toEqual([]);
    expect(meta.retryFiles).toEqual([join(t.dir, 's1.jsonl')]);
    const retried: string[] = [];
    class CountParse extends ClaudeCodeSource {
      override async parse(...args: Parameters<ClaudeCodeSource['parse']>): ReturnType<ClaudeCodeSource['parse']> {
        retried.push(args[0].sessionId);
        return super.parse(...args);
      }
    }
    await syncProject({
      projectDir: t.project,
      dbPath: t.db,
      previousLocations: [previous],
      sources: [new CountParse(t.claude), new CursorSource(cursor)],
    });
    expect(retried).toEqual(['s1']);
    const after = new Store(t.db);
    try {
      expect(JSON.parse(after.meta.get('history-incomplete') ?? 'null')).toEqual([]);
      expect(JSON.parse(after.meta.get('history-retry-files') ?? 'null')).toEqual([]);
    } finally {
      after.close();
    }
  });

  it('warns without the error text or any path when a chat cannot be parsed', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'warnme note')]);
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    t.session('s1', [t.line(t.project, 'warnme note changed')]);
    let hits = 0;
    class ThrowParse extends ClaudeCodeSource {
      override async parse(): Promise<never> {
        hits += 1;
        throw Object.assign(
          new Error('C:\\Users\\someone\\AppData\\Claude\\projects\\s1.jsonl: database disk image is malformed'),
          { code: 'EIO' },
        );
      }
    }
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (msg?: unknown) => {
      warnings.push(String(msg));
    };
    try {
      await syncProject({ projectDir: t.project, dbPath: t.db, sources: [new ThrowParse(t.claude)] });
    } finally {
      console.warn = origWarn;
    }
    const reported = warnings.join('\n');
    expect(hits).toBeGreaterThan(0);
    expect(warnings.length).toBeGreaterThan(0);
    expect(reported).not.toContain('malformed');
    expect(reported).not.toContain('someone');
    expect(reported).not.toContain('s1.jsonl');
    expect(reported).not.toContain(t.claude);
    expect(reported).not.toMatch(/[\\/]/);
    expect(reported).toContain('EIO');
  });

  it('counts a chat that could not be parsed and shows that count', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'unreadchat note')]);
    class ThrowParse extends ClaudeCodeSource {
      override async parse(): Promise<never> {
        throw Object.assign(new Error('database disk image is malformed'), { code: 'EIO' });
      }
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let c: Awaited<ReturnType<typeof syncProject>>;
    try {
      c = await syncProject({ projectDir: t.project, dbPath: t.db, sources: [new ThrowParse(t.claude)] });
    } finally {
      warn.mockRestore();
    }
    const counted = c as Coverage & { unreadableChats?: number };
    expect(counted.unreadableChats).toBe(1);
    expect(c.historyProblem).toBeUndefined();
    const summary = coverageSummary(c) as { unreadableChats?: number; problems: string[] };
    expect(summary.unreadableChats).toBe(1);
    expect(summary.problems.join('\n')).toMatch(/\b1\b/);
    expect(formatCoverage(c)).toMatch(/chat/i);
  });

  it('completes sync without failing when a Claude Code parse throws, holds stored docs and retries only that file', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'claude stored first')]);
    t.session('s2', [t.line(t.project, 'claude healthy sibling')]);
    const git = fakeGit({ files: () => filesUnder(t.project) });
    await syncWithGit({ git, projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    t.session('s1', [t.line(t.project, 'claude stored second')]);
    class ThrowOneParse extends ClaudeCodeSource {
      override async parse(...args: Parameters<ClaudeCodeSource['parse']>): ReturnType<ClaudeCodeSource['parse']> {
        if (args[0].sessionId === 's1') throw Object.assign(new Error('disk error'), { code: 'EIO' });
        return super.parse(...args);
      }
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let pruned: boolean | undefined;
    let c: Coverage;
    try {
      c = await syncIndex({
        git,
        projectDir: t.project,
        dbPath: t.db,
        sources: [new ThrowOneParse(t.claude)],
        afterHistory: async (_store, opts) => {
          pruned = opts.prune;
        },
      });
    } finally {
      warn.mockRestore();
    }
    expect(c.unreadableChats).toBe(1);
    expect(pruned).toBe(true);
    expect(find(t.db, 'stored')).toHaveLength(1);
    expect(find(t.db, 'healthy sibling')).toHaveLength(1);
    const store = new Store(t.db);
    try {
      expect(JSON.parse(store.meta.get('history-retry-files') ?? '[]')).toEqual([join(t.dir, 's1.jsonl')]);
    } finally {
      store.close();
    }
  });

  it('prunes when a Claude Code subfolder cannot be listed, and blocks pruning only on a source-level readProblem', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'claude subfolder prune')]);
    mkdirSync(join(t.dir, 's1', 'subagents'), { recursive: true });
    const git = fakeGit({ files: () => filesUnder(t.project) });
    const fails: Record<string, string> = {};
    let pruneOnSubfolder: boolean | undefined;
    let pruneOnSourceReadProblem: boolean | undefined;
    const src = new ClaudeCodeSource(t.claude, failingFs(fails));
    await syncIndex({ git, projectDir: t.project, dbPath: t.db, sources: [src] });
    fails[join(t.dir, 's1', 'subagents')] = 'EPERM';
    await syncIndex({
      git,
      projectDir: t.project,
      dbPath: t.db,
      sources: [src],
      afterHistory: async (_store, opts) => {
        pruneOnSubfolder = opts.prune;
      },
    });
    expect(pruneOnSubfolder).toBe(true);
    delete fails[join(t.dir, 's1', 'subagents')];
    fails[join(t.claude, 'projects')] = 'EACCES';
    await syncIndex({
      git,
      projectDir: t.project,
      dbPath: t.db,
      sources: [src],
      afterHistory: async (_store, opts) => {
        pruneOnSourceReadProblem = opts.prune;
      },
    });
    expect(pruneOnSourceReadProblem).toBe(false);
  });

  it('keeps and counts memory notes when the whole history source cannot be read', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'some session text')]);
    const memory = join(t.dir, 'memory');
    mkdirSync(memory);
    writeFileSync(join(memory, 'note.md'), 'heldsource memo about deploys');
    const fails: Record<string, string> = {};
    const o = { projectDir: t.project, dbPath: t.db, sources: [new ClaudeCodeSource(t.claude, failingFs(fails))] };
    await syncProject(o);
    expect(find(t.db, 'heldsource')).toHaveLength(1);
    rmSync(join(memory, 'note.md'));
    fails[join(t.claude, 'projects')] = 'EACCES';
    const c = await syncProject(o);
    expect(find(t.db, 'heldsource')).toHaveLength(1);
    expect(c.memoryFiles).toBe(1);
  });

  it('keeps a memory note while the project history folder that holds it could not be listed', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'some session text')]);
    const memory = join(t.dir, 'memory');
    mkdirSync(memory);
    writeFileSync(join(memory, 'note.md'), 'heldmemo about deploys');
    const fails: Record<string, string> = {};
    const o = { projectDir: t.project, dbPath: t.db, sources: [new ClaudeCodeSource(t.claude, failingFs(fails))] };
    await syncProject(o);
    rmSync(join(memory, 'note.md'));
    fails[t.dir] = 'EACCES';
    await syncProject(o);
    expect(find(t.db, 'heldmemo')).toHaveLength(1);
    delete fails[t.dir];
    await syncProject(o);
    expect(find(t.db, 'heldmemo')).toEqual([]);
  });

  it('still removes a session the user excluded while the whole history source cannot be read', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'excludedwholesource note')]);
    const fails: Record<string, string> = {};
    const o = {
      projectDir: t.project,
      dbPath: t.db,
      keepDeletedHistory: false,
      sources: [new ClaudeCodeSource(t.claude, failingFs(fails))],
    };
    await syncProject(o);
    fails[join(t.claude, 'projects')] = 'EACCES';
    const c = await syncProject({ ...o, excludeSessions: ['s1'] });
    expect(c.historyProblem).toMatch(/could not read/);
    expect(find(t.db, 'excludedwholesource')).toEqual([]);
  });

  it('keeps a session whose whole history source cannot be read, even when deleted history is not kept', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'unreadablesource note')]);
    const fails: Record<string, string> = {};
    const o = {
      projectDir: t.project,
      dbPath: t.db,
      keepDeletedHistory: false,
      sources: [new ClaudeCodeSource(t.claude, failingFs(fails))],
    };
    await syncProject(o);
    fails[join(t.claude, 'projects')] = 'EACCES';
    await syncProject(o);
    expect(find(t.db, 'unreadablesource')).toHaveLength(1);
    const st = new Store(t.db);
    try {
      expect(st.files.all('session').map((r) => r.present)).toEqual([true]);
    } finally {
      st.close();
    }
  });

  it('completes a sync when a session file is removed between listing and reading its size', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'staysnote')]);
    const gone = t.session('s2', [t.line(t.project, 'vanishednote')]);
    const c = await syncProject({
      projectDir: t.project,
      dbPath: t.db,
      sources: [new ClaudeCodeSource(t.claude, failingFs({ [gone]: 'ENOENT' }))],
    });
    expect(c.sessions.included).toBe(1);
    expect(find(t.db, 'staysnote')).toHaveLength(1);
    expect(find(t.db, 'vanishednote')).toEqual([]);
  });

  it('mirrors repo edits and deletions on re-sync without duplicating', async () => {
    const t = setup();
    writeFileSync(join(t.project, 'src', 'extra.ts'), 'export function extraHelper() {}');
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(find(t.db, 'extraHelper')).toHaveLength(1);
    writeFileSync(join(t.project, 'src', 'queue.ts'), 'export function claimBatch() {}\n');
    utimesSync(join(t.project, 'src', 'queue.ts'), new Date(), new Date(Date.now() + 5000));
    rmSync(join(t.project, 'src', 'extra.ts'));
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(find(t.db, 'claimJobs')).toEqual([]);
    expect(find(t.db, 'claimBatch')).toHaveLength(1);
    expect(find(t.db, 'extraHelper')).toEqual([]);
  });

  it('never stores secrets from files or sessions', async () => {
    const t = setup();
    const key = ['sk-', 'proj-', 'Sync7Key'.repeat(5)].join('');
    writeFileSync(join(t.project, 'config.json'), JSON.stringify({ apiKey: key }));
    writeFileSync(join(t.project, '.env'), `TOKEN=${key}\n`);
    t.session('s1', [t.line(t.project, `export OPENAI_API_KEY=${key}`)]);
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(c.repo.skipped['secret-file']).toBe(1);
    const s = new Store(t.db);
    try {
      expect([...s.docs.allTexts()].some((d) => d.text.includes(key))).toBe(false);
    } finally {
      s.close();
    }
  });

  it('redacts a private key whole even when it crosses a 60-line window', async () => {
    const t = setup();
    const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let x = 5;
    const body = Array.from({ length: 22 }, () =>
      Array.from({ length: 64 }, () => abc[((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 24) & 63]).join(''),
    );
    // BEGIN on line 40, END on line 63: only two body lines fall into the second window.
    const lines = [
      ...Array.from({ length: 39 }, (_, i) => `const a${i} = ${i};`),
      ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join(''),
      ...body,
      ['-----END ', 'RSA PRIVATE KEY-----'].join(''),
      ...Array.from({ length: 7 }, (_, i) => `const b${i} = ${i};`),
    ];
    writeFileSync(join(t.project, 'src', 'fixture.ts'), lines.join('\n'));
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    const s = new Store(t.db);
    try {
      const all = [...s.docs.allTexts()].map((d) => d.text).join('\n');
      for (const line of body) expect(all).not.toContain(line);
      expect(all).toContain('const b6 = 6;');
    } finally {
      s.close();
    }
  });

  it('redacts a private key whole in a memory note longer than one chunk', async () => {
    const t = setup();
    const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let x = 9;
    const body = Array.from({ length: 22 }, () =>
      Array.from({ length: 64 }, () => abc[((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 24) & 63]).join(''),
    );
    // One paragraph of ~1,900 characters, then the key in the next: the chunk boundary falls inside the key.
    const note = [
      'Notes '.repeat(310),
      ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join(''),
      ...body,
      ['-----END ', 'RSA PRIVATE KEY-----'].join(''),
    ].join('\n');
    mkdirSync(join(t.dir, 'memory'), { recursive: true });
    writeFileSync(join(t.dir, 'memory', 'MEMORY.md'), note);
    t.session('s1', [t.line(t.project, 'We deploy with shipit')]);
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    const s = new Store(t.db);
    try {
      const all = [...s.docs.allTexts()].map((d) => d.text).join('\n');
      expect(all).toContain('Memory note MEMORY.md');
      for (const line of body) expect(all).not.toContain(line);
    } finally {
      s.close();
    }
  });

  it('re-reads repo files and memory notes once when the index rules change', async () => {
    const t = setup();
    mkdirSync(join(t.dir, 'memory'), { recursive: true });
    writeFileSync(join(t.dir, 'memory', 'MEMORY.md'), 'Deploys go out on Tuesdays.\n');
    t.session('s1', [t.line(t.project, 'We deploy with shipit')]);
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    const queue = join(t.project, 'src', 'queue.ts');
    const memory = join(t.dir, 'memory', 'MEMORY.md');
    const s = new Store(t.db);
    try {
      // What an index built under older rules holds: text the current rules would not store.
      s.meta.set('index-version', '2');
      s.docs.replaceSource(queue, [
        { kind: 'code', source: queue, locator: 'L1', ts: 0, text: 'STALE-CODE from older rules' },
      ]);
      s.docs.replaceSource(memory, [
        { kind: 'memory', source: memory, locator: 'MEMORY.md', ts: 0, text: 'STALE-MEMORY from older rules' },
      ]);
    } finally {
      s.close();
    }
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    const all = find(t.db, 'stale code memory older rules claimJobs tuesdays').join('\n');
    expect(all).not.toContain('STALE-');
    expect(all).toContain('claimJobs');
    expect(all).toContain('Deploys go out on Tuesdays.');
  });

  it('keeps the indexed code and says why when git cannot read the repo', async () => {
    const t = setup();
    mkdirSync(join(t.project, '.git')); // a repo, as far as the folder walk can tell
    await syncProject({
      projectDir: t.project,
      dbPath: t.db,
      claudeDir: t.claude,
      git: fakeGit({ files: ['README.md', 'src/queue.ts'] }),
    });
    // Then git cannot be run at all: a runner that fails every call.
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude, git: fakeGit() });
    expect(c.repo.problem).toMatch(/git could not read/);
    expect(find(t.db, 'claimJobs')).toHaveLength(1);
  });

  it('drops a session the user excludes', async () => {
    const t = setup();
    t.session('s1', [t.line(t.project, 'excludednote')]);
    await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude, excludeSessions: ['s1'] });
    expect(c.excludedSessions).toMatchObject([{ sessionId: 's1', reason: 'excluded-by-user' }]);
    expect(find(t.db, 'excludednote')).toEqual([]);
  });

  describe('skip examples and policy changes', () => {
    const gitInit = (project: string) => execFileSync('git', ['-C', project, 'init', '-q']);
    const GEN = '// Code generated by protoc-gen-go. DO NOT EDIT.\npackage schema\nfunc PolicyMarker() {}\n';
    // The sync starts no git unless the test gives a runner: a listing of the folder, or the real git.
    const run = (t: ReturnType<typeof setup>, excludeGlobs?: string[], git: GitRunner = fakeGit()) =>
      syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude, excludeGlobs, git });

    it('keeps at most three sorted relative example paths per reason, and none for secrets', async () => {
      const t = setup();
      for (const n of ['e', 'b', 'd', 'a', 'c']) {
        mkdirSync(join(t.project, 'node_modules', n), { recursive: true });
        writeFileSync(join(t.project, 'node_modules', n, 'index.js'), 'x');
      }
      writeFileSync(join(t.project, '.env.production'), 'A=1');
      writeFileSync(join(t.project, 'id_rsa_work'), 'k');
      const c = await run(t, undefined, fakeGitOver(t.project)); // a listing that holds node_modules, as git does without an ignore rule
      expect(c.repo.skipped.dependency).toBe(5);
      expect(c.repo.skippedExamples?.dependency).toEqual([
        'node_modules/a/index.js',
        'node_modules/b/index.js',
        'node_modules/c/index.js',
      ]);
      expect(c.repo.skipped['secret-file']).toBe(2);
      expect(c.repo.skippedExamples?.['secret-file']).toBeUndefined();
      expect(c.repo.skippedExamples?.['secret-path']).toBeUndefined();
      const all = Object.values(c.repo.skippedExamples ?? {}).flat();
      expect(all.every((p) => !/^[a-z]:|^[\\/]/i.test(p))).toBe(true);
      expect(all.join()).not.toMatch(/env|id_rsa/);
    });

    it('names content skips as examples, also when they are counted from cached rows', async () => {
      const t = setup();
      writeFileSync(join(t.project, 'src', 'schema.pb.go'), GEN);
      expect((await run(t)).repo.skippedExamples?.generated).toEqual(['src/schema.pb.go']);
      expect((await run(t)).repo.skippedExamples?.generated).toEqual(['src/schema.pb.go']);
    });

    it('indexes a cached generated skip once a ! glob re-includes it, and skips it again when the glob goes', async () => {
      const t = setup();
      const listed = fakeGitOver(t.project);
      writeFileSync(join(t.project, 'src', 'schema.pb.go'), GEN);
      mkdirSync(join(t.project, 'dist'));
      writeFileSync(join(t.project, 'dist', 'x.min.js'), 'function MinMarker(){}'.padEnd(6000, ';'));
      expect((await run(t, undefined, listed)).repo.skipped.generated).toBe(1);
      expect(find(t.db, 'PolicyMarker')).toEqual([]);
      const on = await run(t, ['!src/schema.pb.go', '!dist/**'], listed);
      expect(on.repo.skipped.generated).toBeUndefined();
      expect(find(t.db, 'PolicyMarker').join()).toContain('PolicyMarker');
      expect(find(t.db, 'MinMarker').join()).toContain('MinMarker');
      const off = await run(t, undefined, listed);
      expect(off.repo.skipped.generated).toBe(1);
      expect(find(t.db, 'PolicyMarker')).toEqual([]);
      expect(find(t.db, 'MinMarker')).toEqual([]);
    });

    it(
      're-evaluates cached skips when .gitattributes gains or loses -linguist-generated, keeping history',
      async () => {
        const t = setup();
        gitInit(t.project);
        t.session('s1', [t.line(t.project, 'We deploy with shipit')]);
        writeFileSync(join(t.project, 'src', 'schema.pb.go'), GEN);
        // About what git reads from .gitattributes: the real git.
        expect((await run(t, undefined, runGit)).repo.skipped.generated).toBe(1);
        writeFileSync(join(t.project, '.gitattributes'), 'src/schema.pb.go -linguist-generated\n');
        expect((await run(t, undefined, runGit)).repo.skipped.generated).toBeUndefined();
        expect(find(t.db, 'PolicyMarker').join()).toContain('PolicyMarker');
        writeFileSync(join(t.project, '.gitattributes'), '# nothing\n');
        expect((await run(t, undefined, runGit)).repo.skipped.generated).toBe(1);
        expect(find(t.db, 'PolicyMarker')).toEqual([]);
        expect(find(t.db, 'shipit').join()).toContain('shipit');
      },
      REAL_GIT_LIMIT,
    );

    it('still skips unchanged files when the policy inputs did not change', async () => {
      const t = setup();
      await run(t, ['private']);
      const queue = join(t.project, 'src', 'queue.ts');
      const s = new Store(t.db);
      try {
        s.docs.deleteSource(queue); // a re-read would bring this back
      } finally {
        s.close();
      }
      await run(t, ['private']);
      expect(find(t.db, 'claimJobs')).toEqual([]);
      await run(t, ['private', 'other']); // the policy changed: every file is looked at again
      expect(find(t.db, 'claimJobs')).toHaveLength(1);
    });
  });

  it('finishes a refresh when one transcript line has a field of the wrong type, and indexes every other session', async () => {
    const t = setup();
    const bad = JSON.stringify({
      type: 'user',
      cwd: t.project,
      timestamp: '2026-10-01T10:00:00Z',
      uuid: 'bad1',
      message: { content: [{ type: 'text', text: 7 }, null] },
    });
    t.session('s1', [t.line(t.project, 'beforebad note'), bad, t.line(t.project, 'afterbad note')]);
    t.session('s2', [t.line(t.project, 'othersession note')]);
    const c = await syncProject({ projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    expect(c.sessions.included).toBe(2);
    expect(find(t.db, 'beforebad')).toHaveLength(1);
    expect(find(t.db, 'afterbad')).toHaveLength(1);
    expect(find(t.db, 'othersession')).toHaveLength(1);
  });
});
