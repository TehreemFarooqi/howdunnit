import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { commitHeadLine, validBranchName } from './commit-branch';
import { linksAway, reachesAway, ON_ANOTHER_COMPUTER } from './git-reach';
import { pathKey } from './paths';
import { chunkText } from './text';
import type { NewDoc } from '../types';

const execFileAsync = promisify(execFile);

// The project is untrusted input, and its own git config can name commands git runs
// (core.fsmonitor on ls-files; gpg.program for signed commits when log.showSignature is on) and files anywhere on this
// computer that git reads (mailmap.file, diff.orderFile). An empty order file is a name git cannot open.
export const SAFE_GIT = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'log.showSignature=false',
  '-c',
  'mailmap.file=',
  '-c',
  'diff.orderFile=/dev/null',
];

/**
 * How every git call under a sync is made: the one place git is started. `input` is written to git's stdin. A sync takes it as
 * a dependency, so a test that is not about git can answer the calls itself and start nothing.
 */
export type GitRunner = (file: string, args: string[], options: GitOptions) => Promise<{ stdout: string }>;

interface GitOptions {
  maxBuffer: number;
  input?: string;
  /** Set over the environment the app was started with. */
  env?: Record<string, string>;
  signal?: AbortSignal;
  timeout?: number;
}

/**
 * Git reads only what is on the disk, in every call: nothing a repository lacks is fetched. No lazy fetch, and no protocol
 * allowed for a git too old to know that.
 */
