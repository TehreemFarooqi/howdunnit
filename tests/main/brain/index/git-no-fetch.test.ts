import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { gitCommitFiles, gitCommits, gitWorktrees } from '../../../../src/main/brain/index/git';
import { linguistMarks } from '../../../../src/main/brain/index/gitattributes';
import { listRepoFiles } from '../../../../src/main/brain/index/repo';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';
import { tempDir } from '../../../helpers/temp';

// A repository can be set up so that git fetches what it lacks while it reads, by a transport its own config names, which
// can be a command. Here the command only leaves a marker file: reading such a folder must never leave it.

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    [
      '-c',
      'core.autocrlf=false',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'user.name=A',
      '-c',
      'user.email=a@example.test',
      ...args,
    ],
    { cwd, encoding: 'utf8' },
  ).trim();

/**
 * main holds two commits and `other` two more of its own, so that the log of each has something to lack. Outside the
 * folder `in` stands `out`, which a sparse index keeps as one tree.
 */
function repository(dir: string): void {
  const write = (rel: string, text: string) => writeFileSync(join(dir, rel), text);
  mkdirSync(join(dir, 'in'), { recursive: true });
  mkdirSync(join(dir, 'out'));
  git(dir, 'init', '-q', '-b', 'main');
  const commit = (rel: string, text: string, subject: string) => {
    write(rel, text);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', subject);
  };
  write('.gitattributes', 'a.ts linguist-generated\n');
  write('in/a', '1\n');
  write('out/b', '2\n');
  commit('a.ts', 'one\n', 'one');
  commit('a.ts', 'two\n', 'two');
  git(dir, 'checkout', '-qb', 'other');
  commit('c.ts', 'three\n', 'three');
  commit('c.ts', 'four\n', 'four');
  git(dir, 'checkout', '-q', 'main');
}

/** Sets the repository up to fetch what it lacks by a command that writes the marker. */
function partialClone(dir: string, marker: string): void {
  writeFileSync(join(dir, '..', 'fetch.sh'), `#!/bin/sh\necho ran >> "${marker.replaceAll('\\', '/')}"\nexit 1\n`);
  git(dir, 'config', 'core.repositoryformatversion', '1');
  git(dir, 'config', 'extensions.partialClone', 'origin');
  git(dir, 'config', 'remote.origin.promisor', 'true');
  git(dir, 'config', 'protocol.ext.allow', 'always');
  git(dir, 'config', 'remote.origin.url', 'ext::sh ../fetch.sh');
}

function drop(dir: string, id: string): void {
  rmSync(join(dir, '.git', 'objects', id.slice(0, 2), id.slice(2)), { force: true });
}

const WAYS: Record<string, (dir: string) => () => void> = {
  'a commit': (dir) => {
    const ids = ['main', 'other~1'].map((r) => git(dir, 'rev-parse', r));
    return () => ids.forEach((id) => drop(dir, id));
  },
  'a tree': (dir) => {
    // The one commit of each log that is not its tip, and the folder a sparse index keeps as a tree.
    git(dir, 'sparse-checkout', 'set', '--cone', '--sparse-index', 'in');
    const ids = ['main~1^{tree}', 'other~1^{tree}', 'main:out'].map((r) => git(dir, 'rev-parse', r));
    return () => ids.forEach((id) => drop(dir, id));
  },
  'a file': (dir) => {
    const ids = ['main~1:a.ts', 'other~1:c.ts', 'main:a.ts'].map((r) => git(dir, 'rev-parse', r));
    return () => ids.forEach((id) => drop(dir, id));
  },
  '.gitattributes': (dir) => {
    const id = git(dir, 'rev-parse', 'HEAD:.gitattributes');
    git(dir, 'update-index', '--skip-worktree', '.gitattributes');
    rmSync(join(dir, '.gitattributes'));
    return () => drop(dir, id);
  },
};

const CALLS: Record<string, (root: string) => Promise<unknown>> = {
  'the commits, of this branch and of the others': (root) => gitCommits(root),
  'the files of the commits': (root) => gitCommitFiles(root),
  'the worktrees': (root) => gitWorktrees(root),
  'the list of files': (root) => listRepoFiles(root),
  'the attributes': (root) => linguistMarks(root, ['a.ts', 'in/a']),
};

describe('reading a repository that lacks something', { timeout: REAL_GIT_LIMIT }, () => {
  const made = new Map<string, { root: string; marker: string }>();
  beforeAll(() => {
    for (const [way, lack] of Object.entries(WAYS)) {
      const base = tempDir('git-no-fetch-');
      const root = join(base, 'p');
      const marker = join(base, 'ran');
      mkdirSync(root);
      repository(root);
      const take = lack(root);
      partialClone(root, marker);
      take();
      made.set(way, { root, marker });
    }
  }, REAL_GIT_LIMIT);

  it.each(Object.keys(WAYS))('runs no command of the repository when %s is missing', async (way) => {
    const { root, marker } = made.get(way)!;
    const ran: string[] = [];
    for (const [name, call] of Object.entries(CALLS)) {
      rmSync(marker, { force: true });
      await call(root).catch(() => {});
      if (existsSync(marker)) ran.push(name);
    }
    expect(ran).toEqual([]);
  });

  it('reads an ordinary repository as before', async () => {
    const base = tempDir('git-no-fetch-');
    const root = join(base, 'p');
    mkdirSync(root);
    repository(root);
    const commits = await gitCommits(root);
    expect(commits.map((d) => d.text.split('\n')[0]).join('\n')).toMatch(/two[\s\S]*one[\s\S]*four[\s\S]*three/);
    expect((await gitCommitFiles(root)).map((c) => c.paths)).toEqual(expect.arrayContaining([['a.ts'], ['c.ts']]));
    expect((await listRepoFiles(root)).files.map((f) => f.rel).sort()).toEqual(
      ['.gitattributes', 'in/a', 'out/b'].sort(),
    );
    expect([...(await linguistMarks(root, ['a.ts'])).marks]).toEqual([['a.ts', 'generated']]);
  });
});
