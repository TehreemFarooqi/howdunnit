import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { gitCommits, gitWorktrees, runGit } from '../../../../src/main/brain/index/git';
import { reachesOut } from '../../../../src/main/brain/index/git-reach';
import { pathKey } from '../../../../src/main/brain/index/paths';
import { listRepoFiles } from '../../../../src/main/brain/index/repo';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';
import { tempDir } from '../../../helpers/temp';

// A git folder that lies outside the project is read only when it points back at the project.

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    ['-c', 'user.name=A', '-c', 'user.email=a@example.test', '-c', 'maintenance.auto=false', ...args],
    { cwd, encoding: 'utf8', stdio: 'pipe' },
  ).trim();

/** A temp folder under the name git writes it by: the system's own may be a link or an 8.3 short name. */
const realTemp = (): string => realpathSync.native(tempDir('git-owned-'));

function repository(dir = join(realTemp(), 'repo'), ...init: string[]): string {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main', ...init);
  mkdirSync(join(dir, 'pkg'), { recursive: true });
  writeFileSync(join(dir, 'pkg', 'a.ts'), 'one\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'one');
  return dir;
}

/** A folder of files of its own whose `.git` file leads to `gitDir`. */
function pointingAt(gitDir: string): string {
  const dir = realTemp();
  writeFileSync(join(dir, '.git'), `gitdir: ${gitDir.replaceAll('\\', '/')}\n`);
  return dir;
}

const linkedWorktree = (main = repository()): string => {
  const tree = join(realTemp(), 'tree');
  git(main, 'worktree', 'add', '-q', tree);
  return tree;
};

function submodule(): string {
  const dir = repository();
  git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', repository(), 'sub');
  return join(dir, 'sub');
}

const clone = (...options: string[]): string => {
  const dir = join(realTemp(), 'copy');
  git(realTemp(), 'clone', '-q', ...options, repository(), dir);
  return dir;
};

/** A repository whose `part` of the git folder is a link to another repository's. */
function linkedPart(part: 'objects' | 'refs'): string {
  const dir = repository();
  rmSync(join(dir, '.git', part), { recursive: true, force: true });
  symlinkSync(join(repository(), '.git', part), join(dir, '.git', part), 'junction');
  return dir;
}

/** Windows makes links to files only for some accounts (Developer Mode or an administrator). */
function canLink(): boolean {
  try {
    symlinkSync('a', join(tempDir('can-link-'), 'b'), 'file');
    return true;
  } catch {
    return false;
  }
}

const slashed = (path: string): string => path.replaceAll('\\', '/');

/** A link to a folder, in place of what stands there; on Windows a junction. */
function linkFolder(at: string, to: string): void {
  rmSync(at, { recursive: true, force: true });
  mkdirSync(join(at, '..'), { recursive: true });
  symlinkSync(to, at, 'junction');
}

/** A repository whose git folder holds at `at` a link to the folder `to` of another repository. */
function holdingLink(at: string[], to: string[], ...init: string[]): string {
  const dir = repository(undefined, ...init);
  const other = repository(undefined, ...init);
  mkdirSync(join(other, '.git', ...to), { recursive: true });
  linkFolder(join(dir, '.git', ...at), join(other, '.git', ...to));
  return dir;
}

/** The same for a link to a file, which takes the place of the file there. */
function holdingFileLink(at: (dir: string) => string): string {
  const dir = repository();
  const other = repository();
  git(other, 'gc', '-q');
  const to = at(other);
  const from = join(dir, '.git', relative(join(other, '.git'), to));
  mkdirSync(join(from, '..'), { recursive: true });
  rmSync(from, { force: true });
  symlinkSync(to, from, 'file');
  return dir;
}

const packOf = (dir: string): string => {
  const pack = join(dir, '.git', 'objects', 'pack');
  return join(
    pack,
    readdirSync(pack).find((name) => name.endsWith('.pack'))!,
  );
};

const alternates = (dir: string): string => join(dir, '.git', 'objects', 'info', 'alternates');

/** Adds `lines` to the part of the settings that says how the refs are kept. */
function refsSettings(dir: string, lines: string): void {
  git(dir, 'config', 'core.repositoryformatversion', '1');
  appendFileSync(join(dir, '.git', 'config'), `[extensions]\n${lines}`);
}

async function notRead(root: string): Promise<string | undefined> {
  await expect(runGit('git', ['-C', root, 'rev-parse', 'HEAD'], { maxBuffer: 1024 })).rejects.toMatchObject({
    code: 128,
    reachesAway: true,
  });
  expect(await gitCommits(root)).toEqual([]);
  expect(await gitWorktrees(root)).toEqual([]);
  return (await listRepoFiles(root)).problemReason;
}

describe('a git folder that does not belong to the project', { timeout: REAL_GIT_LIMIT }, () => {
  it.each<[string, () => string]>([
    ['named by a .git file', () => pointingAt(join(repository(), '.git'))],
    [
      "named by a .git file: another folder's worktree",
      () => {
        const main = repository();
        linkedWorktree(main);
        return pointingAt(join(main, '.git', 'worktrees', 'tree'));
      },
    ],
    [
      'named by a .git file: one that says another folder is its own',
      () => {
        const other = repository();
        git(other, 'config', 'core.worktree', other);
        return pointingAt(join(other, '.git'));
      },
    ],
    [
      'named by commondir',
      () => {
        const dir = repository();
        writeFileSync(join(dir, '.git', 'commondir'), `${join(repository(), '.git').replaceAll('\\', '/')}\n`);
        return dir;
      },
    ],
    ['borrowed from by a shared clone', () => clone('--shared')],
    ['borrowed from by a reference clone', () => clone('--no-local', '--reference', repository())],
    [
      'borrowed from through another folder of objects',
      () => {
        const dir = repository();
        const near = join(dir, '.git', 'near', 'objects');
        mkdirSync(join(near, 'info'), { recursive: true });
        writeFileSync(join(near, 'info', 'alternates'), `${join(repository(), '.git', 'objects')}\n`);
        writeFileSync(join(dir, '.git', 'objects', 'info', 'alternates'), '../near/objects\n');
        return dir;
      },
    ],
    [
      'borrowed from by an alternate beside the git folder',
      () => {
        const dir = repository();
        mkdirSync(join(dir, 'near'));
        writeFileSync(join(dir, '.git', 'objects', 'info', 'alternates'), '../../near\n');
        return dir;
      },
    ],
    [
      'of a linked worktree moved by hand and not repaired',
      () => {
        const to = join(realTemp(), 'moved');
        renameSync(linkedWorktree(), to);
        return to;
      },
    ],
    ['linked to as its objects', () => linkedPart('objects')],
    ['linked to as its refs', () => linkedPart('refs')],
    ['linked to as its folder of packs', () => holdingLink(['objects', 'pack'], ['objects', 'pack'])],
    ['linked to as one of its folders of objects', () => holdingLink(['objects', 'ab'], ['objects', 'ab'])],
    ['linked to as its folder about objects', () => holdingLink(['objects', 'info'], ['objects', 'info'])],
    ['linked to as a folder of refs', () => holdingLink(['refs', 'heads'], ['refs', 'heads'])],
    ['linked to far down its refs', () => holdingLink(['refs', 'remotes', 'a', 'b'], ['refs', 'heads'])],
    ['linked to as its reftable', () => holdingLink(['reftable'], ['reftable'], '--ref-format=reftable')],
    [
      'linked to through a folder of its own that refs lead to',
      () => {
        const dir = repository();
        linkFolder(join(dir, '.git', 'near', 'heads'), join(repository(), '.git', 'refs', 'heads'));
        linkFolder(join(dir, '.git', 'refs', 'near'), join(dir, '.git', 'near'));
        return dir;
      },
    ],
    [
      'borrowed into a folder of objects that holds a link',
      () => {
        const dir = repository();
        mkdirSync(join(dir, '.git', 'near'));
        linkFolder(join(dir, '.git', 'near', 'pack'), join(repository(), '.git', 'objects', 'pack'));
        writeFileSync(alternates(dir), '../near\n');
        return dir;
      },
    ],
    [
      'found above a folder that only begins like one',
      () => {
        const dir = clone('--shared');
        mkdirSync(join(dir, 'inner', '.git'), { recursive: true });
        writeFileSync(join(dir, 'inner', '.git', 'HEAD'), 'ref: refs/heads/main\n');
        return join(dir, 'inner');
      },
    ],
    [
      'named by commondir in a folder that says the project is its work tree',
      () => {
        const dir = realTemp();
        const made = join(realTemp(), 'made');
        mkdirSync(made);
        writeFileSync(join(made, 'HEAD'), 'ref: refs/heads/main\n');
        writeFileSync(join(made, 'commondir'), `${slashed(join(repository(), '.git'))}\n`);
        writeFileSync(join(made, 'config.worktree'), `[core]\n\tworktree = ${slashed(dir)}\n`);
        writeFileSync(join(dir, '.git'), `gitdir: ${slashed(made)}\n`);
        return dir;
      },
    ],
    [
      'borrowed from by a folder of its own git folder',
      () => {
        const dir = repository();
        mkdirSync(join(dir, '.git', 'near'));
        writeFileSync(alternates(dir), '../near\n');
        return dir;
      },
    ],
    [
      'told to borrow from a folder that is not there',
      () => {
        const dir = repository();
        writeFileSync(alternates(dir), '../none\n');
        return dir;
      },
    ],
    [
      'told to borrow by a quoted line',
      () => {
        const dir = repository();
        mkdirSync(join(dir, '.git', 'near'));
        writeFileSync(alternates(dir), '"../\\156ear"\n');
        return dir;
      },
    ],
    [
      'linked to as a folder of any name among its objects',
      () => holdingLink(['objects', 'near'], ['objects', 'pack']),
    ],
    ['linked to far down among its objects', () => holdingLink(['objects', 'near', 'a', 'b'], ['objects', 'pack'])],
    [
      'told to keep its refs in another place',
      () => {
        const dir = repository();
        refsSettings(dir, `\trefStorage = files://${slashed(join(repository(), '.git'))}\n`);
        return dir;
      },
    ],
    [
      'told so in other letters',
      () => {
        const dir = repository();
        appendFileSync(join(dir, '.git', 'config'), '[EXTENSIONS]\n\tREFSTORAGE = reftable://near\n');
        return dir;
      },
    ],
    [
      'told so by the last of two lines',
      () => {
        const dir = repository();
        refsSettings(dir, '\trefStorage = files\n\trefStorage = files://near\n');
        return dir;
      },
    ],
  ])('is not read: %s', async (_what, make) => {
    expect(await notRead(make())).toBe('not-own');
  });

  // No `.git` to list the files by: the folder is asked about as git would be run in it.
  it('is not given to git: borrowed by a repository without a .git', async () => {
    const dir = join(realTemp(), 'bare.git');
    git(realTemp(), 'clone', '-q', '--bare', '--shared', repository(), dir);
    expect(await reachesOut(dir)).toBe('not-own');
    expect(await gitCommits(dir)).toEqual([]);
  });

  // No `.git` on the way as the path is written, so only git's own look upwards is asked about.
  it('gives no history through a junction into a folder below the top of such a repository', async () => {
    const link = join(realTemp(), 'link');
    symlinkSync(join(clone('--shared'), 'pkg'), link, 'junction');
    expect(await reachesOut(link)).toBe('not-own');
    expect(await gitCommits(link)).toEqual([]);
  });

  it.runIf(canLink()).each<[string, () => string]>([
    ['a link to its packed refs', () => holdingFileLink((other) => join(other, '.git', 'packed-refs'))],
    ['a link to a pack', () => holdingFileLink(packOf)],
    [
      'a link to a single object',
      () => {
        const dir = repository();
        const other = repository();
        writeFileSync(join(other, 'pkg', 'b.ts'), 'two\n');
        git(other, 'add', '-A');
        git(other, 'commit', '-qm', 'two');
        const id = git(other, 'rev-parse', 'HEAD');
        const at = (repo: string) => join(repo, '.git', 'objects', id.slice(0, 2), id.slice(2));
        mkdirSync(join(at(dir), '..'), { recursive: true });
        symlinkSync(at(other), at(dir), 'file');
        return dir;
      },
    ],
    [
      'a link to a pack in a folder written PACK',
      () => {
        const dir = holdingFileLink(packOf);
        const pack = join(dir, '.git', 'objects', 'pack');
        renameSync(pack, `${pack}-1`);
        renameSync(`${pack}-1`, join(dir, '.git', 'objects', 'PACK'));
        return dir;
      },
    ],
    [
      'a .git file that is itself a link',
      () => {
        const dir = realTemp();
        const line = join(realTemp(), 'line');
        writeFileSync(line, `gitdir: ${slashed(join(repository(), '.git'))}\n`);
        symlinkSync(line, join(dir, '.git'), 'file');
        return dir;
      },
    ],
    [
      'a link to a file of any name among its objects',
      () => {
        const dir = repository();
        const other = repository();
        git(other, 'gc', '-q');
        mkdirSync(join(dir, '.git', 'objects', 'near'));
        symlinkSync(packOf(other), join(dir, '.git', 'objects', 'near', 'x'), 'file');
        return dir;
      },
    ],
  ])('is not read: %s', async (_what, make) => {
    expect(await notRead(make())).toBe('not-own');
  });
});

/** A folder with a `.git` that git takes for none: its `HEAD` says nothing, with folders for objects and refs. */
function brokenGit(dir: string, head = 'none\n'): string {
  for (const part of ['objects', 'refs']) mkdirSync(join(dir, '.git', part), { recursive: true });
  writeFileSync(join(dir, '.git', 'HEAD'), head);
  return dir;
}

/** A folder that is itself a repository, its objects and refs links to another's, beside a `.git` that is none. */
function ownTopRepository(config: string): string {
  const other = repository();
  const dir = brokenGit(realTemp());
  writeFileSync(join(dir, 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(dir, 'config'), `[core]\n\trepositoryformatversion = 0\n${config}`);
  for (const part of ['objects', 'refs']) linkFolder(join(dir, part), join(other, '.git', part));
  return dir;
}

describe(
  'a folder where git settles on another git folder than a first look would',
  { timeout: REAL_GIT_LIMIT },
  () => {
    it.each<[string, () => string]>([
      ['the folder itself, bare, beside a .git that is none', () => ownTopRepository('\tbare = true\n')],
      [
        'the folder itself, with a work tree, beside a .git that is none',
        () => ownTopRepository('\tbare = false\n\tworktree = .\n'),
      ],
      [
        'a .git above that is a junction, over a .git that is none',
        () => {
          const dir = realTemp();
          linkFolder(join(dir, '.git'), join(repository(), '.git'));
          return brokenGit(join(dir, 'app'));
        },
      ],
      [
        'a work tree that does not hold the folder',
        () => {
          const dir = repository();
          git(dir, 'config', 'core.worktree', repository());
          return dir;
        },
      ],
    ])('gives no history: %s', async (_what, make) => {
      const root = make();
      expect(await reachesOut(root)).toBeTruthy();
      expect(await gitCommits(root)).toEqual([]);
    });

    it.runIf(canLink())('gives no history: a .git/HEAD that is a link to another repository', async () => {
      const dir = ownTopRepository('\tbare = false\n\tworktree = .\n');
      rmSync(join(dir, '.git', 'HEAD'));
      symlinkSync(join(repository(), '.git', 'refs', 'heads', 'main'), join(dir, '.git', 'HEAD'), 'file');
      expect(await reachesOut(dir)).toBeTruthy();
      expect(await gitCommits(dir)).toEqual([]);
    });

    it.each<[string, string, (root: string) => string]>([
      ['the git folder of another repository', 'GIT_DIR', () => join(repository(), '.git')],
      ['another git folder inside the project', 'GIT_DIR', (root) => join(repository(join(root, 'inside')), '.git')],
      ['another repository as the common folder', 'GIT_COMMON_DIR', () => join(repository(), '.git')],
    ])('gives no history when the environment names %s', async (_what, name, value) => {
      const root = repository();
      vi.stubEnv(name, value(root));
      try {
        expect(await reachesOut(root)).toBe('not-own');
        expect(await gitCommits(root)).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it.runIf(canLink())('gives no history: a HEAD that is a link to the HEAD of another repository', async () => {
      const dir = repository();
      rmSync(join(dir, '.git', 'HEAD'));
      symlinkSync(join(repository(), '.git', 'HEAD'), join(dir, '.git', 'HEAD'), 'file');
      expect(await reachesOut(dir)).toBe('not-own');
    });
  },
);

describe('a .git that is a link to the .git file of another folder’s worktree', { timeout: REAL_GIT_LIMIT }, () => {
  it('is not read as a hard link', async () => {
    const dir = realTemp();
    linkSync(join(linkedWorktree(), '.git'), join(dir, '.git'));
    expect(await notRead(dir)).toBe('not-own');
  });

  it.runIf(canLink())('is not read as a symbolic link', async () => {
    const dir = realTemp();
    symlinkSync(join(linkedWorktree(), '.git'), join(dir, '.git'), 'file');
    expect(await notRead(dir)).toBe('not-own');
  });
});

describe('a text git would read only in part, or as numbers', { timeout: REAL_GIT_LIMIT }, () => {
  it.each<[string, () => string]>([
    [
      'a NUL in a .git file',
      () => {
        const dir = repository();
        renameSync(join(dir, '.git'), join(dir, '.gitdata'));
        writeFileSync(join(dir, '.git'), 'gitdir: .gitdata\0\n');
        return dir;
      },
    ],
    [
      'a NUL in commondir',
      () => {
        const dir = repository();
        writeFileSync(join(dir, '.git', 'commondir'), '.\0\n');
        return dir;
      },
    ],
    [
      'a NUL in alternates',
      () => {
        const dir = repository();
        mkdirSync(join(dir, '.git', 'near'));
        writeFileSync(alternates(dir), '../near\0\n');
        return dir;
      },
    ],
  ])('is not read: %s', async (_what, make) => {
    const root = make();
    // The look every system takes, besides the one for another computer that only Windows takes first.
    expect(await reachesOut(root)).toBe('here');
    expect(await notRead(root)).toBe('other');
  });

  it.runIf(process.platform === 'win32')('is not read: a NUL in the place of a worktree', async () => {
    const dir = repository();
    linkedWorktree(dir);
    appendFileSync(join(dir, '.git', 'worktrees', 'tree', 'gitdir'), '\0');
    expect(await notRead(dir)).toBe('other');
  });
});

describe('a git folder that belongs to the project', { timeout: REAL_GIT_LIMIT }, () => {
  it.each<[string, () => string]>([
    ['its own', () => repository()],
    ['its own, seen from a folder below', () => join(repository(), 'pkg')],
    [
      'its own under another name',
      () => {
        const dir = repository();
        renameSync(join(dir, '.git'), join(dir, '.gitdata'));
        writeFileSync(join(dir, '.git'), 'gitdir: .gitdata\n');
        return dir;
      },
    ],
    ['a linked worktree', () => linkedWorktree()],
    ['a linked worktree, seen from a folder below', () => join(linkedWorktree(), 'pkg')],
    [
      'a linked worktree that names its folders relatively',
      () => {
        const tree = linkedWorktree();
        const admin = readFileSync(join(tree, '.git'), 'utf8').slice('gitdir: '.length).trim();
        writeFileSync(join(admin, 'gitdir'), `${relative(admin, join(tree, '.git')).replaceAll('\\', '/')}\n`);
        rmSync(join(tree, '.git')); // hidden on Windows, so it cannot be opened to be written over
        writeFileSync(join(tree, '.git'), `gitdir: ${relative(tree, admin).replaceAll('\\', '/')}\n`);
        return tree;
      },
    ],
    ['a submodule', submodule],
    [
      'a submodule that keeps its work tree in the settings of the worktree',
      () => {
        const sub = submodule();
        git(sub, 'sparse-checkout', 'set', 'pkg');
        return sub;
      },
    ],
    [
      'a worktree of a submodule',
      () => {
        const tree = join(realTemp(), 'tree');
        git(submodule(), 'worktree', 'add', '-q', tree);
        return tree;
      },
    ],
    [
      'a linked worktree inside the repository',
      () => {
        const main = repository();
        git(main, 'worktree', 'add', '-q', join(main, 'trees', 'one'));
        return join(main, 'trees', 'one');
      },
    ],
    [
      'a linked worktree added with relative paths',
      () => {
        const tree = join(realTemp(), 'tree');
        git(repository(), '-c', 'worktree.useRelativePaths=true', 'worktree', 'add', '-q', tree);
        return tree;
      },
    ],
    [
      'a linked worktree moved with git',
      () => {
        const main = repository();
        const to = join(realTemp(), 'moved');
        git(main, 'worktree', 'move', linkedWorktree(main), to);
        return to;
      },
    ],
    [
      'a linked worktree moved by hand and repaired where it now is',
      () => {
        const to = join(realTemp(), 'moved');
        renameSync(linkedWorktree(), to);
        git(to, 'worktree', 'repair');
        return to;
      },
    ],
    [
      'a linked worktree of a main folder moved by hand and repaired there',
      () => {
        const main = repository();
        const tree = linkedWorktree(main);
        const to = join(realTemp(), 'moved');
        renameSync(main, to);
        git(to, 'worktree', 'repair');
        return tree;
      },
    ],
    [
      'a sparse linked worktree',
      () => {
        const tree = linkedWorktree();
        git(tree, 'sparse-checkout', 'set', 'pkg');
        return tree;
      },
    ],
    [
      'a submodule added from a folder that was there, with its git folder in it',
      () => {
        const dir = repository();
        git(dir, 'clone', '-q', repository(), 'sub');
        git(dir, 'submodule', 'add', '-q', repository(), 'sub');
        return join(dir, 'sub');
      },
    ],
    [
      'that submodule once its git folder is taken into the main one',
      () => {
        const dir = repository();
        git(dir, 'clone', '-q', repository(), 'sub');
        git(dir, 'submodule', 'add', '-q', repository(), 'sub');
        git(dir, 'submodule', 'absorbgitdirs');
        return join(dir, 'sub');
      },
    ],
    [
      'a submodule of a submodule',
      () => {
        const inner = repository();
        git(inner, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', repository(), 'deep');
        git(inner, 'commit', '-qm', 'two');
        const dir = repository();
        git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'sub');
        git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init', '--recursive');
        return join(dir, 'sub', 'deep');
      },
    ],
    [
      'a worktree of a bare repository',
      () => {
        const bare = join(realTemp(), 'bare.git');
        git(realTemp(), 'clone', '-q', '--bare', repository(), bare);
        const tree = join(realTemp(), 'tree');
        git(bare, 'worktree', 'add', '-q', tree);
        return tree;
      },
    ],
    [
      'a folder that holds a bare repository and its worktrees',
      () => {
        const dir = realTemp();
        git(dir, 'clone', '-q', '--bare', repository(), '.bare');
        writeFileSync(join(dir, '.git'), 'gitdir: ./.bare\n');
        git(dir, 'worktree', 'add', '-q', join(dir, 'main'), 'main');
        return join(dir, 'main');
      },
    ],
    ['a clone that no longer borrows', () => clone('--no-local', '--reference', repository(), '--dissociate')],
    [
      'one reached through a junction',
      () => {
        const link = join(realTemp(), 'link');
        symlinkSync(repository(), link, 'junction');
        return link;
      },
    ],
    [
      'a linked worktree reached through a junction',
      () => {
        const link = join(realTemp(), 'link');
        symlinkSync(linkedWorktree(), link, 'junction');
        return link;
      },
    ],
    [
      'a linked worktree with relative paths, moved by hand, repaired, and reached through a junction',
      () => {
        const to = join(realTemp(), 'moved');
        const tree = join(realTemp(), 'tree');
        git(repository(), '-c', 'worktree.useRelativePaths=true', 'worktree', 'add', '-q', tree);
        renameSync(tree, to);
        git(to, 'worktree', 'repair');
        const link = join(realTemp(), 'link');
        symlinkSync(to, link, 'junction');
        return link;
      },
    ],
    [
      'a folder below one reached through a junction',
      () => {
        const link = join(realTemp(), 'link');
        symlinkSync(join(repository(), 'pkg'), link, 'junction');
        return link;
      },
    ],
    [
      'one that names its own folder as its work tree',
      () => {
        const dir = repository();
        git(dir, 'config', 'core.worktree', '..');
        return dir;
      },
    ],
    ['a folder with a .git that is none, inside a repository', () => brokenGit(join(repository(), 'pkg'))],
    [
      'one at a commit without a branch',
      () => {
        const dir = repository();
        git(dir, 'checkout', '-q', '--detach');
        return dir;
      },
    ],
    [
      'one whose alternates holds only comments and empty lines',
      () => {
        const dir = repository();
        writeFileSync(alternates(dir), '# none\n\n#../near\n');
        return dir;
      },
    ],
    [
      'one whose settings name the usual form of its refs',
      () => {
        const dir = repository();
        refsSettings(dir, '\trefStorage = files\n');
        return dir;
      },
    ],
    ['one that names objects by sha256', () => repository(undefined, '--object-format=sha256')],
    ['one that keeps its refs in a reftable', () => repository(undefined, '--ref-format=reftable')],
    [
      'one with links that stay inside its git folder',
      () => {
        const dir = repository();
        cpSync(join(dir, '.git', 'refs', 'heads'), join(dir, '.git', 'kept'), { recursive: true });
        linkFolder(join(dir, '.git', 'refs', 'heads'), join(dir, '.git', 'kept'));
        return dir;
      },
    ],
  ])('is read: %s', async (_what, make) => {
    const root = make();
    expect(await gitCommits(root)).toHaveLength(1);
    expect((await listRepoFiles(root)).problemReason).toBeUndefined();
  });

  it.runIf(process.platform === 'win32' || process.platform === 'darwin').each<[string, () => string]>([
    ['its own', () => repository()],
    ['a linked worktree', () => linkedWorktree()],
    ['a submodule', submodule],
  ])('is read under another letter case: %s', async (_what, make) => {
    expect(await gitCommits(make().toUpperCase())).toHaveLength(1);
  });

  it.runIf(canLink())('is read: one whose HEAD is a link to its branch', async () => {
    const dir = repository();
    rmSync(join(dir, '.git', 'HEAD'));
    symlinkSync('refs/heads/main', join(dir, '.git', 'HEAD'), 'file');
    expect(await gitCommits(dir)).toHaveLength(1);
  });

  it('lists the main worktree from a linked one', async () => {
    const main = repository();
    expect((await gitWorktrees(linkedWorktree(main))).map(pathKey)).toEqual([pathKey(main)]);
  });
});
