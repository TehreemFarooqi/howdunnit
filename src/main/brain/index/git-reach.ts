import { execFile } from 'node:child_process';
import { constants, createReadStream } from 'node:fs';
import { access, lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { text } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { LOCAL_ONLY, SAFE_GIT } from './git-settings';
import { isInside } from './paths';

// On Windows git opens a path that begins with two slashes on another computer, and signs in there with the user's name.
// A project's repository can name such a path and git has no switch against it. Git reads its own settings files here.
// A link in the project can lead there too, for git and for whatever else reads the file: `linksAway`.
// On every platform git reads only a repository that is the project's own: `reachesOut`.

const execFileAsync = promisify(execFile);

/** Git also takes such a path behind `:(optional)` and `%(prefix)`. */
const AWAY = /(?:^|\))[\\/][\\/?]/;
/** A project that lies on another computer itself; `\\?\C:\` is a long path of this one. */
const ON_SHARE = /^[\\/]{2}(?![?.][\\/]+[A-Za-z]:)/;
/** The settings whose value git opens as a path. */
const OPENED =
  /^(?:include(?:if\..*)?\.path|core\.(?:worktree|excludesfile|attributesfile|hookspath)|blame\.ignorerevsfile|mailmap\.file|diff\.orderfile)$/s;
