import { tempDir } from '../../../helpers/temp';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { gitCommitFiles, gitCommits } from '../../../../src/main/brain/index/git';
import { encodeProjectPath } from '../../../../src/main/brain/index/paths';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { OFF_BRANCH_NOTE } from '../../../../src/main/brain/index/commit-branch';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';

// Commits from every local branch, labelled. Temporary repositories only; nothing is fetched.

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args],
    { stdio: 'pipe' },
  )
    .toString()
    .trim();

function repo(): string {
  const dir = tempDir('branches-');
  git(dir, 'init', '-q', '-b', 'main');
  return dir;
}
let counter = 0;
function commit(dir: string, file: string, message: string): string {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), `content ${++counter}\n`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
}

/** main: m1, m2. feature/x: f1, f2 (off m1). Checked out: main. */
function twoBranches(): { dir: string; m: string[]; f: string[] } {
  const dir = repo();
  // One `git fast-import` writes the four commits, a second apart in the order they would have been made, where a git process per
  // step is slow under a parallel run. The files are then checked out of main.
  const data = (s: string): string => `data ${Buffer.byteLength(s)}\n${s}\n`;
  const steps = [
    { ref: 'main', mark: 1, from: 0, file: 'src/a.ts', message: 'main one' },
    { ref: 'feature/x', mark: 2, from: 1, file: 'src/b.ts', message: 'feature one' },
    { ref: 'feature/x', mark: 3, from: 2, file: 'src/c.ts', message: 'feature two' },
    { ref: 'main', mark: 4, from: 1, file: 'src/d.ts', message: 'main two' },
  ];
  const stream = steps
    .map((s) => {
      const who = `t <test@example.com> ${1767268800 + s.mark} +0000`;
      return `commit refs/heads/${s.ref}\nmark :${s.mark}\nauthor ${who}\ncommitter ${who}\n${data(s.message)}${s.from ? `from :${s.from}\n` : ''}M 100644 inline ${s.file}\n${data(`content ${++counter}\n`)}\n`;
    })
    .join('');
  execFileSync('git', ['-C', dir, 'fast-import', '--quiet'], { input: stream, stdio: ['pipe', 'pipe', 'pipe'] });
  git(dir, 'reset', '-q', '--hard', 'main');
  const [m1, m2, f1, f2] = git(dir, 'rev-parse', 'main~1', 'main', 'feature/x~1', 'feature/x').split(/\s+/);
  return { dir, m: [m1, m2], f: [f1, f2] };
}
const headLine = (docs: Array<{ locator: string; text: string }>, sha: string): string =>
  docs.find((d) => d.locator === sha)?.text.split('\n')[0] ?? '';
const date = (dir: string, sha: string): string => git(dir, 'log', '-1', '--format=%aI', sha).slice(0, 10);

