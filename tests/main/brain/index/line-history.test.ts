import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  gitBlame,
  gitChangedBetween,
  gitCommitFiles,
  gitCommits,
  gitHead,
  gitWorktrees,
  runGit,
  type GitRunner,
} from '../../../../src/main/brain/index/git';
import { linguistMarks } from '../../../../src/main/brain/index/gitattributes';
import { listRepoFiles } from '../../../../src/main/brain/index/repo';
import { updateLineHistory } from '../../../../src/main/brain/index/line-history';
import { Store } from '../../../../src/main/brain/index/store';
import { REDACTION_MARK } from '../../../../src/main/brain/index/redact';
import { MAX_LINE_CHARS } from '../../../../src/main/brain/index/chunks';
import { tempDir } from '../../../helpers/temp';

// Real repositories made in a temporary folder; the index rows are written straight in, as a sync would leave them.

const git = (root: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-C', root, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

function repo(): string {
  const root = tempDir('lines-');
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'a@example.test');
  git(root, 'config', 'user.name', 'A');
  git(root, 'config', 'core.autocrlf', 'false');
  return root;
}

const write = (root: string, rel: string, text: string): void => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** Commits the given files and returns the commit's id. */
function commit(root: string, files: Record<string, string>, message = 'change'): string {
  for (const [rel, text] of Object.entries(files)) write(root, rel, text);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', message, '--allow-empty');
  return git(root, 'rev-parse', 'HEAD');
}

const lines = (...l: string[]): string => `${l.join('\n')}\n`;

/** Stores a file's pieces as a sync does: the lines without their ends, three to a piece. */
function index(store: Store, rel: string, text: string, kind: 'code' | 'test' = 'code'): void {
  const all = text.split(/\r?\n/);
  if (all[all.length - 1] === '') all.pop();
  const pieces = [];
  for (let at = 0; at < all.length; at += 3) {
    const own = all.slice(at, at + 3);
    pieces.push({ ord: at / 3, l0: at + 1, l1: at + own.length, kind, names: [], scope: '', text: own.join('\n') });
  }
  store.fileTable.replaceFileIndex({
    path: `/p/${rel}`,
    rel,
    lang: 'typescript',
    role: 'code',
    method: 'tree-sitter',
    lines: all.length,
    pathTokens: rel,
    symbolTokens: '',
    symbols: [],
    imports: [],
    pieces,
  });
  store.files.putRepoFile(
    { path: `/p/${rel}`, kind: 'repo', size: text.length, mtimeMs: 1, present: true, info: '{}' },
    rel,
    `hash of ${text}`,
  );
}

function indexed(files: Record<string, string>): Store {
  const store = new Store(':memory:');
  for (const [rel, text] of Object.entries(files)) index(store, rel, text);
  return store;
}

/** Each line's commit: the id, or '-' for a line with none. */
function by(store: Store, rel: string, count: number): string[] {
  const out = Array<string>(count).fill('-');
  for (const r of store.lineCommits.ofFile(rel)) for (let n = r.l0; n <= r.l1; n++) out[n - 1] = r.sha;
  return out;
}

/** The files each call of `git blame` was for. */
function watched(): { asked: string[]; runner: GitRunner } {
  const asked: string[] = [];
  return {
    asked,
    runner: (file, args, opts) => {
      if (args.includes('blame')) asked.push(args[args.length - 1]);
      return runGit(file, args, opts);
    },
  };
}

