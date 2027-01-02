import type * as ChildProcess from 'node:child_process';
import type { createReadStream as CreateReadStream } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { gitCommits, gitWorktrees, runGit } from '../../../../src/main/brain/index/git';
import { linksAway, reachesAway } from '../../../../src/main/brain/index/git-reach';
import { listRepoFiles } from '../../../../src/main/brain/index/repo';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';
import { tempDir } from '../../../helpers/temp';

// On Windows git opens a path that begins with two slashes on another computer. The paths here name this computer and a
// share that does not exist.

const started = vi.hoisted(() => ({ calls: 0, fail: undefined as object | undefined }));
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof ChildProcess>();
  const { promisify } = await import('node:util');
  const start = promisify(real.execFile) as unknown as (...args: unknown[]) => unknown;
  const execFile = Object.assign(() => {}, {
    // Only what is started in a project counts: reading a settings file opens no repository.
    [promisify.custom]: (...args: unknown[]) => {
      const words = args[1] as string[];
      // The three questions about which repository git uses are asked beside the call a test makes.
      const asks =
        words.includes('rev-parse') && /^--(?:absolute-git-dir|git-common-dir|show-toplevel)$/.test(words.at(-1)!);
      if (words.includes('-C')) started.calls += asks ? 0 : 1;
      else if (started.fail) return Promise.reject(Object.assign(new Error('config'), started.fail));
      return start(...args);
    },
  });
  return { ...real, execFile };
});

const opened = vi.hoisted(() => [] as string[]);
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<{ createReadStream: typeof CreateReadStream }>();
  const createReadStream = (...args: Parameters<typeof real.createReadStream>) => {
    opened.push(String(args[0]));
    return real.createReadStream(...args);
  };
  return { ...real, createReadStream };
});

/** Windows makes links only for some accounts (Developer Mode or an administrator). */
function canLink(): boolean {
  try {
    symlinkSync('a', join(tempDir('can-link-'), 'b'), 'file');
    return true;
  } catch {
    return false;
  }
}

const AWAY = '//localhost/none-share';
const BACK = '\\\\localhost\\none-share';

// After a commit git tidies up in the background and holds a lock file in .git meanwhile, which breaks a copy of .git.
const OURS = ['-c', 'user.name=A', '-c', 'user.email=a@example.test', '-c', 'maintenance.auto=false'];
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', [...OURS, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();

function repository(): string {
  const dir = tempDir('git-reach-');
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.ts'), 'one\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'one');
  return dir;
}

const ask = (root: string) => runGit('git', ['-C', root, 'rev-parse', 'HEAD'], { maxBuffer: 1024 });

/** A repository that holds these files too; what a config says is added to what stands there. */
function holding(files: Record<string, string>): string {
  const dir = repository();
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text, { flag: rel === '.git/config' ? 'a' : 'w' });
  }
  return dir;
}

/** A submodule of a repository, and a linked worktree of that submodule. */
function submoduleWorktree(): string {
  const dir = repository();
  git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', repository(), 'sub');
  const other = join(tempDir('git-reach-'), 'tree');
  git(join(dir, 'sub'), 'worktree', 'add', '-q', other);
  return other;
}

/** A repository that names its own work tree, reached by a junction. */
function junctioned(): string {
  const dir = repository();
  git(dir, 'config', 'core.worktree', dir);
  const link = join(tempDir('git-reach-'), 'link');
  symlinkSync(dir, link, 'junction');
  return link;
}

beforeEach(() => {
  started.calls = 0;
  started.fail = undefined;
});

const onWindows = describe.runIf(process.platform === 'win32');