/** Where the refs are kept, `<format>://<path>`: git opens the path. */
const REFS = 'extensions.refstorage';
/** An include git resolves against where it is installed or another user's folder. */
const ELSEWHERE = /^(?:%\(|~(?![\\/]))/;
/** The most read of one file, of git's answer about one, and of files followed; past any counts as away. */
const [MAX_BYTES, MAX_ANSWER, MAX_FILES, MAX_WORKTREES, HELD_MS] = [1 << 20, 16 << 20, 100, 1000, 60_000];

/** The most entries of a git folder's objects and refs looked at; past it counts as not followed. */
const MAX_ENTRIES = 200_000;

/** A refusal, and why. */
class Away extends Error {
  constructor(readonly why: Refusal = 'away') {
    super();
  }
}

/** A text git reads a path from, whole: git stops at a NUL, so what stands behind one would not be what is looked at. */
function whole(text: string): string {
  if (text.includes('\0')) throw new Away('here');
  return text;
}

/** `path` as git takes it from a file in `base`; a throw when it is on another computer. */
function near(base: string, path: string): string {
  // A drive letter with no slash is taken from the folder git runs in, not from the file that names it.
  if (AWAY.test(path)) throw new Away();
  if (/^.:(?![\\/])/s.test(path)) throw new Away('here');
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : resolve(base, path);
}

/**
 * Asked before anything here opens or resolves a path: a throw when a link on the way leads to another computer. The
 * folders `project` itself lies in are the user's own way to it, so only links below what a path shares with them count.
 */
async function stays(project: string, path: string): Promise<void> {
  let base = project;
  while (!isInside(path, base) && dirname(base) !== base) base = dirname(base);
  if (await linksAway(path, base)) throw new Away();
}

async function statOf(project: string, file: string) {
  await stays(project, file);
  return stat(file).catch(() => undefined);
}

/** The text of a file, or undefined where there is none to read. */
async function read(project: string, file: string): Promise<string | undefined> {
  if (((await statOf(project, file))?.size ?? 0) > MAX_BYTES) throw new Away('here');
  const text = await readFile(file, 'utf8').catch(() => undefined);
  return text === undefined ? undefined : whole(text);
}

const real = async (path: string): Promise<string> => (await realpath(path).catch(() => path)).toLowerCase();
const oneLine = (text: string): string => text.replace(/(?<![\r\n])[\r\n]+$/, '');
/** The folder a `.git` in `dir` stands for: itself, or where its one line leads. */
async function gitDirOf(project: string, dir: string): Promise<string | undefined> {
  const link = await read(project, join(dir, '.git'));
  if (link === undefined) return join(dir, '.git');
  return link.startsWith('gitdir: ') ? near(dir, oneLine(link.slice(8))) : undefined;
}

async function commonOf(project: string, gitDir: string): Promise<string> {
  const common = await read(project, join(gitDir, 'commondir'));
  return common === undefined ? gitDir : near(gitDir, oneLine(common));
}

/** Follows the files that `next` names, each once. */
async function follow(first: string[], next: (file: string) => Promise<string[]>): Promise<void> {
  const files = new Set(first);
  for (const file of files) {
    for (const found of await next(file)) files.add(found);
    if (files.size > MAX_FILES) throw new Away('here');
  }
}

/** The files one settings file includes; a throw when a value leads elsewhere. `folder`: see `check`. */
async function included(project: string, file: string, folder?: string): Promise<string[]> {
  if (!(await statOf(project, file))?.isFile()) return [];
  // `GIT_DIR` names what cannot exist, so that git looks for no repository.
  const env = { ...process.env, GIT_DIR: join(file, 'none') };
  const args = ['config', '--file', file, '--no-includes', '--list', '-z'];
  const options = { maxBuffer: MAX_ANSWER, timeout: HELD_MS, windowsHide: true, env };
  // A git that could not be started opens nothing; one that ends over a file would stop there too.
  const { stdout } = await execFileAsync('git', args, options).catch((e: NodeJS.ErrnoException) =>
    e.syscall?.startsWith('spawn') ? { stdout: '' } : Promise.reject(new Away('here')),
  );
  const paths: string[] = [];
  for (const entry of stdout.split('\0')) {
    const at = entry.indexOf('\n');
    const [key, value] = [entry.slice(0, at), entry.slice(at + 1)];
    if (at < 0 || !(key === REFS || OPENED.test(key))) continue;
    const opened = key === REFS ? value.replace(/^[^:]*:\/\//, '') : value;
    if (AWAY.test(opened)) throw new Away();
    // Git lists the folder a repository names here as the project; a junction or `subst` is the same folder.
    if (key === 'core.worktree' && folder) {
      const tree = resolve(dirname(file), value);
      await stays(project, tree);
      // A git folder outside the project that names another work tree is that tree's.
      if ((await real(tree)) !== (await real(folder))) throw new Away(isInside(file, folder) ? 'here' : 'not-own');
    }
    if (!key.startsWith('include')) continue;
    const path = value.replace(/^:\(optional\)/, '');
    if (ELSEWHERE.test(path)) throw new Away('here');
    paths.push(near(dirname(file), path));
  }
  return paths;
}

async function check(project: string, gitDir: string, folder: string): Promise<void> {
  const common = await commonOf(project, gitDir);
  const own = [join(common, 'config'), join(gitDir, 'config.worktree')];
  // Git takes `core.worktree` from the first only in a git folder that is its own common folder.
  const named = common === gitDir ? own : own.slice(1);
  await follow(own, (file) => included(project, file, named.includes(file) ? folder : undefined));
  // `git worktree list` opens what each of these names.
  await stays(project, join(common, 'worktrees'));
  const worktrees = await readdir(join(common, 'worktrees')).catch(() => []);
  if (worktrees.length > MAX_WORKTREES) throw new Away('here');
  for (const name of worktrees)
    near(common, oneLine((await read(project, join(common, 'worktrees', name, 'gitdir'))) ?? ''));
}

/** A path that names another computer; `\\?\C:\` and `\\?\Volume{…}` are of this one. */
export const ON_ANOTHER_COMPUTER = /^[\\/]{2}(?![?.][\\/]+(?:[A-Za-z]:|Volume\{))/;
/** The most links followed one after another; Windows gives up at this many. Past it counts as away. */
const MAX_HOPS = 63;

/**
 * Whether following `path` would lead to another computer, on Windows: asked before anything opens or resolves a path the
 * project decides, since that alone contacts the computer. Reads the text of each link, hop by hop, of the folders below
 * `root` too; `root` itself is the folder the user chose. `seen` shares what was read between the paths of one listing.
 */
export async function linksAway(
  path: string,
  root: string,
  seen = new Map<string, Promise<string | undefined>>(),
): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  const textOf = (at: string): Promise<string | undefined> => {
    let text = seen.get(at);
    if (!text) seen.set(at, (text = readlink(at).catch(() => undefined)));
    return text;
  };
  let next = resolve(path);
  for (let hops = 0; hops <= MAX_HOPS; hops++) {
    let at = isInside(next, root) ? resolve(root) : parse(next).root;
    const parts = relative(at, next).split(sep).filter(Boolean);
    let to: string | undefined;
    while (to === undefined && parts.length > 0) {
      at = join(at, parts.shift()!);
      to = await textOf(at);
    }
    if (to === undefined) return false;
    next = resolve(dirname(at), to, ...parts);
    // A project opened from a share may name itself in full.
    if (ON_ANOTHER_COMPUTER.test(to) && !isInside(next, root)) return true;
  }
  return true;
}

/** Every repository from `root` upwards: git goes on past a folder that turns out to be none. */
async function above(root: string): Promise<void> {
  for (let dir = root; ; dir = dirname(dir)) {
    const linked = (await statOf(root, join(dir, '.git'))) ? await gitDirOf(root, dir) : undefined;
    if (linked !== undefined) await check(root, linked, dir);
    // A repository without a `.git` begins its `HEAD` so; git reads no more than this. A `HEAD` that is a link git does
    // not follow, so one that leads away is left alone.
    const head = await stays(root, join(dir, 'HEAD'))
      .then(() => text(createReadStream(join(dir, 'HEAD'), { end: 255 })))
      .catch(() => '');
    if (/^(?:ref:|[0-9a-f]{40})/i.test(head)) await check(root, dir, dir);
    if (dirname(dir) === dir) return;
  }
}

/** Every `.git` further down, which the listing of new files follows: where it leads, not its settings. */
async function below(root: string): Promise<void> {
  const todo = [root];
  const look = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (entry.name.toLowerCase() === '.git') {
        const gitDir = await gitDirOf(root, dir);
        if (gitDir !== undefined) await commonOf(root, gitDir);
      } else if (entry.isDirectory()) todo.push(join(dir, entry.name));
    }
  };
  while (todo.length > 0) await Promise.all(todo.splice(-16).map(look));
}

