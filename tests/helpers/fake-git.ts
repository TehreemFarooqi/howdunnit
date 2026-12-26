import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { GitRunner } from '../../src/main/brain/index/git';

/** What a fake repository answers. Anything not given answers with nothing, as an empty repository would. */
export interface FakeRepo {
  /** The paths `git ls-files` lists, relative to the folder; a function is asked at each listing, so files written later are in it. */
  files: string[] | (() => string[]);
  /** Where the folder sits inside the repository ('' at the top). */
  prefix?: string;
  /** The raw output of the checked-out branch's `git log` with the commit format. */
  commitLog?: string;
  /** The raw output of `git log --name-only`. */
  fileLog?: string;
  /** The raw output of `git worktree list --porcelain`; a function is asked at each listing. */
  worktrees?: string | (() => string);
}

export interface FakeGitCall {
  /** The git arguments after the `-C <folder>` pair, so `['ls-files', '-z', ...]`. */
  args: string[];
  /** What was written to git's stdin, when anything was. */
  input?: string;
}

export type FakeGit = GitRunner & { calls: FakeGitCall[] };

/** The folder's `git` call without the safety flags and `-C <folder>`: its subcommand first. */
const afterFolder = (args: string[]): string[] => args.slice(args.indexOf('-C') + 2);

const notARepo = (): Error =>
  Object.assign(new Error('git exited 128'), {
    code: 128,
    stderr: 'fatal: not a git repository (or any of the parent directories): .git\n',
  });

/** Every file under `dir`, forward-slash paths relative to it, without `.git`: what `git ls-files --cached --others` lists for a repository with no ignore rules. */
export function filesUnder(dir: string, sub = ''): string[] {
  return readdirSync(join(dir, sub), { withFileTypes: true }).flatMap((e) => {
    if (e.name === '.git') return [];
    const rel = sub ? `${sub}/${e.name}` : e.name;
    return e.isDirectory() ? filesUnder(dir, rel) : [rel];
  });
}

/** A fake repository over a folder on disk: it lists every file there is, as of each listing, with no ignore rules and no attributes. */
export const fakeGitOver = (dir: string): FakeGit => fakeGit({ files: () => filesUnder(dir) });

/** What `git worktree add` leaves on disk for each listed folder that is there: without it, none counts as a worktree. */
function linkWorktrees(root: string, listing: string): void {
  for (const line of listing.split(/\r?\n/)) {
    const top = line.slice('worktree '.length).trim();
    if (!line.startsWith('worktree ') || resolve(top) === resolve(root)) continue;
    if (!existsSync(top) || existsSync(join(top, '.git'))) continue;
    const admin = join(root, '.git', 'worktrees', basename(top));
    mkdirSync(admin, { recursive: true });
    writeFileSync(join(top, '.git'), `gitdir: ${admin}\n`);
  }
}

/**
 * A git runner for tests that are not about git: it records each call and answers from `repo`, or, with no repo, fails the
 * way git does in a folder that is not a repository. It runs nothing, so no git needs to be installed.
 */
export function fakeGit(repo?: FakeRepo): FakeGit {
  const calls: FakeGitCall[] = [];
  const run: GitRunner = async (_file, args, options) => {
    const rest = afterFolder(args);
    calls.push({ args: rest, ...(options.input !== undefined ? { input: options.input } : {}) });
    if (!repo) throw notARepo();
    switch (rest[0]) {
      case 'rev-parse':
        if (rest.includes('--git-common-dir')) return { stdout: '.git\n' };
        return { stdout: `${repo.prefix ?? ''}\n` };
      case 'ls-files':
        return { stdout: (typeof repo.files === 'function' ? repo.files() : repo.files).map((f) => `${f}\0`).join('') };
      case 'log':
        return { stdout: (rest.includes('--name-only') ? repo.fileLog : repo.commitLog) ?? '' };
      case 'worktree': {
        const listing = (typeof repo.worktrees === 'function' ? repo.worktrees() : repo.worktrees) ?? '';
        linkWorktrees(args[args.indexOf('-C') + 1], listing);
        return { stdout: listing };
      }
      default:
        // for-each-ref, check-attr: nothing to report.
        return { stdout: '' };
    }
  };
  return Object.assign(run, { calls });
}