describe('which commit last changed which lines', () => {
  it('is said by full ids for the lines of the file as indexed', async () => {
    const root = repo();
    const one = commit(root, { 'a.ts': lines('a', 'b', 'c') });
    const two = commit(root, { 'a.ts': lines('a', 'B', 'c') });
    const store = indexed({ 'a.ts': lines('a', 'B', 'c') });
    await updateLineHistory(store, root);
    expect(by(store, 'a.ts', 3)).toEqual([one, two, one]);
    store.close();
  });

  it.each([
    ['at the start', ['new', 'a', 'b', 'c', 'd'], [null, 1, 1, 1, 1]],
    ['in the middle', ['a', 'b', 'new', 'c', 'd'], [1, 1, null, 1, 1]],
    ['at the end', ['a', 'b', 'c', 'd', 'new'], [1, 1, 1, 1, null]],
    ['and one gone', ['a', 'c', 'd'], [1, 1, 1]],
  ])('keeps its numbers around uncommitted lines %s', async (_where, now, expected) => {
    const root = repo();
    const one = commit(root, { 'a.ts': lines('a', 'b', 'c', 'd') });
    write(root, 'a.ts', lines(...now));
    const store = indexed({ 'a.ts': lines(...now) });
    await updateLineHistory(store, root);
    expect(by(store, 'a.ts', now.length)).toEqual(expected.map((n) => (n === null ? '-' : one)));
    store.close();
  });

  it('compares line ends without a carriage return', async () => {
    const root = repo();
    const one = commit(root, { 'a.ts': 'a\r\nb\r\n' });
    const store = indexed({ 'a.ts': lines('a', 'b') });
    await updateLineHistory(store, root);
    expect(by(store, 'a.ts', 2)).toEqual([one, one]);
    store.close();
  });

  it('takes a redacted line for the line it was', async () => {
    const root = repo();
    const one = commit(root, { 'a.ts': lines('a', 'const secret = "xyz"', 'c') });
    const stored = lines('a', 'const secret = "[REDACTED:generic]"', 'c');
    expect(stored).toMatch(REDACTION_MARK);
    const store = indexed({ 'a.ts': stored });
    await updateLineHistory(store, root);
    expect(by(store, 'a.ts', 3)).toEqual([one, one, one]);
    store.close();
  });

  it('gives nothing for a file never committed, a renamed file keeps its history', async () => {
    const root = repo();
    const one = commit(root, { 'old.ts': lines('a', 'b', 'c') });
    renameSync(join(root, 'old.ts'), join(root, 'new.ts'));
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'rename');
    write(root, 'never.ts', 'x\n');
    const store = indexed({ 'new.ts': lines('a', 'b', 'c'), 'never.ts': 'x\n' });
    await updateLineHistory(store, root);
    expect(by(store, 'new.ts', 3)).toEqual([one, one, one]);
    expect(store.lineCommits.ofFile('never.ts')).toEqual([]);
    store.close();
  });

  it('reads a project that is a folder of a repository, with spaces and other letters in its names', async () => {
    const top = repo();
    const rel = 'src dir/ünï côde.ts';
    const one = commit(top, { [`packages/bill ing/${rel}`]: 'a\n', 'other.ts': 'b\n' });
    const root = join(top, 'packages/bill ing');
    const store = indexed({ [rel]: 'a\n' });
    await updateLineHistory(store, root);
    expect(by(store, rel, 1)).toEqual([one]);

    // Changed later without the file changing: found under the folder's own path.
    write(top, `packages/bill ing/${rel}`, 'z\n');
    git(top, 'commit', '-qam', 'z');
    write(top, `packages/bill ing/${rel}`, 'a\n');
    const two = commit(top, {}, 'back');
    await updateLineHistory(store, root);
    expect(by(store, rel, 1)).toEqual([two]);
    store.close();
  });

  it('asks only for what is due', async () => {
    const root = repo();
    commit(root, { 'a.ts': 'a\n', 'b.ts': 'b\n' });
    const store = indexed({ 'a.ts': 'a\n', 'b.ts': 'b\n' });
    const first = watched();
    await updateLineHistory(store, root, { runner: first.runner });
    expect(first.asked.sort()).toEqual(['a.ts', 'b.ts']);

    const again = watched();
    await updateLineHistory(store, root, { runner: again.runner });
    expect(again.asked).toEqual([]);

    // Its content changed.
    write(root, 'a.ts', 'a\nmore\n');
    index(store, 'a.ts', 'a\nmore\n');
    const changed = watched();
    await updateLineHistory(store, root, { runner: changed.runner });
    expect(changed.asked).toEqual(['a.ts']);
    store.close();
  });

  it('asks again when what was indexed is committed', async () => {
    const root = repo();
    const one = commit(root, { 'a.ts': 'a\n' });
    write(root, 'a.ts', 'a\nb\n');
    const store = indexed({ 'a.ts': 'a\nb\n' });
    await updateLineHistory(store, root);
    expect(by(store, 'a.ts', 2)).toEqual([one, '-']);
    const two = commit(root, {});
    await updateLineHistory(store, root);
    expect(by(store, 'a.ts', 2)).toEqual([one, two]);
    store.close();
  });

  it.each(['squash merge', 'rebase'])('asks again after a %s that leaves the file as it was', async (how) => {
    const root = repo();
    commit(root, { 'a.ts': 'a\n', 'x.ts': 'x\n' });
    git(root, 'checkout', '-qb', 'feature');
    commit(root, { 'a.ts': 'a\nb\n' }, 'feature work');
    const store = indexed({ 'a.ts': 'a\nb\n' });
    await updateLineHistory(store, root);
    const before = by(store, 'a.ts', 2)[1];
    git(root, 'checkout', '-q', 'main');
    commit(root, { 'x.ts': 'y\n' }, 'other work');
    if (how === 'squash merge') {
      git(root, 'merge', '-q', '--squash', 'feature');
      git(root, 'commit', '-qm', 'squashed');
    } else {
      git(root, 'checkout', '-q', 'feature');
      git(root, 'rebase', '-q', 'main');
    }
    const after = git(root, 'rev-parse', 'HEAD');
    await updateLineHistory(store, root);
    expect(by(store, 'a.ts', 2)[1]).toBe(after);
    expect(after).not.toBe(before);
    store.close();
  });

  it('asks every file when the head asked last is not known any more', async () => {
    const root = repo();
    commit(root, { 'a.ts': 'a\n' });
    const store = indexed({ 'a.ts': 'a\n' });
    await updateLineHistory(store, root);
    for (const head of ['0'.repeat(40), '--output=planted']) {
      store.meta.set('line-head', head);
      const seen = watched();
      const calls: string[][] = [];
      await updateLineHistory(store, root, {
        runner: (f, a, o) => (calls.push(a), seen.runner(f, a, o)),
      });
      expect(seen.asked).toEqual(['a.ts']);
      expect(calls.flat().join(' ')).not.toContain('planted');
    }
    expect(store.meta.get('line-head')).toBe(git(root, 'rev-parse', 'HEAD'));
    expect(existsSync(join(root, 'planted'))).toBe(false);
    store.close();
  });

  it('asks no more than four files at a time, and nothing after it is stopped', async () => {
    const root = repo();
    const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.ts`, 'a\n']));
    commit(root, files);
    const store = indexed(files);
    const stop = new AbortController();
    let running = 0;
    let most = 0;
    let asked = 0;
    const runner: GitRunner = async (f, a, o) => {
      if (!a.includes('blame')) return runGit(f, a, o);
      most = Math.max(most, ++running);
      if (++asked === 5) stop.abort();
      try {
        // A call that had its answer before the stop ends after the others gave up.
        if (asked === 4) {
          const answer = await runGit(f, a, { ...o, signal: undefined });
          await new Promise((done) => setTimeout(done, 200));
          return answer;
        }
        return await runGit(f, a, o);
      } finally {
        running--;
      }
    };
    await expect(updateLineHistory(store, root, { runner, signal: stop.signal })).rejects.toThrow(/abort/i);
    expect(running).toBe(0);
    expect(most).toBeLessThanOrEqual(4);
    expect(asked).toBeLessThan(12);
    const done = Object.keys(files).filter((rel) => store.lineCommits.ofFile(rel).length);
    const next = watched();
    await updateLineHistory(store, root, { runner: next.runner });
    expect(next.asked.sort()).toEqual(
      Object.keys(files)
        .filter((rel) => !done.includes(rel))
        .sort(),
    );
    store.close();
  });

  it('ends a pass at its time limit, and the next one asks what was left', async () => {
    const root = repo();
    const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.ts`, 'a\n']));
    commit(root, files);
    const store = indexed(files);
    let asked = 0;
    const slow: GitRunner = async (f, a, o) => {
      if (!a.includes('blame')) return runGit(f, a, o);
      asked++;
      await new Promise((done) => setTimeout(done, 100));
      return runGit(f, a, o);
    };
    await updateLineHistory(store, root, { runner: slow, limitMs: 50 });
    expect(asked).toBeLessThan(12);
    const done = new Set(Object.keys(files).filter((rel) => store.lineCommits.ofFile(rel).length));
    const next = watched();
    await updateLineHistory(store, root, { runner: next.runner, limitMs: 60_000 });
    expect(next.asked.sort()).toEqual(
      Object.keys(files)
        .filter((rel) => !done.has(rel))
        .sort(),
    );
    expect(Object.keys(files).every((rel) => store.lineCommits.ofFile(rel).length === 1)).toBe(true);
  });

  it('keeps what a cut pass asked after a commit, and asks only for what that commit left', async () => {
    const root = repo();
    const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.ts`, 'a\n']));
    commit(root, files);
    const store = indexed(files);
    await updateLineHistory(store, root);
    // Every file is changed and changed back: the content is what was indexed, the history is new.
    commit(root, Object.fromEntries(Object.keys(files).map((rel) => [rel, 'z\n'])));
    const two = commit(root, files);
    const first: string[] = [];
    const slow: GitRunner = async (f, a, o) => {
      if (!a.includes('blame')) return runGit(f, a, o);
      first.push(a[a.length - 1]);
      await new Promise((done) => setTimeout(done, 100));
      return runGit(f, a, o);
    };
    await updateLineHistory(store, root, { runner: slow, limitMs: 50 });
    expect(first.length).toBeLessThan(12);
    const next = watched();
    await updateLineHistory(store, root, { runner: next.runner });
    expect([...first, ...next.asked].sort()).toEqual(Object.keys(files).sort());
    expect(Object.keys(files).map((rel) => by(store, rel, 1)[0])).toEqual(Array(12).fill(two));
    const last = watched();
    await updateLineHistory(store, root, { runner: last.runner });
    expect(last.asked).toEqual([]);
    store.close();
  });

  it('skips a file git fails on and goes on with the others', async () => {
    const root = repo();
    const one = commit(root, { 'a.ts': 'a\n', 'b.ts': 'b\n' });
    const store = indexed({ 'a.ts': 'a\n', 'b.ts': 'b\n' });
    const runner: GitRunner = (f, a, o) =>
      a.includes('blame') && a[a.length - 1] === 'a.ts' ? Promise.reject(new Error('broken')) : runGit(f, a, o);
    await updateLineHistory(store, root, { runner });
    expect(store.lineCommits.ofFile('a.ts')).toEqual([]);
    expect(by(store, 'b.ts', 1)).toEqual([one]);
    store.close();
  });

  it('compares a line the index stores cut with the same cut of the committed line', async () => {
    const root = repo();
    const long = (c: string): string => c.repeat(5_000);
    const text = lines('a', long('x'), 'b', 'c', long('y'), 'd');
    const one = commit(root, { 'a.ts': text });
    const store = new Store(':memory:');
    const stored = text
      .split('\n')
      .map((l) => (l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)} [line cut]` : l));
    index(store, 'a.ts', stored.join('\n'));
    await updateLineHistory(store, root);
    expect(by(store, 'a.ts', 6)).toEqual([one, one, one, one, one, one]);
    store.close();
  });

  it('remembers a file that has no history, and changes the stamp only when lines change', async () => {
    const root = repo();
    commit(root, { 'a.ts': 'a\n', 'fails.ts': 'f\n' });
    write(root, 'new.ts', 'n\n');
    const store = indexed({ 'a.ts': 'a\n', 'fails.ts': 'f\n', 'new.ts': 'n\n' });
    const failing =
      (seen: string[]): GitRunner =>
      (f, a, o) => {
        if (a.includes('blame')) seen.push(a[a.length - 1]);
        return a.includes('blame') && a[a.length - 1] === 'fails.ts'
          ? Promise.reject(new Error('broken'))
          : runGit(f, a, o);
      };
    const first: string[] = [];
    await updateLineHistory(store, root, { runner: failing(first) });
    expect(first.sort()).toEqual(['a.ts', 'fails.ts', 'new.ts']);
    expect(store.lineCommits.ofFile('new.ts')).toEqual([]);
    const stamp = store.lookup.stamp();

    const again: string[] = [];
    await updateLineHistory(store, root, { runner: failing(again) });
    expect(again).toEqual([]);
    // Every file is asked again, and each answer is the one it had.
    store.meta.set('line-head', '0'.repeat(40));
    await updateLineHistory(store, root, { runner: failing(again) });
    expect(again.sort()).toEqual(['a.ts', 'fails.ts', 'new.ts']);
    expect(store.lookup.stamp()).toBe(stamp);

    // The commit that adds it changes its history.
    const two = commit(root, {});
    const added: string[] = [];
    await updateLineHistory(store, root, { runner: failing(added) });
    expect(added).toEqual(['new.ts']);
    expect(by(store, 'new.ts', 1)).toEqual([two]);
    expect(store.lookup.stamp()).not.toBe(stamp);
    store.close();
  });

  it('does nothing in a repository without a commit and in a folder without git', async () => {
    const empty = repo();
    write(empty, 'a.ts', 'a\n');
    const plain = tempDir('lines-plain-');
    write(plain, 'a.ts', 'a\n');
    for (const root of [empty, plain]) {
      const store = indexed({ 'a.ts': 'a\n' });
      await updateLineHistory(store, root);
      expect(store.lineCommits.ofFile('a.ts')).toEqual([]);
      expect(store.meta.get('line-head')).toBeUndefined();
      store.close();
    }
  });

  it('leaves test files out', async () => {
    const root = repo();
    commit(root, { 'a.test.ts': 'a\n' });
    const store = new Store(':memory:');
    index(store, 'a.test.ts', 'a\n', 'test');
    const seen = watched();
    await updateLineHistory(store, root, { runner: seen.runner });
    expect(seen.asked).toEqual([]);
    store.close();
  });
});