/** The text of a file git reads to find a repository; undefined where there is none. */
const textOf = async (file: string): Promise<string | undefined> => {
  const text = await readFile(file, 'utf8').catch(() => undefined);
  return text === undefined ? undefined : oneLine(whole(text));
};

/** Whether both name one folder or file on the disk, however each is written. */
async function same(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map((path) => stat(path, { bigint: true }).catch(() => undefined)));
  return x !== undefined && y !== undefined && x.dev === y.dev && x.ino === y.ino;
}

const onDisk = (path: string): Promise<string> => realpath(path).catch(() => path);

/**
 * Where `value`, written in a file in `base`, leads: the system is asked about the path as it is written, so that a link
 * before a `..` is followed as the system follows it. A path that leads nowhere is tidied as text.
 */
const follows = (base: string, value: string): Promise<string> =>
  realpath(isAbsolute(value) ? value : `${base}/${value}`).catch(() => resolve(base, value));

/** What git prints; undefined where it ends with a code of its own or could not be started. Nothing else is an answer. */
async function printed(args: string[], env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const options = { maxBuffer: MAX_BYTES, timeout: HELD_MS, windowsHide: true, env };
  const said = await execFileAsync('git', args, options).catch((e: NodeJS.ErrnoException & { code?: unknown }) => {
    if (typeof e.code === 'number' || e.syscall?.startsWith('spawn')) return undefined;
    throw new Away('here');
  });
  return said && oneLine(said.stdout);
}

/** The last value of `key` in the settings file `file`, as git reads it there: in any letter case, without includes. */
const setting = (file: string, key: string): Promise<string | undefined> =>
  // `GIT_DIR` names what cannot exist, so that git looks for no repository.
  printed(['config', '--file', file, '--no-includes', '--get', key], { ...process.env, GIT_DIR: join(file, 'none') });

/** The folder `core.worktree` names in the settings of the git folder `gitDir`, as a submodule's does. */
async function workTreeOf(gitDir: string): Promise<string | undefined> {
  // Git moves the setting to the settings of the worktree when a sparse checkout is set up.
  for (const file of ['config.worktree', 'config']) {
    const value = await setting(join(gitDir, file), 'core.worktree');
    if (value) return follows(gitDir, value);
  }
  return undefined;
}

/**
 * Whether the git folder outside `top` says that `top` is its own: a linked worktree's folder names the worktree's
 * `.git`, and a submodule's git folder names its work tree.
 */
async function pointsBack(top: string, gitDir: string, common: string): Promise<boolean> {
  if (await same(dirname(await onDisk(gitDir)), join(common, 'worktrees'))) {
    const named = await textOf(join(gitDir, 'gitdir'));
    // The folders are compared, not the two `.git` files: a `.git` that is a link to another worktree's is the same file.
    return named !== undefined && (await same(await follows(gitDir, dirname(named)), top));
  }
  const tree = (await same(gitDir, common)) ? await workTreeOf(gitDir) : undefined;
  return tree !== undefined && (await same(tree, top));
}