const LOCAL_ONLY = { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' };

/** The runner production uses: starts git. A failure carries git's `stderr` and exit `code`. */
export const runGit: GitRunner = async (file, args, { maxBuffer, input, env, signal, timeout }) => {
  // Such a folder is one without a git repository: git is not started in it.
  const root = args.indexOf('-C') + 1;
  if (process.platform === 'win32' && root > 0) {
    const refusal = await reachesAway(args[root], args.includes('--others'));
    if (refusal) {
      const why =
        refusal === 'away' ? 'the repository names a folder on another computer' : 'the repository is not followed';
      throw Object.assign(new Error(why), { stderr: why, code: 128, reachesAway: true, here: refusal === 'here' });
    }
  }
  const call = execFileAsync(file, args, {
    maxBuffer,
    windowsHide: true,
    signal,
    timeout,
    env: { ...process.env, ...LOCAL_ONLY, ...env },
  });
  if (input !== undefined) {
    call.child.stdin?.on('error', () => undefined); // git may exit before reading everything; the failure is reported by the call
    call.child.stdin?.end(input);
  }
  return call;
};

/** The default buffer of `execFile`, for the calls that print a line or a few. */
/** The most git output read for a list of files, or for the log of a branch: 64 MiB. */
export const GIT_LIST_MAX_BUFFER = 64 * 1024 * 1024;
const SMALL = { maxBuffer: 1024 * 1024 };

/** Where the folder sits inside its git repo: '' at the top, 'packages/billing/' below it; undefined outside a repo. */
async function gitPrefix(root: string, runner: GitRunner): Promise<string | undefined> {
  try {
    return (await runner('git', [...SAFE_GIT, '-C', root, 'rev-parse', '--show-prefix'], SMALL)).stdout.trim();
  } catch {
    return undefined;
  }
}

const COMMIT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
/** The most of one file's blame or of the names a range of commits changed: a file read whole is at most 1 MiB. */
const BLAME_MAX_BUFFER = 16 * 1024 * 1024;
/** A file whose history takes longer than this to read is left. */
const BLAME_MS = 60_000;

/** The commit checked out, or undefined where there is none: no repository, or one without a commit. */
export async function gitHead(root: string, runner: GitRunner = runGit): Promise<string | undefined> {
  try {
    const { stdout } = await runner('git', [...SAFE_GIT, '-C', root, 'rev-parse', '--verify', '-q', 'HEAD'], {
      ...SMALL,
    });
    const id = stdout.trim();
    return COMMIT_ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The files, relative to the project folder, that the commits between two heads changed, in either direction. Undefined
 * when that cannot be read: `from` is no commit id, or the repository no longer holds it.
 */
export async function gitChangedBetween(
  root: string,
  from: string,
  to: string,
  runner: GitRunner = runGit,
): Promise<Set<string> | undefined> {
  if (!COMMIT_ID.test(from) || !COMMIT_ID.test(to)) return undefined;
  const prefix = await gitPrefix(root, runner);
  if (prefix === undefined) return undefined;
  try {
    const { stdout } = await runner(
      'git',
      [
        ...SAFE_GIT,
        '-C',
        root,
        'log',
        '-z',
        // Each merge against each of its parents, said in full: a bare "-m" means what the config says.
        '--diff-merges=separate',
        '--no-renames',
        '--name-only',
        '--format=',
        `${from}...${to}`,
        '--',
        ...(prefix ? ['.'] : []),
      ],
      { maxBuffer: BLAME_MAX_BUFFER },
    );
    const out = new Set<string>();
    for (const part of stdout.split('\0')) {
      const path = part.replace(/^\n+/, '');
      if (path.startsWith(prefix)) out.add(path.slice(prefix.length));
    }
    return out;
  } catch {
    return undefined;
  }
}

/** A line of a file at a commit, with the commit that last changed it. */
export interface BlamedLine {
  sha: string;
  text: string;
}

/**
 * The lines a file has at `head`, each with the commit that last changed it, without white space changes counting. The
 * commit is read and not the working copy: for that git would run the filters the repository's config names.
 */
export async function gitBlame(
  root: string,
  head: string,
  rel: string,
  runner: GitRunner = runGit,
  signal?: AbortSignal,
): Promise<BlamedLine[]> {
  if (!COMMIT_ID.test(head)) return [];
  const { stdout } = await runner(
    'git',
    [
      ...SAFE_GIT,
      '--literal-pathspecs',
      '-C',
      root,
      'blame',
      '-w',
      '--no-textconv',
      // The lists of commits to leave out that the config names are not read; setting the option empty would not do it.
      '--no-ignore-revs-file',
      '--porcelain',
      head,
      '--',
      rel,
    ],
    { maxBuffer: BLAME_MAX_BUFFER, signal, timeout: BLAME_MS },
  );
  const out: BlamedLine[] = [];
  let sha = '';
  for (const line of stdout.split('\n')) {
    if (line.startsWith('\t')) out.push({ sha, text: line.slice(1).replace(/\r$/, '') });
    else sha = /^([0-9a-f]{40}(?:[0-9a-f]{24})?) \d+ \d+/.exec(line)?.[1] ?? sha;
  }
  return out;
}

/** The most local branches read besides the checked-out one, so a repository with thousands of branches costs a bounded number of git calls. */
export const MAX_OTHER_BRANCHES = 100;

/** A local branch other than the checked-out one: its name and the commit its tip points to. */
interface OtherBranch {
  name: string;
  tip: string;
}

/**
 * Local branches other than the checked-out one, newest tip first, by name and tip only: `refs/heads` and nothing else, so no
 * remote-tracking ref is ever read. One git call. A name that is not plain (see validBranchName) is skipped.
 */
async function otherBranches(root: string, runner: GitRunner): Promise<OtherBranch[]> {
  try {
    const { stdout } = await runner(
      'git',
      [
        ...SAFE_GIT,
        '-C',
        root,
        'for-each-ref',
        '--sort=-committerdate',
        '--format=%(HEAD)%(objectname) %(refname)',
        'refs/heads',
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    const out: OtherBranch[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      // "*" marks the checked-out branch, a space any other.
      const m = /^ ([0-9a-f]{40}(?:[0-9a-f]{24})?) refs\/heads\/(.+)$/.exec(line);
      if (m && validBranchName(m[2])) out.push({ name: m[2], tip: m[1] });
      if (out.length === MAX_OTHER_BRANCHES) break;
    }
    return out;
  } catch {
    return [];
  }
}

/** A commit read from the other branches: its hash and its parents, which is all the labelling needs. */
interface BranchCommit {
  sha: string;
  parents: string[];
}

/**
 * Reads the commits only other local branches hold in ONE `git log`, however many branches there are: the branches (at
 * most MAX_OTHER_BRANCHES, validated names, each passed as a full `refs/heads/<name>`) minus the checked-out branch, at
 * most `remaining` commits. There is no path limit: a branch's tip need not touch the project folder for the commits
 * below it to be found, so `parse` keeps the folder test to itself. `logArgs` is the log's own flags and format; `parse`
 * returns every commit of the output with its parents. Each commit is labelled with the first branch, newest tip first,
 * that holds it, worked out here from the parents, so the label does not depend on the order git walks. The result is
 * grouped by branch in that order. Empty when there is nothing to read or git fails.
 */
async function readOtherBranches<R extends BranchCommit>(
  root: string,
  remaining: number,
  runner: GitRunner,
  logArgs: string[],
  parse: (stdout: string) => R[],
): Promise<Array<R & { branch: string }>> {
  if (remaining <= 0) return [];
  const branches = await otherBranches(root, runner);
  if (branches.length === 0) return [];
  let stdout: string;
  try {
    ({ stdout } = await runner(
      'git',
      [
        ...SAFE_GIT,
        '-c',
        'core.quotepath=false',
        '-C',
        root,
        'log',
        `-n${remaining}`,
        ...logArgs,
        ...branches.map((b) => `refs/heads/${b.name}`),
        '--not',
        'HEAD',
        '--',
      ],
      { maxBuffer: GIT_LIST_MAX_BUFFER },
    ));
  } catch {
    return [];
  }
  const read = parse(stdout);
  const order = new Map(read.map((c, i) => [c.sha, i] as const));
  const commits = new Map(read.map((c) => [c.sha, c] as const));
  const labelled: Array<R & { branch: string; rank: number }> = [];
  branches.forEach((b, rank) => {
    // From the tip down through the commits read. A commit an earlier branch holds was labelled with its ancestors already.
    const todo = [b.tip];
    while (todo.length > 0) {
      const c = commits.get(todo.pop()!);
      if (!c) continue;
      commits.delete(c.sha);
      labelled.push({ ...c, branch: b.name, rank });
      todo.push(...c.parents);
    }
  });
  // Grouped by branch; within a branch, in the order git printed them.
  return labelled
    .sort((a, b) => a.rank - b.rank || order.get(a.sha)! - order.get(b.sha)!)
    .map(({ rank: _rank, ...rest }) => rest as unknown as R & { branch: string });
}

const COMMIT_FORMAT = '--format=%H%x1f%aI%x1f%s%x1f%b%x1e';
/** The same record for the other branches: the parents after the hash, and the files the commit changed after the group separator that ends the message. */
const OTHER_COMMIT_FORMAT = '--format=%x1e%H%x1f%P%x1f%aI%x1f%s%x1f%b%x1d';

export interface CommitRecord {
  sha: string;
  date: string;
  subject: string;
  body: string;
}

/** A subject longer than this is cut in the head line and its remainder moves to the top of the body, so the head always leaves the body a real budget. */
const MAX_HEAD_SUBJECT = 300;

/**
 * The documents of one commit. The head line is bounded: the subject is cut after MAX_HEAD_SUBJECT characters (whole characters, never
 * half of a surrogate pair) and a branch name is at most MAX_BRANCH_CHARS (`validBranchName`), so the body always has a real budget.
 */
export const docsOf = (r: CommitRecord, branch?: string): NewDoc[] => {
  const chars = Array.from(r.subject);
  const long = chars.length > MAX_HEAD_SUBJECT;
  const head = commitHeadLine(
    r.sha,
    r.date,
    long ? `${chars.slice(0, MAX_HEAD_SUBJECT).join('')}…` : r.subject,
    branch,
  );
  const body = (long ? `…${chars.slice(MAX_HEAD_SUBJECT).join('')}\n\n${r.body}` : r.body).trim();
  const parts = body ? chunkText(body, 2000 - head.length - 1) : [''];
  return parts.map((p) => ({
    kind: 'commit' as const,
    source: 'git',
    locator: r.sha,
    ts: Date.parse(r.date),
    text: p ? `${head}\n${p}` : head,
  }));
};

/** The commit documents of a `git log` output; `branch` labels commits that are not on the checked-out branch. */
function commitDocs(stdout: string): NewDoc[] {
  return stdout
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .flatMap((r) => {
      const [sha, date, subject, body] = r.split('\x1f');
      return docsOf({ sha, date, subject, body: body ?? '' });
    });
}

/** The records of the other-branches log: each commit with its parents and the paths it changed (git prints them after the group separator). */
function otherCommitRecords(stdout: string): Array<CommitRecord & BranchCommit & { paths: string[] }> {
  return stdout
    .split('\x1e')
    .filter((r) => r.trim() !== '')
    .map((r) => {
      const end = r.indexOf('\x1d');
      const [sha, parents, date, subject, body] = (end < 0 ? r : r.slice(0, end)).split('\x1f');
      const paths =
        end < 0
          ? []
          : r
              .slice(end + 1)
              .split(/\r?\n/)
              .filter(Boolean);
      return {
        sha: sha.trim(),
        parents: (parents ?? '').split(' ').filter(Boolean),
        date,
        subject,
        body: body ?? '',
        paths,
      };
    });
}

const distinctShas = (docs: NewDoc[]): number => new Set(docs.map((d) => d.locator)).size;

/**
 * The last `max` commits, newest first: date, short SHA, subject and body; long messages are split into chunks
 * that each name the commit. The checked-out branch comes first (documents as they always were). Commits only other
 * LOCAL branches hold follow, inside the same `max`, each first line naming its branch and saying the commit is not in
 * the code in this folder. Nothing is fetched and no remote-tracking ref is read. For a folder below the repo's top,
 * only commits that touched it. Empty outside a repo.
 */
export async function gitCommits(root: string, max = 500, runner: GitRunner = runGit): Promise<NewDoc[]> {
  const prefix = await gitPrefix(root, runner);
  if (prefix === undefined) return [];
  let docs: NewDoc[];
  try {
    const { stdout } = await runner(
      'git',
      [...SAFE_GIT, '-C', root, 'log', `-n${max}`, '--date=iso-strict', COMMIT_FORMAT, ...(prefix ? ['--', '.'] : [])],
      { maxBuffer: GIT_LIST_MAX_BUFFER },
    );
    docs = commitDocs(stdout);
  } catch {
    return [];
  }
  const others = await readOtherBranches(
    root,
    max - distinctShas(docs),
    runner,
    ['--date=iso-strict', '--name-only', '--no-renames', OTHER_COMMIT_FORMAT],
    otherCommitRecords,
  );
  for (const r of others) {
    // A commit counts for a folder below the repo's top only when it changed something in it.
    if (prefix && !r.paths.some((p) => p.startsWith(prefix))) continue;
    docs.push(...docsOf(r, r.branch));
  }
  return docs;
}

/** The records of a `git log --name-only` output (each record starts `%x1e%H %P`): every commit with its parents and its paths below the project folder. `seen` counts every commit, listed or not. */
function fileRecords(
  stdout: string,
  prefix: string,
): { all: Array<{ sha: string; parents: string[]; paths: string[] }>; seen: number } {
  const all: Array<{ sha: string; parents: string[]; paths: string[] }> = [];
  let seen = 0;
  for (const rec of stdout.split('\x1e')) {
    const [first, ...lines] = rec.split(/\r?\n/);
    const [sha, ...parents] = (first ?? '').trim().split(' ');
    if (!sha) continue;
    seen++;
    const paths = lines
      .map((l) => l.replace(/\r$/, ''))
      .filter((l) => l && l.startsWith(prefix))
      .map((l) => l.slice(prefix.length));
    all.push({ sha, parents: parents.filter(Boolean), paths });
  }
  return { all, seen };
}

/**
 * The files each of the last `max` commits changed, newest first, as paths relative to the project folder (renames
 * count as a delete plus an add). The same commits as `gitCommits`: the checked-out branch first, then commits only
 * other local branches hold, inside the same `max`. Paths outside a project below the repo's top are dropped. Empty outside a repo.
 */
export async function gitCommitFiles(
  root: string,
  max = 500,
  runner: GitRunner = runGit,
): Promise<Array<{ sha: string; paths: string[] }>> {
  const prefix = await gitPrefix(root, runner);
  if (prefix === undefined) return [];
  const flags = ['--no-renames', '--name-only', '--format=%x1e%H %P'];
  let head: ReturnType<typeof fileRecords>;
  try {
    const { stdout } = await runner(
      'git',
      [
        ...SAFE_GIT,
        '-c',
        'core.quotepath=false',
        '-C',
        root,
        'log',
        `-n${max}`,
        ...flags,
        ...(prefix ? ['--', '.'] : []),
      ],
      { maxBuffer: GIT_LIST_MAX_BUFFER },
    );
    head = fileRecords(stdout, prefix);
  } catch {
    return [];
  }
  const out = head.all.filter((r) => r.paths.length > 0).map((r) => ({ sha: r.sha, paths: r.paths }));
  const others = await readOtherBranches(
    root,
    max - head.seen,
    runner,
    flags,
    (stdout) => fileRecords(stdout, prefix).all,
  );
  for (const r of others) if (r.paths.length > 0) out.push({ sha: r.sha, paths: r.paths });
  return out;
}

/**
 * Whether the folder git lists as `top` is still a worktree of the repository whose git folder is `common`. git goes on
 * listing a worktree removed by hand, and another repository may stand there now.
 */
async function ownWorktree(top: string, common: string, root: string): Promise<boolean> {
  const is = async (path: string, folder: string) => pathKey(await realpath(path)) === pathKey(folder);
  const dotGit = join(top, '.git');
  try {
    if (await linksAway(dotGit, root)) return false;
    // A bare repository, and a git folder that lies apart from its files, are listed as themselves.
    if (await is(top, common)) return true;
    if ((await stat(dotGit)).isDirectory()) return await is(dotGit, common);
    const line = /^gitdir: (.+?)[\r\n]*$/.exec(await readFile(dotGit, 'utf8'))?.[1];
    if (line === undefined || (ON_ANOTHER_COMPUTER.test(line) && !ON_ANOTHER_COMPUTER.test(common))) return false;
    const gitDir = resolve(top, line);
    if (await linksAway(gitDir, root)) return false;
    return (await is(dirname(gitDir), join(common, 'worktrees'))) || (await is(gitDir, common));
  } catch {
    return false;
  }
}

/**
 * The project's folder in each other worktree of its repo (their sessions belong to the project too). git lists
 * each worktree's top folder; for a project below the top, that would be the whole repo, so the project's
 * subfolder is used instead.
 */
export async function gitWorktrees(root: string, runner: GitRunner = runGit): Promise<string[]> {
  const prefix = await gitPrefix(root, runner);
  if (prefix === undefined) return [];
  try {
    const { stdout } = await runner('git', [...SAFE_GIT, '-C', root, 'worktree', 'list', '--porcelain'], SMALL);
    const named = await runner('git', [...SAFE_GIT, '-C', root, 'rev-parse', '--git-common-dir'], SMALL);
    const common = await realpath(resolve(await realpath(root), named.stdout.trim()));
    const found: string[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      if (!line.startsWith('worktree ')) continue;
      const top = line.slice('worktree '.length).trim();
      const folder = join(top, prefix);
      if (pathKey(folder) !== pathKey(root) && (await ownWorktree(top, common, root))) found.push(folder);
    }
    return found;
  } catch {
    return [];
  }
}
