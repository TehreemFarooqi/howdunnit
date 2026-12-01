import { tempDir } from '../../../helpers/temp';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitCommitFiles, gitCommits } from '../../../../src/main/brain/index/git';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { commitsTouching } from '../../../helpers/commits-touching';
import { rawSql } from '../../../helpers/raw-sql';
import { fakeGit, filesUnder } from '../../../helpers/fake-git';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
    stdio: 'pipe',
  }).toString();

describe('commit file lists', { timeout: REAL_GIT_LIMIT }, () => {
  let root = '';
  const shas: string[] = [];
  beforeAll(() => {
    root = tempDir('cf-');
    git(root, 'init', '-q');
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'app'));
    const commit = (files: Record<string, string>, msg: string): void => {
      for (const [f, c] of Object.entries(files)) writeFileSync(join(root, f), c);
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', msg);
      shas.push(git(root, 'rev-parse', 'HEAD').trim());
    };
    commit({ 'src/a.ts': 'a1', 'app/x.ts': 'x' }, 'add a');
    commit({ 'src/b.ts': 'b1' }, 'add b');
    commit({ 'src/a.ts': 'a2', 'src/b.ts': 'b2' }, 'touch both');
  });

  it('lists the paths each commit changed, newest first', async () => {
    const out = await gitCommitFiles(root);
    expect(out.map((c) => c.sha)).toEqual([...shas].reverse());
    expect(out[0].paths.sort()).toEqual(['src/a.ts', 'src/b.ts']);
    expect(out[1].paths).toEqual(['src/b.ts']);
    expect(out[2].paths.sort()).toEqual(['app/x.ts', 'src/a.ts']);
  });

  it('is relative to a project subfolder and drops paths outside it', async () => {
    const out = await gitCommitFiles(join(root, 'src'));
    expect(out.map((c) => c.sha)).toEqual([...shas].reverse());
    expect(out[0].paths.sort()).toEqual(['a.ts', 'b.ts']);
    expect(out[2].paths).toEqual(['a.ts']);
  });

  it('gives [] outside a git repo', async () => {
    expect(await gitCommitFiles(tempDir('nogit-'))).toEqual([]);
  });

  it('asks git for --no-renames', async () => {
    const calls: string[][] = [];
    await gitCommitFiles(root, 500, async (_file, args) => {
      calls.push(args);
      return { stdout: '' };
    });
    expect(calls.some((a) => a.includes('--no-renames') && a.includes('--name-only'))).toBe(true);
  });

  it("commitsTouching finds a file's commits newest first, with subjects", async () => {
    const store = new Store(':memory:');
    store.docs.replaceSource('git', await gitCommits(root));
    store.docs.replaceCommitFiles(
      (await gitCommitFiles(root)).flatMap((c) => c.paths.map((path) => ({ sha: c.sha, path }))),
    );
    const hits = commitsTouching(store, 'src/a.ts', 20);
    expect(hits.map((h) => h.sha)).toEqual([shas[2], shas[0]]);
    expect(hits.map((h) => h.subject)).toEqual(['touch both', 'add a']);
    expect(hits[0].ts).toBeGreaterThan(0);
    expect(commitsTouching(store, 'src/a.ts', 1)).toHaveLength(1);
    expect(commitsTouching(store, 'nope.ts', 5)).toEqual([]);
  });

  it('replaces the file lists together with the git source', async () => {
    const store = new Store(':memory:');
    store.docs.replaceSource('git', await gitCommits(root), [{ sha: shas[0], path: 'src/a.ts' }]);
    expect(commitsTouching(store, 'src/a.ts', 5)).toHaveLength(1);
    store.docs.replaceSource('git', await gitCommits(root), []);
    expect(commitsTouching(store, 'src/a.ts', 5)).toEqual([]);
  });

  it('keeps newest-first order for commits that share one timestamp', async () => {
    const r = tempDir('cf-same-');
    git(r, 'init', '-q', '-b', 'main');
    // One `git fast-import` writes all six commits with one committer line each (the same second), where a git process per step is slow under a parallel run.
    const stamp = '1767268800 +0000';
    const stream = Array.from({ length: 6 }, (_, i) => {
      const subject = `c${i}`;
      const body = `v${i}`;
      return `commit refs/heads/main
committer t <t@example.com> ${stamp}
data ${subject.length}
${subject}
M 100644 inline f.ts
data ${body.length}
${body}
`;
    }).join('');
    execFileSync('git', ['-C', r, 'fast-import', '--quiet'], { input: stream, stdio: ['pipe', 'pipe', 'pipe'] });
    // Oldest first, read once.
    const made = git(r, 'rev-list', '--reverse', 'HEAD').trim().split(/\s+/);
    expect(made).toHaveLength(6);
    expect(new Set(git(r, 'log', '--format=%ct').trim().split(/\s+/))).toEqual(new Set(['1767268800']));
    const store = new Store(':memory:');
    store.docs.replaceSource('git', await gitCommits(r));
    store.docs.replaceCommitFiles(
      (await gitCommitFiles(r)).flatMap((c) => c.paths.map((path) => ({ sha: c.sha, path }))),
    );
    expect(commitsTouching(store, 'f.ts', 20).map((h) => h.sha)).toEqual([...made].reverse());
  });

  it('keeps file names with leading or trailing spaces intact', async () => {
    // The runner answers every git call now, the folder's place in the repo included: the top, so the log's paths are kept whole.
    const out = await gitCommitFiles(root, 500, async (_file, args) => ({
      stdout: args.includes('rev-parse') ? '\n' : '\x1eabc\n\n lead.ts\ntrail.ts \r\n',
    }));
    expect(out).toEqual([{ sha: 'abc', paths: [' lead.ts', 'trail.ts '] }]);
  });
});

