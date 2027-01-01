import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { isBuildOutputDir, isReincluded, pathSkip, WINDOW_READ_MAX } from './file-policy';
import { attrRunnerOver, linguistMarks } from './gitattributes';
import { GIT_LIST_MAX_BUFFER, runGit, SAFE_GIT, type GitRunner } from './git';
import { linksAway } from './git-reach';
import { isInside, selfAndAncestors } from './paths';
import { errorCode } from '../model/errors';
import { pathVerdicts } from './path-policy';
import { MISSING_ON_DISK } from '../../../shared/skip-labels';
import type { RepoProblem } from '../types';

/** Folders that are never project source, whatever is beside them. Names that only sometimes are build output (`dist`, `target`, `build`...) are judged by `isBuildOutputDir`. */
export const WALK_IGNORE = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  '.cache',
  '.idea',
  '.vs',
]);
export interface RepoFile {
  abs: string;
  /** Forward-slash path relative to the project root. */
  rel: string;
  size: number;
  mtimeMs: number;
  /** The user re-included this path (.gitattributes `-linguist-*` or a `!` pattern), so the generated and minified rules don't apply either. */
  reincluded?: boolean;
}

export const MAX_SKIP_EXAMPLES = 3;
/** Reasons whose example paths are never shown: a secret-looking path can itself be sensitive. */
const NO_EXAMPLES = new Set(['secret-path', 'secret-file']);

/** Remember a skipped path as an example for its reason: the first three in sorted order, relative paths only. */
export function addSkipExample(examples: Record<string, string[]>, reason: string, rel: string): void {
  if (NO_EXAMPLES.has(reason)) return;
  const list = examples[reason] ?? (examples[reason] = []);
  if (list.includes(rel)) return;
  list.push(rel);
  list.sort();
  if (list.length > MAX_SKIP_EXAMPLES) list.length = MAX_SKIP_EXAMPLES;
}

/**
 * A fingerprint of what decides whether a file is re-included or skipped by rule: the user's exclude globs (the `!` ones
 * too) and every .gitattributes file in the listing. When it changes, cached skips and re-includes must be re-evaluated.
 */
async function policyFingerprint(
  root: string,
  rels: string[],
  excludeGlobs: string[],
  links: Map<string, Promise<string | undefined>>,
): Promise<string> {
  const h = createHash('sha256');
  h.update(JSON.stringify([...excludeGlobs].sort()));
  for (const rel of rels.filter((r) => r === '.gitattributes' || r.endsWith('/.gitattributes')).sort()) {
    try {
      const abs = join(root, rel);
      if (await linksAway(abs, root, links)) continue;
      if (!(await lstat(abs)).isFile()) continue; // git ignores a linked .gitattributes
      h.update(`\0${rel}\0`).update(await readFile(abs));
    } catch {
      // Unreadable: it contributes nothing, as it did not to git either.
    }
  }
  return h.digest('hex');
}

export const isBinary = (buf: Buffer): boolean => buf.subarray(0, 8000).includes(0);

export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        const slash = glob[i + 2] === '/';
        re += slash ? '(?:.*/)?' : '.*';
        i += slash ? 2 : 1;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

/** Why git failed. Its words are read for this code only. */
function problemReasonOf(err: {
  code?: unknown;
  stderr?: string;
  reachesAway?: true;
  here?: boolean;
  notOwn?: boolean;
}): RepoProblem {
  if (err.code === 'ENOENT') return 'no-git';
  if (err.notOwn) return 'not-own';
  if (err.reachesAway) return err.here ? 'other' : 'remote';
  return err.stderr?.includes('dubious ownership') ? 'not-trusted' : 'other';
}

/** The files git lists for the folder, or why it could not list them. */
async function gitList(root: string, git: GitRunner): Promise<{ rels: string[] } | { reason: RepoProblem }> {
  try {
    const { stdout } = await git(
      'git',
      [...SAFE_GIT, '-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      {
        maxBuffer: GIT_LIST_MAX_BUFFER,
        // Untranslated messages, so that a failure can be told apart.
        env: { LC_ALL: 'C' },
      },
    );
    return { rels: [...new Set(stdout.split('\0').filter(Boolean))] };
  } catch (err) {
    // Git's message can name folders and files: it is read for the code and goes no further.
    return { reason: problemReasonOf(err as Parameters<typeof problemReasonOf>[0]) };
  }
}

const folded = (rel: string): string => rel.normalize('NFC').toLowerCase();

/** Whether `listed` is the file at `real` itself, and no link to it. */
async function isSameFile(
  listed: string,
  real: string,
  root: string,
  links: Map<string, Promise<string | undefined>>,
): Promise<boolean> {
  if (await linksAway(listed, root, links)) return false;
  const [a, b] = await Promise.all([listed, real].map((p) => lstat(p, { bigint: true }).catch(() => undefined)));
  return a !== undefined && b !== undefined && a.ino === b.ino && a.dev === b.dev;
}

/** True when nothing exists at `abs`: the error was "no such file" and not even a link is there. */
async function isMissing(abs: string, err: unknown): Promise<boolean> {
  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return false;
  return lstat(abs).then(
    () => false,
    () => true,
  );
}