onWindows('a repository that names another computer', { timeout: REAL_GIT_LIMIT }, () => {
  it.each<[string, () => string]>([
    [
      'the line of a .git file',
      () => {
        const dir = tempDir('git-reach-');
        writeFileSync(join(dir, '.git'), `gitdir: ${AWAY}/repo\n`);
        return dir;
      },
    ],
    [
      'the line of a .git file above the project',
      () => {
        const dir = tempDir('git-reach-');
        writeFileSync(join(dir, '.git'), `gitdir: ${BACK}\\repo\n`);
        mkdirSync(join(dir, 'packages'));
        return join(dir, 'packages');
      },
    ],
    ['commondir', () => holding({ '.git/commondir': `${AWAY}/common\n` })],
    [
      'the place of the refs',
      () =>
        holding({
          '.git/config': `[core]\n\trepositoryformatversion = 1\n[extensions]\n\trefStorage = files://${AWAY}/refs\n`,
        }),
    ],
    ['an include', () => holding({ '.git/config': `[include]\n\tpath = ${AWAY}/config\n` })],
    [
      'an include written with backslashes',
      () => holding({ '.git/config': `[include] path = "${BACK.replaceAll('\\', '\\\\')}\\\\c"\n` }),
    ],
    ['an include over two lines', () => holding({ '.git/config': `[include]\n\tpath = \\\n${AWAY}/config\n` })],
    [
      'a file an include leads to',
      () =>
        holding({
          '.git/config': '[include]\n\tpath = ../more.cfg\n',
          'more.cfg': `[core]\n\texcludesFile = ${AWAY}/x\n`,
        }),
    ],
    [
      'another key that names a file',
      () => holding({ '.git/config': `[core]\n\tattributesFile = "${AWAY}/attributes"\n` }),
    ],
    ['the config of a worktree', () => holding({ '.git/config.worktree': `[core]\n\texcludesFile = ${AWAY}/x\n` })],
    ['a config git cannot read', () => holding({ '.git/config': '[broken\n' })],
    [
      'a value behind a comment that ends in a backslash',
      () => holding({ '.git/config': `[core]\n\t# note \\\n\texcludesFile = ${AWAY}/x\n` }),
    ],
    ['a value behind a carriage return', () => holding({ '.git/config': `[core]\n\texcludesFile =\r${AWAY}/x\n` })],
    [
      'an include whose name holds a # in quotes',
      () =>
        holding({
          '.git/config': '[include]\n\tpath = "../a#b.cfg"\n',
          'a#b.cfg': `[core]\n\texcludesFile = ${AWAY}/x\n`,
        }),
    ],
    ['a path that may be missing', () => holding({ '.git/config': `[core]\n\texcludesFile = :(optional)${AWAY}/x\n` })],
    [
      'a device path to a share',
      () => holding({ '.git/config': '[core]\n\texcludesFile = //?/UNC/localhost/none-share/x\n' }),
    ],
    [
      'a device path that climbs to a share',
      () => holding({ '.git/config': '[core]\n\texcludesFile = //./C:/../UNC/localhost/none-share/x\n' }),
    ],
    [
      'the second repository above the project',
      () => {
        const outer = holding({ '.git/commondir': `${AWAY}/common\n`, 'inner/.git/keep': '' });
        return join(outer, 'inner');
      },
    ],
    [
      'the repository above the folder a junction leads to',
      () => {
        const outer = holding({ '.git/commondir': `${AWAY}/common\n`, 'inner/a.ts': 'x' });
        const link = join(tempDir('git-reach-'), 'link');
        symlinkSync(join(outer, 'inner'), link, 'junction');
        return link;
      },
    ],
    ['the place of a worktree', () => holding({ '.git/worktrees/w/gitdir': `${AWAY}/tree/.git\n` })],
    ['a work tree in another folder', () => holding({ '.git/config': '[core]\n\tworktree = ../hidden\n' })],
    [
      'a path the system takes for a share',
      () => holding({ '.git/config': '[core]\n\texcludesFile = \\\\??\\\\UNC\\\\localhost\\\\none-share\\\\x\n' }),
    ],
    ['the same with plain slashes', () => holding({ '.git/config': '[core]\n\texcludesFile = /??/x\n' })],
    ...[
      'core.hooksPath',
      'core.excludesFile',
      'blame.ignoreRevsFile',
      'mailmap.file',
      'diff.orderFile',
      'core.worktree',
      'includeIf.gitdir:~/none/.path',
    ].map((key): [string, () => string] => [
      key,
      () => {
        const dir = repository();
        git(dir, 'config', key, `${AWAY}/x`);
        return dir;
      },
    ]),
    [
      'an include whose condition holds a carriage return',
      () => holding({ '.git/config': `[includeIf "gitdir:a\rb"]\n\tpath = ${AWAY}/config\n` }),
    ],
    [
      'a repository without a .git above the project',
      () => {
        const outer = holding({ HEAD: 'ref:refs/heads/main\n', config: `[core]\n\texcludesFile = ${AWAY}/x\n` });
        mkdirSync(join(outer, 'inner'));
        return join(outer, 'inner');
      },
    ],
    [
      'an include from where git is installed',
      () => holding({ '.git/config': '[include]\n\tpath = :(optional)%(prefix)/none.cfg\n' }),
    ],
    ["an include from another user's folder", () => holding({ '.git/config': '[include]\n\tpath = ~none/x.cfg\n' })],
    [
      "an include named from a drive's current folder",
      () =>
        holding({
          '.git/config': '[include]\n\tpath = C:more.cfg\n',
          'more.cfg': `[core]\n\texcludesFile = ${AWAY}/x\n`,
        }),
    ],
  ])('is not given to git: %s', async (_what, make) => {
    const root = make();
    started.calls = 0;
    await expect(ask(root)).rejects.toMatchObject({ code: 128, reachesAway: true });
    expect(await gitCommits(root)).toEqual([]);
    expect(await gitWorktrees(root)).toEqual([]);
    expect(started.calls).toBe(0);
  });

  // No line of alternates is followed, so none has to be read for where it leads.
  it.each([`${AWAY}/objects\n`, '"\\057\\057localhost/none-share"\n', '../../near/objects\n'])(
    'is not given to git when a line of alternates reads %s',
    async (line) => {
      const root = holding({ '.git/objects/info/alternates': line });
      started.calls = 0;
      await expect(ask(root)).rejects.toMatchObject({ code: 128, reachesAway: true, notOwn: true });
      expect(await gitCommits(root)).toEqual([]);
      expect(await gitWorktrees(root)).toEqual([]);
      expect(started.calls).toBe(0);
    },
  );

  it.each<[string, Record<string, string>, string]>([
    ['another computer', { '.git/config': `[include]\n\tpath = ${AWAY}/config\n` }, 'remote'],
    ['a settings file git cannot read', { '.git/config': '[broken\n' }, 'other'],
    ['a work tree elsewhere on this computer', { '.git/config': '[core]\n\tworktree = ../hidden\n' }, 'other'],
  ])('says so as the reason the code was not listed: %s', async (_what, files, reason) => {
    expect((await listRepoFiles(holding(files))).problemReason).toBe(reason);
  });

  it.each<[string, Record<string, string>]>([
    ['the line of a .git file', { 'sub/deeper/.git': `gitdir: ${AWAY}/repo\n` }],
    ['the commondir of a .git folder', { 'sub/.git/commondir': `${AWAY}/common\n` }],
    ['the commondir a .git file leads to', { 'sub/.git': 'gitdir: ../near\n', 'near/commondir': `${AWAY}/common\n` }],
  ])('has no new files listed when a folder below names one in %s', async (_what, files) => {
    const root = holding(files);
    const list = ['-C', root, 'ls-files', '--others'];
    await expect(runGit('git', list, { maxBuffer: 1024 })).rejects.toMatchObject({ code: 128 });
    expect(started.calls).toBe(0);
  });

  it.each<[string, object, number]>([
    ['is not given to git when git ends with a code of its own on a settings file', { code: 128 }, 0],
    ['is given to git when git could not be started to read a settings file', { syscall: 'spawn git' }, 1],
  ])('%s', async (_what, fail, calls) => {
    const root = repository();
    started.fail = fail;
    await ask(root).catch(() => {});
    expect(started.calls).toBe(calls);
  });

  // Seen before anything asks where that folder leads, which alone would call the computer.
  it('is seen as leading to another computer above the folder a junction leads to', async () => {
    const outer = holding({ '.git/commondir': `${AWAY}/common\n`, 'inner/a.ts': 'x' });
    const link = join(tempDir('git-reach-'), 'link');
    symlinkSync(join(outer, 'inner'), link, 'junction');
    expect(await reachesAway(link, false)).toBe('away');
  });

  it('is given to git when the project itself lies on such a path', async () => {
    await expect(ask(`${AWAY}/project`)).rejects.toThrow();
    expect(started.calls).toBe(1);
  });
});

