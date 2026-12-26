import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';
import { text } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { isInside } from './paths';

// On Windows git opens a path that begins with two slashes on another computer, and signs in there with the user's name.
// A project's repository can name such a path and git has no switch against it. Git reads its own settings files here.
// A link in the project can lead there too, for git and for whatever else reads the file: `linksAway`.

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

/** A refusal; `here` marks one that is not about another computer. */
class Away extends Error {
  constructor(readonly here = false) {
    super();
  }
}

/** `path` as git takes it from a file in `base`; a throw when it is on another computer. */
function near(base: string, path: string): string {
  // A drive letter with no slash is taken from the folder git runs in, not from the file that names it.
  if (AWAY.test(path)) throw new Away();
  if (/^.:(?![\\/])/s.test(path)) throw new Away(true);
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
  if (((await statOf(project, file))?.size ?? 0) > MAX_BYTES) throw new Away(true);
  return readFile(file, 'utf8').catch(() => undefined);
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
    if (files.size > MAX_FILES) throw new Away(true);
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
    e.syscall?.startsWith('spawn') ? { stdout: '' } : Promise.reject(new Away(true)),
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
      if ((await real(tree)) !== (await real(folder))) throw new Away(true);
    }
    if (!key.startsWith('include')) continue;
    const path = value.replace(/^:\(optional\)/, '');
    if (ELSEWHERE.test(path)) throw new Away(true);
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
  await follow([join(common, 'objects')], async (objects) =>
    ((await read(project, join(objects, 'info', 'alternates'))) ?? '')
      .split(/\r?\n/)
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => {
        // Git reads a line in quotes as C text, where any byte can be written as a number: it is not read here.
        if (line.startsWith('"') && line.includes('\\')) throw new Away(true);
        return near(objects, line.replace(/^"|"$/g, ''));
      }),
  );
  // `git worktree list` opens what each of these names.
  await stays(project, join(common, 'worktrees'));
  const worktrees = await readdir(join(common, 'worktrees')).catch(() => []);
  if (worktrees.length > MAX_WORKTREES) throw new Away(true);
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

/** Why git is not to be run: it would be led to another computer, or what it would follow is not taken for another reason. */
export type Refusal = 'away' | 'here';

const held = new Map<string, { until: number; refusal: Promise<Refusal | false> }>();

/** The outcome of one look, kept for a minute: a sync asks before each of thousands of calls. */
function once(key: string, look: () => Promise<void>): Promise<Refusal | false> {
  const hit = held.get(key);
  if (hit && hit.until > Date.now()) return hit.refusal;
  const refusal = look().then(
    () => false as const,
    (e: unknown) => (e instanceof Away ? (e.here ? 'here' : 'away') : Promise.reject(e)),
  );
  held.set(key, { until: Date.now() + HELD_MS, refusal });
  return refusal;
}

/**
 * Whether git, run in `root`, must not be run because of where what a repository says would lead it; `others` is for the
 * command that lists new files. Never for a project that itself lies on a path of another computer: its history is read as
 * before.
 */
export async function reachesAway(root: string, others: boolean): Promise<Refusal | false> {
  if (ON_SHARE.test(root)) return false;
  const dir = resolve(root);
  return (await once(dir, () => above(dir))) || (others && (await once(`${dir}\0others`, () => below(dir))));
}