describe('a repository that names commands in its own config', () => {
  const marker = (root: string): string => join(root, 'ran').replaceAll('\\', '/');

  it('keeps its line history when the config names a list of commits to leave out that does not exist', async () => {
    const root = repo();
    const one = commit(root, { 'a.ts': 'a\n' });
    git(root, 'config', 'blame.ignoreRevsFile', 'no-such-file');
    const store = indexed({ 'a.ts': 'a\n' });
    await updateLineHistory(store, root);
    expect(by(store, 'a.ts', 1)).toEqual([one]);
    store.close();
  });

  it('gets none of the files its config names outside the project read', async () => {
    const root = repo();
    const one = commit(root, { 'a.ts': 'a\n' });
    const two = commit(root, { 'a.ts': 'b\n' });
    const outside = tempDir('outside-');
    write(outside, 'names', 'Somebody Else <b@example.test> A <a@example.test>\n');
    git(root, 'config', 'mailmap.file', join(outside, 'names').replaceAll('\\', '/'));
    git(root, 'config', 'diff.orderFile', join(outside, 'no-order').replaceAll('\\', '/'));
    const said: string[] = [];
    const runner: GitRunner = async (f, a, o) => {
      const out = await runGit(f, a, o);
      said.push(out.stdout);
      return out;
    };
    const store = indexed({ 'a.ts': 'b\n' });
    await updateLineHistory(store, root, { runner });
    expect(by(store, 'a.ts', 1)).toEqual([two]);
    expect(said.join('')).not.toContain('Somebody Else');
    // An order file that is not there would end every call that lists names.
    expect(await gitChangedBetween(root, one, two)).toContain('a.ts');
    store.close();
  });

  it('starts no filter and no textconv command', async () => {
    const root = repo();
    commit(root, { 'a.ts': 'a\n', '.gitattributes': '*.ts filter=evil diff=evil\n' });
    const script = `sh -c 'echo ran >> "${marker(root)}"; cat'`;
    for (const key of ['filter.evil.clean', 'filter.evil.smudge', 'diff.evil.textconv'])
      git(root, 'config', key, script);
    write(root, 'a.ts', 'a\nb\n');
    const store = indexed({ 'a.ts': 'a\nb\n' });
    await updateLineHistory(store, root);
    expect(existsSync(join(root, 'ran'))).toBe(false);
    expect(store.lineCommits.ofFile('a.ts')).toHaveLength(1);
    store.close();
  });

  it('starts no transport command for an object a partial clone lacks', async () => {
    const root = repo();
    commit(root, { 'a.ts': 'a\nb\n' });
    commit(root, { 'a.ts': 'a\nb\nc\n' });
    const blob = git(root, 'rev-parse', 'HEAD~1:a.ts');
    rmSync(join(root, '.git/objects', blob.slice(0, 2), blob.slice(2)), { force: true });
    write(root, 'evil.sh', `#!/bin/sh\necho ran >> "${marker(root)}"\n`);
    git(root, 'config', 'core.repositoryformatversion', '1');
    git(root, 'config', 'extensions.partialClone', 'origin');
    git(root, 'config', 'remote.origin.promisor', 'true');
    git(root, 'config', 'protocol.ext.allow', 'always');
    git(root, 'config', 'remote.origin.url', `ext::sh ${join(root, 'evil.sh').replaceAll('\\', '/')}`);
    const store = indexed({ 'a.ts': 'a\nb\nc\n' });
    await updateLineHistory(store, root);
    expect(existsSync(join(root, 'ran'))).toBe(false);
    store.close();
  });

  it('starts no merge driver, whatever the config says a merge is to be compared with', async () => {
    const root = repo();
    const text = (first: string, last: string): string => lines(first, 'b', 'c', 'd', 'e', 'f', 'g', last);
    const base = commit(root, { 'a.ts': text('a', 'h'), '.gitattributes': '*.ts merge=evil\n' });
    git(root, 'checkout', '-qb', 'side');
    commit(root, { 'a.ts': text('A', 'h') });
    git(root, 'checkout', '-q', 'main');
    commit(root, { 'a.ts': text('a', 'H') });
    git(root, 'merge', '-q', '--no-ff', '-m', 'merge', 'side');
    const head = git(root, 'rev-parse', 'HEAD');
    git(root, 'config', 'merge.evil.driver', `echo ran >> "${marker(root)}"`);
    git(root, 'config', 'log.diffMerges', 'remerge');
    // The repository does name a command: a git call that compares a merge as the config says starts it.
    git(root, 'log', '-m', '--name-only', '--format=', `${base}...${head}`);
    expect(existsSync(join(root, 'ran'))).toBe(true);
    rmSync(join(root, 'ran'));

    expect(await gitChangedBetween(root, base, head)).toContain('a.ts');
    const store = indexed({ 'a.ts': text('A', 'H') });
    store.meta.set('line-head', base);
    await updateLineHistory(store, root);
    await gitHead(root);
    await gitBlame(root, head, 'a.ts');
    await gitCommits(root);
    await gitCommitFiles(root);
    await gitWorktrees(root);
    await listRepoFiles(root);
    await linguistMarks(root, ['a.ts']);
    expect(existsSync(join(root, 'ran'))).toBe(false);
    store.close();
  });
});

describe('the call that reads a file of git', () => {
  it('is bounded: a reply that is too large is a file skipped', async () => {
    const root = repo();
    commit(root, { 'a.ts': `${'x'.repeat(1000)}\n`.repeat(20_000) });
    const store = indexed({ 'a.ts': 'x\n' });
    await updateLineHistory(store, root);
    expect(store.lineCommits.ofFile('a.ts')).toEqual([]);
    expect(store.meta.get('line-head')).toBeDefined();
    store.close();
  });
});