/** Where `path` of the git folder `common` leads; a throw when that is out of the folder. */
async function keptAt(common: string, path: string): Promise<string | undefined> {
  await stays(common, path);
  const to = await realpath(path).catch(() => undefined);
  if (to !== undefined && !isInside(to, common)) throw new Away('not-own');
  return to;
}

/**
 * A throw when a link anywhere below `start` leads out of the git folder `common`. A link that stays is walked on like the
 * folder it names. Only links cost a call of their own.
 */
async function linksStay(common: string, start: string): Promise<void> {
  const todo = [(await keptAt(common, start)) ?? start];
  const seen = new Set(todo);
  let entries = 0;
  const look = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (++entries > MAX_ENTRIES) throw new Away('here');
      let at = join(dir, entry.name);
      let folder = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        const to = await keptAt(common, at);
        if (to === undefined) continue;
        at = to;
        folder = (await stat(to).catch(() => undefined))?.isDirectory() ?? false;
      }
      if (folder && !seen.has(at)) {
        seen.add(at);
        todo.push(at);
      }
    }
  };
  while (todo.length > 0) await Promise.all(todo.splice(-16).map(look));
}

/**
 * A throw when the history of `top`, kept in `gitDir` and `common`, would be read from a repository that is not its own: a
 * git folder outside `top` that does not point back at it, a `HEAD`, objects or refs taken from outside that git folder,
 * or settings that name another folder of objects or another place for the refs.
 */
async function belongs(top: string, gitDir: string, common: string): Promise<void> {
  const [folder, own, kept] = await Promise.all([top, gitDir, common].map(onDisk));
  const apart = !isInside(own, folder) || !isInside(kept, folder);
  if (apart && !(await pointsBack(top, gitDir, common))) throw new Away('not-own');
  // A `HEAD` that is a link names its branch by the link's text, or is read through it.
  const head = join(own, 'HEAD');
  await stays(own, head);
  const to = await realpath(head).catch(() => undefined);
  if (to !== undefined && !isInside(to, own) && !isInside(to, kept)) throw new Away('not-own');
  await keptAt(kept, join(kept, 'packed-refs'));
  for (const part of ['objects', 'refs', 'reftable']) await linksStay(kept, join(kept, part));
  // Git reads a line of alternates in more than one way, so none is followed. Read after the walk, which has seen to it
  // that the file is no link out of the git folder.
  const alternates = (await textOf(join(kept, 'objects', 'info', 'alternates'))) ?? '';
  if (alternates.split('\n').some((line) => line && !line.startsWith('#'))) throw new Away('not-own');
  // A plain word names a form of the refs; anything else holds a place to read them from.
  const refs = await setting(join(kept, 'config'), REFS);
  if (refs !== undefined && !/^\w*$/.test(refs)) throw new Away('not-own');
}

/** The common folder of `gitDir`, as its `commondir` says. */
async function namedCommon(gitDir: string): Promise<string> {
  const named = await textOf(join(gitDir, 'commondir'));
  return named === undefined ? gitDir : follows(gitDir, named);
}

const there = (path: string) => lstat(path).catch(() => undefined);

/** Whether git takes the `HEAD` of `gitDir` for one: a link to a ref, or a file that names a ref or a commit. */
async function hasHead(gitDir: string): Promise<boolean> {
  const head = join(gitDir, 'HEAD');
  if ((await there(head))?.isSymbolicLink()) return /^refs[\\/]/.test(await readlink(head).catch(() => ''));
  return /^(?:ref:\s*refs\/|[0-9a-f]{40})/i.test((await textOf(head)) ?? '');
}

/** Whether git can go into the folder at `path`. */
const enters = async (path: string): Promise<boolean> =>
  ((await stat(path).catch(() => undefined))?.isDirectory() ?? false) &&
  access(path, constants.X_OK).then(
    () => true,
    () => false,
  );

/** A folder and the git folder found for it. */
interface Found {
  dir: string;
  gitDir: string;
}

/**
 * From `root` upwards, as git looks for the repository, as far as the first one that is whole; each on the way is asked
 * whether it belongs. Returns what this look takes the repository to be.
 */
