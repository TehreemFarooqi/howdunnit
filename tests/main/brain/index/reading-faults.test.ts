import { execFileSync } from 'node:child_process';
import type { open, readdir, stat } from 'node:fs/promises';
import { mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject, type SyncOptions } from '../../../../src/main/brain/sync-project';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';
import { tempDir } from '../../../helpers/temp';

// What one file or folder that cannot be opened costs a reading, and what a project folder that goes costs.

/** Set by a test: the error that opening, looking at or listing this path ends with. */
const fault = vi.hoisted(() => ({ of: undefined as ((path: string, call: string) => string | undefined) | undefined }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<{ open: typeof open; readdir: typeof readdir; stat: typeof stat }>();
  const faulty =
    (name: string, call: (...args: never[]) => Promise<unknown>) =>
    (path: unknown, ...rest: unknown[]) => {
      const code = fault.of?.(String(path), name);
      return code
        ? Promise.reject(Object.assign(new Error(code), { code }))
        : (call as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
    };
  return {
    ...real,
    open: faulty('open', real.open),
    stat: faulty('stat', real.stat),
    readdir: faulty('readdir', real.readdir),
  };
});
afterEach(() => (fault.of = undefined));

const git = (cwd: string, ...args: string[]): void =>
  void execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', cwd, ...args], {
    stdio: 'pipe',
  });

function project(files: string[], withGit: boolean) {
  const dir = tempDir('faults-');
  const root = join(dir, 'p');
  mkdirSync(root);
  const write = (rel: string, text = `export const v = '${rel}';\n`) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  for (const rel of files) write(rel);
  if (withGit) {
    git(root, 'init', '-q');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'one');
  }
  const dbPath = join(dir, 'index.db');
  const sync = (more: Partial<SyncOptions> = {}) =>
    syncProject({ projectDir: root, dbPath, claudeDir: join(dir, 'c'), cursorDir: join(dir, 'u'), ...more });
  const held = (): string[] => {
    const store = new Store(dbPath);
    try {
      return store.fileTable
        .fileIndexRows()
        .map((r) => r.rel)
        .sort();
    } finally {
      store.close();
    }
  };
  return { root, write, sync, held, dbPath };
}

const FILES = ['src/a.ts', 'src/held.ts', 'sub/c.ts'];
const changed = 'export const v = 2;\nexport const w = 3;\n';

describe('one file that cannot be opened', { timeout: REAL_GIT_LIMIT }, () => {
  it.each(['EBUSY', 'EPERM', 'EACCES'])(
    'is counted, keeps what was read of it, and costs no other: %s',
    async (code) => {
      const p = project(FILES, true);
      await p.sync();
      p.write('src/held.ts', changed);
      p.write('src/a.ts', changed);
      fault.of = (path, call) => (call === 'open' && path.endsWith('held.ts') ? code : undefined);
      const out = await p.sync();
      expect(out.repo.skipped).toEqual({ unreadable: 1 });
      expect(p.held()).toEqual(FILES);
    },
  );

  // Its size and time still match what is stored, so only the reading itself can say that its text is of the old kind.
  it.each(['open', 'stat'])('is read once it is free, when everything was being read again: %s', async (at) => {
    const p = project(FILES, true);
    const file = join(p.root, 'src/held.ts');
    const time = new Date(2026, 0, 1);
    const text = (value: string) => {
      p.write('src/held.ts', `export const v = '${value}';\n`);
      utimesSync(file, time, time);
    };
    text('old');
    await p.sync();
    text('new');
    fault.of = (path, call) => (call === at && path.endsWith('held.ts') ? 'EBUSY' : undefined);
    await p.sync({ excludeGlobs: ['nothing/**'] });
    fault.of = undefined;
    await p.sync({ excludeGlobs: ['nothing/**'] });
    const store = new Store(p.dbPath);
    try {
      expect(store.pieces.ofFile('src/held.ts')[0].text).toContain("'new'");
    } finally {
      store.close();
    }
  });

  it('is counted as missing when it goes during the reading', async () => {
    const p = project(FILES, true);
    const out = await p.sync({
      progress: (x) =>
        void (x.phase === 'code' && x.done === 0 && rmSync(join(p.root, 'sub', 'c.ts'), { force: true })),
    });
    expect(out.repo.skipped).toEqual({ 'missing-on-disk': 1 });
    expect(p.held()).toEqual(['src/a.ts', 'src/held.ts']);
  });

  it('keeps what was read when the listing cannot look at it', async () => {
    const p = project(FILES, true);
    await p.sync();
    fault.of = (path) => (path.endsWith('held.ts') ? 'EPERM' : undefined);
    expect((await p.sync()).repo.skipped).toEqual({ unreadable: 1 });
    expect(p.held()).toEqual(FILES);
  });
});

describe('a subfolder of a folder without git that cannot be listed', () => {
  it('is counted, keeps what was read below it, and costs nothing else', async () => {
    const p = project(FILES, false);
    await p.sync();
    fault.of = (path) => (path.endsWith('sub') ? 'EPERM' : undefined);
    expect((await p.sync()).repo.skipped).toEqual({ unreadable: 1 });
    expect(p.held()).toEqual(FILES);
  });

  it('fails the reading when it is the project’s own folder', async () => {
    const p = project(FILES, false);
    await p.sync();
    fault.of = (path) => (path === p.root ? 'EPERM' : undefined);
    await expect(p.sync()).rejects.toMatchObject({ code: 'EPERM' });
    expect(p.held()).toEqual(FILES);
  });
});

describe('a project folder that goes during the reading', { timeout: REAL_GIT_LIMIT }, () => {
  it.each<[string, boolean]>([
    ['git lists its files', true],
    ['it has no git', false],
  ])('fails the reading and marks nothing as deleted: %s', async (_what, withGit) => {
    const p = project(FILES, withGit);
    await p.sync();
    for (const rel of FILES) p.write(rel, changed);
    const gone = p.sync({
      progress: (x) => void (x.phase === 'code' && x.done === 0 && renameSync(p.root, `${p.root}-off`)),
    });
    await expect(gone).rejects.toMatchObject({ code: 'ENOENT' });
    expect(p.held()).toEqual(FILES);
  });
});