describe('a repository that stays on this computer', { timeout: REAL_GIT_LIMIT }, () => {
  it.each<[string, () => string]>([
    [
      'an ordinary one, with a remote on another computer',
      () => holding({ '.git/config': `[remote "origin"]\n\turl = ${AWAY}/repo\n\tpushurl = ${AWAY}/repo\n` }),
    ],
    [
      'a worktree',
      () => {
        const other = join(tempDir('git-reach-'), 'tree');
        git(repository(), 'worktree', 'add', '-q', other);
        return other;
      },
    ],
    [
      'a submodule',
      () => {
        const dir = repository();
        git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', repository(), 'sub');
        return join(dir, 'sub');
      },
    ],
    [
      'one with a repository inside the project',
      () => {
        const dir = repository();
        mkdirSync(join(dir, 'inside'));
        git(join(dir, 'inside'), 'init', '-q');
        return dir;
      },
    ],
    [
      'one whose include is there',
      () => holding({ '.git/config': '[include]\n\tpath = ../more.cfg\n', 'more.cfg': '[core]\n\tabbrev = 12\n' }),
    ],
    ['one whose alternates is a comment', () => holding({ '.git/objects/info/alternates': `# ${AWAY}\n` })],
    [
      'one with two slashes where git opens nothing',
      () =>
        holding({
          '.git/config': [
            `[core]\n\tcommentString = //`,
            `[alias]\n\tx = //`,
            `[branch "main"]\n\tdescription = // the main line`,
            `[lfs]\n\turl = ${AWAY}/lfs\n`,
          ].join('\n'),
        }),
    ],
    [
      'one that keeps its refs in another form',
      () => {
        const dir = tempDir('git-reach-');
        git(dir, 'init', '-q', '--ref-format=reftable');
        git(dir, 'commit', '-q', '--allow-empty', '-m', 'one');
        return dir;
      },
    ],
    ['a worktree of a submodule', submoduleWorktree],
    ['one reached by a junction', junctioned],
    ['one with folders named head and config', () => holding({ 'head/a': '', 'config/a': '' })],
    ['one with a file named HEAD that is no head', () => holding({ HEAD: 'notes\n', config: '[broken\n' })],
    ['one that includes from the root of a drive', () => holding({ '.git/config': '[include]\n\tpath = /none.cfg\n' })],
    [
      'one with forty includes',
      () =>
        holding({
          '.git/config': Array.from({ length: 40 }, (_, i) => `[include]\n\tpath = ../${i}.cfg\n`).join(''),
        }),
    ],
    ['one with long settings', () => holding({ '.git/config': `[alias]\n\tx = ${'a'.repeat(3 << 19)}\n` })],
  ])('is read by git: %s', async (_what, make) => {
    const root = make();
    started.calls = 0;
    expect((await ask(root)).stdout).toMatch(/^[0-9a-f]{40}/);
    await runGit('git', ['-C', root, 'ls-files', '--others'], { maxBuffer: 1 << 20 });
    expect(started.calls).toBe(2);
  });
});