async function ownAbove(root: string): Promise<Found | undefined> {
  for (let dir = root; ; dir = dirname(dir)) {
    const dotGit = join(dir, '.git');
    // Git reads a `.git` file through a link too.
    if ((await statOf(root, dotGit))?.isFile()) {
      const link = await textOf(dotGit);
      if (!link?.startsWith('gitdir: ')) return undefined;
      const gitDir = await follows(dir, link.slice(8));
      await belongs(dir, gitDir, await namedCommon(gitDir));
      return { dir, gitDir };
    }
    // The `.git` folder, then `dir` as a repository without one.
    for (const gitDir of [dotGit, dir]) {
      if (!(await there(join(gitDir, 'HEAD')))) continue;
      const common = await namedCommon(gitDir);
      await belongs(dir, gitDir, common);
      if ((await hasHead(gitDir)) && (await enters(join(common, 'objects'))) && (await enters(join(common, 'refs'))))
        return { dir, gitDir };
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/** The folders git says it uses; `top` is missing where there is no work tree around the folder it runs in. */
interface Said {
  gitDir: string;
  common: string;
  top?: string;
}

/**
 * Asks git which repository it uses for `root`, the way every later call is made: from the same folder, with the same
 * settings and environment, and with nothing that names the git folder, which would turn off git's own rule for a folder
 * that belongs to another user. `rev-parse` starts no program a project's settings name. Undefined when git names no
 * repository (none is there, git does not trust it, or git could not be started): it then reads nothing.
 */
async function gitsOwn(root: string, from: string): Promise<Said | undefined> {
  const env = { ...process.env, ...LOCAL_ONLY, LC_ALL: 'C' };
  const ask = async (what: string) => (await printed([...SAFE_GIT, '-C', root, 'rev-parse', what], env)) || undefined;
  const [gitDir, common, top] = await Promise.all(
    ['--absolute-git-dir', '--git-common-dir', '--show-toplevel'].map(ask),
  );
  if (gitDir === undefined || common === undefined) return undefined;
  return { gitDir: await follows(from, gitDir), common: await follows(from, common), top };
}

/**
 * A throw when git, run in `root`, would read a repository that is not the project's own. The folders git itself names are
 * the ones judged, and they have to be the ones found here. False when git named none, so that it is asked again.
 */
async function ownRepository(root: string): Promise<boolean> {
  // Git goes up from the folder the system says it runs in, which for a link or a junction is where that leads.
  const from = await onDisk(root);
  const found = await ownAbove(from);
  const said = await gitsOwn(root, from);
  if (!said) return false;
  if (!found || !(await same(found.gitDir, said.gitDir))) throw new Away('not-own');
  // A work tree that does not hold the folder is another folder's.
  const top = said.top === undefined ? undefined : await onDisk(said.top);
  if (top !== undefined && !isInside(from, top)) throw new Away('not-own');
  await belongs(top ?? found.dir, said.gitDir, said.common);
  return true;
}

/**
 * Why git is not to be run: it would be led to another computer, it would read a git folder that is not the project's own,
 * or what it would follow is not taken for another reason.
 */
export type Refusal = 'away' | 'here' | 'not-own';

const held = new Map<string, { until: number; refusal: Promise<Refusal | false> }>();

/**
 * The outcome of one look, kept for a minute: a sync asks before each of thousands of calls. A look that resolves to
 * false is not kept.
 */
function once(key: string, look: () => Promise<boolean | void>): Promise<Refusal | false> {
  const hit = held.get(key);
  if (hit && hit.until > Date.now()) return hit.refusal;
  const refusal: Promise<Refusal | false> = look().then(
    (kept) => {
      if (kept === false) held.delete(key);
      return false as const;
    },
    (e: unknown) => (e instanceof Away ? e.why : Promise.reject(e)),
  );
  held.set(key, { until: Date.now() + HELD_MS, refusal });
  return refusal;
}

/** Whether git, run in `root`, must not be run because it would read a repository that does not belong to it. */
export async function reachesOut(root: string): Promise<Refusal | false> {
  const dir = resolve(root);
  return once(`${dir}\0own`, () => ownRepository(dir));
}

/**
 * Whether git, run in `root`, must not be run because of where what a repository says would lead it; `others` is for the
 * command that lists new files. Never for a project that itself lies on a path of another computer: its history is read as
 * before.
 */
export async function reachesAway(root: string, others: boolean): Promise<Refusal | false> {
  if (ON_SHARE.test(root)) return false;
  const dir = resolve(root);
  // From the folder as it is written, and from where a link or a junction on the way to it leads, as git goes up.
  const up = async (): Promise<void> => {
    await above(dir);
    const from = await onDisk(dir);
    if (from !== dir) await above(from);
  };
  return (await once(dir, up)) || (others && (await once(`${dir}\0others`, () => below(dir))));
}