describe('commit file lists leave out secrets and excluded paths', () => {
  it('a sync stores no .env, secret-folder or user-excluded path in commit_files, so file_history cannot name them', async () => {
    const r = tempDir('cf-secret-');
    const home = tempDir('cf-secret-home-');
    mkdirSync(join(r, 'src'));
    mkdirSync(join(r, 'private'));
    mkdirSync(join(r, '.aws'));
    writeFileSync(join(r, 'src/a.ts'), 'export const a = 1;');
    writeFileSync(join(r, '.env'), 'PORT=1');
    writeFileSync(join(r, 'private/p.ts'), 'export const p = 1;');
    writeFileSync(join(r, '.aws/config'), 'x');
    // About what the app stores from what git reports, so git is a stub that reports one commit touching all four paths.
    const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const nl = String.fromCharCode(10);
    const git = fakeGit({
      files: () => filesUnder(r),
      commitLog: `${sha}\x1f2026-10-01T10:00:00+00:00\x1ffirst\x1f\x1e`,
      fileLog: `\x1e${sha} ${nl}src/a.ts${nl}.env${nl}private/p.ts${nl}.aws/config${nl}`,
    });
    const dbPath = join(home, 'idx.db');
    await syncProject({ git, projectDir: r, dbPath, claudeDir: join(home, 'claude'), excludeGlobs: ['private'] });
    const store = new Store(dbPath);
    try {
      expect(commitsTouching(store, 'src/a.ts', 5)).toHaveLength(1);
      expect(commitsTouching(store, '.env', 5)).toEqual([]);
      expect(commitsTouching(store, 'private/p.ts', 5)).toEqual([]);
      expect(commitsTouching(store, '.aws/config', 5)).toEqual([]);
      const rows = rawSql(store, 'SELECT path FROM commit_files ORDER BY path').all() as Array<{ path: string }>;
      expect(rows.map((x) => x.path)).toEqual(['src/a.ts']);
    } finally {
      store.close();
    }
  });
});