describe.runIf(process.platform === 'win32' && canLink())(
  'a link inside a repository that leads to another computer',
  { timeout: REAL_GIT_LIMIT },
  () => {
    it.each<[string, (dir: string) => void]>([
      [
        'its settings file',
        (dir) => {
          rmSync(join(dir, '.git', 'config'));
          symlinkSync(`${BACK}\\config`, join(dir, '.git', 'config'), 'file');
        },
      ],
      [
        'the folder that names it',
        (dir) => {
          renameSync(join(dir, '.git'), join(dir, 'kept'));
          symlinkSync(`${BACK}\\repo`, join(dir, '.git'), 'dir');
        },
      ],
    ])('is not followed, and git is not started: %s', async (_what, make) => {
      const root = repository();
      make(root);
      started.calls = 0;
      await expect(ask(root)).rejects.toMatchObject({ reachesAway: true, here: false });
      expect(started.calls).toBe(0);
    });

    it('is not opened when it is named HEAD', async () => {
      const root = repository();
      symlinkSync(`${BACK}\\head`, join(root, 'HEAD'), 'file');
      opened.length = 0;
      await ask(root);
      expect(opened).not.toContain(join(root, 'HEAD'));
    });

    it('is followed into the project itself, when the project lies on a share', async () => {
      const link = join(tempDir('git-reach-'), 'l');
      symlinkSync(`${BACK}\\project\\a.ts`, link, 'file');
      expect(await linksAway(link, `${BACK}\\project`)).toBe(false);
      expect(await linksAway(link, `${BACK}\\other`)).toBe(true);
    });
  },
);