const insideGitRepo = (root: string): boolean => selfAndAncestors(root).some((d) => existsSync(join(d, '.git')));

/** What says that one file or folder cannot be opened: locked by another program, not permitted, or gone since it was listed. */
export const CANNOT_OPEN: ReadonlySet<string> = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOENT']);

/**
 * Files under a folder that isn't a git repo. A subfolder with its own .git is a separate project: listed as "<dir>/". A
 * subfolder that cannot be listed goes to `closed`, ending in "/"; the folder itself must be readable.
 */
async function walk(root: string, closed: string[], dir = root, out: string[] = []): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((err: unknown) => {
    const code = errorCode(err) ?? '';
    if (dir === root || !CANNOT_OPEN.has(code)) throw err;
    if (code !== 'ENOENT') closed.push(`${relative(root, dir).split(sep).join('/')}/`);
    return [];
  });
  const names = entries.map((e) => e.name);
  for (const e of entries) {
    if (WALK_IGNORE.has(e.name) || (e.isDirectory() && isBuildOutputDir(e.name, names))) continue;
    const p = join(dir, e.name);
    const rel = relative(root, p).split('\\').join('/');
    if (e.isDirectory()) {
      const dotGit = join(p, '.git');
      if ((await linksAway(dotGit, root)) || existsSync(dotGit)) out.push(`${rel}/`);
      else await walk(root, closed, p, out); // links to folders are not followed
    } else if (e.isFile() || e.isSymbolicLink()) out.push(rel);
  }
  return out;
}

/**
 * Whether a link may be read through its target, as far as the listing goes. With a git listing (`listed`, the paths git
 * lists) the target must be one of them, so a link cannot reach `.git`, a git-ignored file or anything else git leaves out.
 * With no listing (a folder walked without git) the target's path must not pass through a folder the walk ignores.
 */
export function linkTargetSkip(
  targetRel: string,
  listed: ReadonlySet<string> | undefined,
): 'link-target-unlisted' | 'link-target-ignored' | null {
  if (listed) return listed.has(targetRel) ? null : 'link-target-unlisted';
  return targetRel.split('/').some((part) => WALK_IGNORE.has(part)) ? 'link-target-ignored' : null;
}

/** Whether the user's exclude globs cover a path (a glob also covers everything under a folder it names; `!` patterns are not applied). */
export function userExcluder(excludeGlobs: string[]): (rel: string) => boolean {
  const user = excludeGlobs.filter((g) => !g.startsWith('!')).map((g) => globToRegExp(g.replace(/\/+$/, '')));
  return (rel) => {
    const parts = rel.split('/');
    return parts.some((_, i) => user.some((re) => re.test(parts.slice(0, i + 1).join('/'))));
  };
}