describe('gitCommits across local branches', { timeout: REAL_GIT_LIMIT }, () => {
  it('reads the checked-out branch first, then commits only other local branches hold, and labels those', async () => {
    const { dir, m, f } = twoBranches();
    const docs = await gitCommits(dir);
    expect([...new Set(docs.map((d) => d.locator))]).toEqual([m[1], m[0], f[1], f[0]]);
    // HEAD commits keep today's exact first line.
    expect(headLine(docs, m[1])).toBe(`Commit ${m[1].slice(0, 7)} (${date(dir, m[1])}): main two`);
    expect(headLine(docs, m[0])).toBe(`Commit ${m[0].slice(0, 7)} (${date(dir, m[0])}): main one`);
    expect(headLine(docs, f[1])).toBe(
      `Commit ${f[1].slice(0, 7)} (${date(dir, f[1])}, on branch feature/x, ${OFF_BRANCH_NOTE}): feature two`,
    );
    expect(headLine(docs, f[0])).toBe(
      `Commit ${f[0].slice(0, 7)} (${date(dir, f[0])}, on branch feature/x, ${OFF_BRANCH_NOTE}): feature one`,
    );
  });

  it('labels a commit with the first branch (newest tip) that holds it, once', async () => {
    const { dir, f } = twoBranches();
    git(dir, 'branch', 'older-copy', f[0]);
    const docs = await gitCommits(dir);
    expect(docs.filter((d) => d.locator === f[0])).toHaveLength(1);
    expect(headLine(docs, f[0])).toContain('on branch feature/x,');
    expect(headLine(docs, f[1])).toContain('on branch feature/x,');
  });

  it('does not read a commit only a remote-tracking ref holds', async () => {
    const { dir } = twoBranches();
    git(dir, 'checkout', '-q', '-b', 'tmp');
    const lone = commit(dir, 'src/remote-only.ts', 'only on the remote');
    git(dir, 'checkout', '-q', 'main');
    git(dir, 'update-ref', 'refs/remotes/origin/remote-only', lone);
    git(dir, 'branch', '-D', 'tmp');
    const docs = await gitCommits(dir);
    expect(docs.some((d) => d.locator === lone)).toBe(false);
    expect((await gitCommitFiles(dir)).some((c) => c.sha === lone)).toBe(false);
  });

  it('shares one cap: HEAD commits first, the rest from other branches', async () => {
    const { dir, m, f } = twoBranches();
    expect([...new Set((await gitCommits(dir, 4)).map((d) => d.locator))]).toEqual([m[1], m[0], f[1], f[0]]);
    expect([...new Set((await gitCommits(dir, 3)).map((d) => d.locator))]).toEqual([m[1], m[0], f[1]]);
    expect([...new Set((await gitCommits(dir, 2)).map((d) => d.locator))]).toEqual([m[1], m[0]]);
    expect((await gitCommitFiles(dir, 3)).map((c) => c.sha)).toEqual([m[1], m[0], f[1]]);
    expect((await gitCommitFiles(dir, 1)).map((c) => c.sha)).toEqual([m[1]]);
  });

  it('skips a branch named like an option, or with characters outside the allowed set, and still reads the others', async () => {
    const { dir, m, f } = twoBranches();
    git(dir, 'update-ref', 'refs/heads/-evil', f[1]);
    git(dir, 'update-ref', 'refs/heads/we@ird', f[1]);
    git(dir, 'update-ref', 'refs/heads/--output=x', f[1]);
    git(dir, 'branch', 'ok-branch', f[0]);
    const docs = await gitCommits(dir);
    const all = docs.map((d) => d.text).join('\n');
    expect(all).not.toContain('-evil');
    expect(all).not.toContain('we@ird');
    expect(all).not.toContain('--output');
    expect(new Set(docs.map((d) => d.locator))).toEqual(new Set([m[1], m[0], f[1], f[0]]));
    expect(headLine(docs, f[0])).toMatch(/on branch (?:ok-branch|feature\/x),/);
  });

  it("lists a branch's files, like any commit", async () => {
    const { dir, f } = twoBranches();
    const files = await gitCommitFiles(dir);
    expect(files.find((c) => c.sha === f[1])?.paths).toEqual(['src/c.ts']);
  });

  it('reads the other branches with one git log however many there are', async () => {
    const { dir, m, f } = twoBranches();
    for (let i = 0; i < 6; i++) git(dir, 'branch', `copy-${i}`, f[0]);
    const exec = promisify(execFile);
    const seen: string[][] = [];
    const runner = async (
      file: string,
      args: string[],
      options: { maxBuffer: number },
    ): Promise<{ stdout: string }> => {
      seen.push(args);
      const r = await exec(file, args, options);
      return { stdout: String(r.stdout) };
    };
    const files = await gitCommitFiles(dir, 500, runner);
    expect(files.map((c) => c.sha).slice(0, 2)).toEqual([m[1], m[0]]);
    // Commits made in the same second leave the order of the branches to git, so only the set is fixed here.
    expect(
      files
        .map((c) => c.sha)
        .slice(2)
        .sort(),
    ).toEqual([f[1], f[0]].sort());
    expect(seen.filter((a) => a.includes('log'))).toHaveLength(2); // the checked-out branch and all the others together
    expect(seen.filter((a) => a.includes('for-each-ref'))).toHaveLength(1);
  });

  it('finds the commits of a branch whose tip changed nothing in a project folder below the repo top', async () => {
    const dir = repo();
    commit(dir, 'pkg/app/base.ts', 'base');
    git(dir, 'checkout', '-q', '-b', 'side');
    const inFolder = commit(dir, 'pkg/app/side.ts', 'side in the folder');
    const outside = commit(dir, 'other/tool.ts', 'side outside the folder');
    git(dir, 'checkout', '-q', 'main');
    const root = join(dir, 'pkg', 'app');
    const docs = await gitCommits(root);
    expect(docs.some((d) => d.locator === inFolder)).toBe(true);
    expect(docs.some((d) => d.locator === outside)).toBe(false);
    expect(headLine(docs, inFolder)).toContain('on branch side,');
    expect((await gitCommitFiles(root)).find((c) => c.sha === inFolder)?.paths).toEqual(['side.ts']);
  });

  it('works on a repository with a detached HEAD', async () => {
    const { dir, m, f } = twoBranches();
    git(dir, 'checkout', '-q', '--detach', m[0]);
    const docs = await gitCommits(dir);
    expect(headLine(docs, m[0])).not.toContain('on branch');
    expect(headLine(docs, f[0])).toContain('on branch feature/x');
    expect(docs.some((d) => d.locator === m[1])).toBe(true);
  });
});

describe('sync with other local branches', { timeout: REAL_GIT_LIMIT }, () => {
  it('reports the checked-out count next to the other-branch count, and keeps the files each branch commit touched', async () => {
    const { dir, m, f } = twoBranches();
    const base = tempDir('branches-sync-');
    const claude = join(base, 'claude');
    const sessions = join(claude, 'projects', encodeProjectPath(dir));
    mkdirSync(sessions, { recursive: true });
    const rec = (o: Record<string, unknown>): string =>
      JSON.stringify({ cwd: dir, timestamp: '2026-10-01T10:00:00Z', ...o });
    const lines = [
      rec({ type: 'user', uuid: 'u1', message: { content: 'commit the feature' } }),
      rec({ type: 'assistant', uuid: 'a2', message: { content: [{ type: 'text', text: 'Committed.' }] } }),
    ];
    writeFileSync(join(sessions, 'sess-1.jsonl'), lines.join('\n'));
    const db = join(base, 'i.db');
    const cov = await syncProject({ projectDir: dir, dbPath: db, claudeDir: claude });
    expect(cov.commits).toBe(2);
    expect(cov.commitsOtherBranches).toBe(2);
    const store = new Store(db);
    try {
      expect(store.docs.commitFiles(f[0])).toEqual(['src/b.ts']);
      expect(store.docs.commitFiles(m[1])).toEqual(['src/d.ts']);
      expect(store.history.exchangesOf('sess-1')).toHaveLength(1);
    } finally {
      store.close();
    }
    // A second sync keeps the same numbers.
    const again = await syncProject({ projectDir: dir, dbPath: db, claudeDir: claude });
    expect([again.commits, again.commitsOtherBranches]).toEqual([2, 2]);
  });
});