/** The project's working tree: tracked and new files (git rules), minus secrets, huge files, user exclusions and anything that resolves outside the project. */
export async function listRepoFiles(
  root: string,
  excludeGlobs: string[] = [],
  /** How git is run; the real git unless a test answers the calls itself. */
  git: GitRunner = runGit,
): Promise<{
  files: RepoFile[];
  skipped: Record<string, number>;
  skippedExamples: Record<string, string[]>;
  tooLarge: string[];
  /** See policyFingerprint. */
  policy: string;
  /** What is there and could not be opened, files and folders (ending in "/"): what was read of it before stays. */
  unread: string[];
  /** True when git gave the list: only then can a file of it be missing. */
  fromGit: boolean;
  problem?: string;
  problemReason?: RepoProblem;
}> {
  const rootReal = await realpath(root);
  const listed = await gitList(root, git);
  const closed: string[] = [];
  let rels: string[];
  if ('rels' in listed) rels = listed.rels;
  else if (insideGitRepo(root)) {
    // Walking would pull in what git ignores (local settings, private notes): index no code and say why.
    return {
      files: [],
      skipped: {},
      skippedExamples: {},
      tooLarge: [],
      policy: '',
      unread: [],
      fromGit: true,
      problem: `git could not read this repo (${listed.reason})`,
      problemReason: listed.reason,
    };
  } else rels = await walk(root, closed); // not a git repo
  // A glob also excludes everything under a folder it names: "private" and "private/" cover private/notes.md.
  // A "!" pattern re-includes a path that the type rules would skip; it never re-includes a secret.
  const toRegExp = (g: string): RegExp => globToRegExp(g.replace(/\/+$/, ''));
  const reincludes = excludeGlobs.filter((g) => g.startsWith('!') && g.length > 1).map((g) => toRegExp(g.slice(1)));
  const excluded = userExcluder(excludeGlobs);
  const files: RepoFile[] = [];
  const tooLarge: string[] = [];
  const skipped: Record<string, number> = {};
  const skippedExamples: Record<string, string[]> = {};
  // A folder with a build-output name is output when its parent holds a manifest of an ecosystem that builds there. The project's own ignore
  // rules are already applied by the git listing, and a file git tracks in a folder its rules ignore is source (the project put it there).
  const filesIn = new Map<string, string[]>();
  for (const rel of rels) {
    const parts = rel.split('/');
    const dir = parts.slice(0, -1).join('/');
    (filesIn.get(dir) ?? filesIn.set(dir, []).get(dir))?.push(parts[parts.length - 1]);
  }
  const byManifest = (dir: string): boolean => {
    const cut = dir.lastIndexOf('/');
    return isBuildOutputDir(dir.slice(cut + 1), filesIn.get(cut < 0 ? '' : dir.slice(0, cut)) ?? []);
  };
  let current = '';
  const skip = (why: string): void => {
    skipped[why] = (skipped[why] ?? 0) + 1;
    addSkipExample(skippedExamples, why, current);
  };
  // A path is stored, searched and (in the project map) sent: one that holds a credential is left out whole, not stored redacted.
  const verdicts = await pathVerdicts(rels, excluded);
  const { marks, reincluded } =
    'rels' in listed
      ? await linguistMarks(root, rels, attrRunnerOver(git))
      : { marks: new Map<string, 'generated' | 'vendored'>(), reincluded: new Set<string>() };
  /** Why the path rules skip a path (type rules, marks, documentation), or null. */
  const policyReason = (p: string): string | null => {
    // Order: documentation first, then .gitattributes marks, then the path rules.
    let policy = pathSkip(p, byManifest);
    if (policy !== 'documentation') {
      // -linguist-vendored / -linguist-generated re-includes a file the path rules would skip.
      policy = marks.get(p) ?? (reincluded.has(p) ? null : policy);
    }
    // Documentation is never re-included, not even by a `!` pattern: prose docs are not used.
    return policy && (policy === 'documentation' || !isReincluded(p, reincludes)) ? policy : null;
  };
  // git lists a nested repository or submodule as "dir/": a target is spelled without the slash.
  const listedSet = 'rels' in listed ? new Set(rels.map((r) => r.replace(/\/$/, ''))) : undefined;
  const spelled = new Map([...(listedSet ?? [])].map((r) => [folded(r), r]));
  const links = new Map<string, Promise<string | undefined>>();
  const unread = [...closed];
  for (current of closed) skip('unreadable');
  for (const [i, rel] of rels.entries()) {
    current = rel;
    if (verdicts[i] !== 'ok') {
      skip(verdicts[i]);
      continue;
    }
    const policy = policyReason(rel);
    if (policy) {
      skip(policy);
      continue;
    }
    const abs = join(root, rel);
    try {
      if (await linksAway(abs, root, links)) {
        skip('link-outside-project');
        continue;
      }
      const real = await realpath(abs);
      if (!isInside(real, rootReal)) {
        skip('link-outside-project');
        continue;
      }
      // A link is read through its target, so the target's own path gets every check the link's path got: a link with an innocent name
      // must not reach a secret, an excluded or a skipped file. A target path that cannot be told from the root is skipped.
      const targetRel = relative(rootReal, real).split(sep).join('/');
      if (targetRel === '' || /^\.\.(\/|$)/.test(targetRel) || isAbsolute(targetRel)) {
        skip('link-outside-project');
        continue;
      }
      if (targetRel !== rel) {
        // Git can list a file under other capitals or another Unicode form than the disk keeps: it is the same file where
        // the listed name is that very file, which on a disk that keeps the two apart it is not.
        const known = listedSet?.has(targetRel) ? undefined : spelled.get(folded(targetRel));
        const same = known !== undefined && (await isSameFile(join(root, known), real, root, links));
        const notListed = linkTargetSkip(same ? known : targetRel, listedSet);
        if (notListed) {
          skip(notListed);
          continue;
        }
        const [verdict] = await pathVerdicts([targetRel], excluded);
        const targetPolicy = verdict === 'ok' ? policyReason(targetRel) : verdict;
        if (targetPolicy) {
          skip(targetPolicy);
          continue;
        }
      }
      const s = await stat(abs);
      if (!s.isFile()) {
        if (s.isDirectory()) skip('nested-repo'); // git lists a nested repository or submodule as a folder
        continue;
      }
      if (s.size > WINDOW_READ_MAX) {
        skip('too-large');
        tooLarge.push(rel);
        continue;
      }
      files.push({
        abs,
        rel,
        size: s.size,
        mtimeMs: s.mtimeMs,
        ...(reincluded.has(rel) || isReincluded(rel, reincludes) ? { reincluded: true } : {}),
      });
    } catch (err) {
      // git lists the file but nothing is there: told apart from a file that cannot be read. Why it is gone is not known.
      // A link whose target is gone still exists as a link, so it is not counted missing. A folder that git did not list is only walked, so nothing in it can be missing.
      if ('rels' in listed && (await isMissing(abs, err))) skip(MISSING_ON_DISK);
      else {
        skip('unreadable');
        if (errorCode(err) !== 'ENOENT') unread.push(rel);
      }
    }
  }
  return {
    files,
    skipped,
    skippedExamples,
    tooLarge,
    policy: await policyFingerprint(root, rels, excludeGlobs, links),
    unread,
    fromGit: 'rels' in listed,
  };
}
