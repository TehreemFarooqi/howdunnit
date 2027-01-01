import { createHash } from 'node:crypto';
import { tempDir } from '../../../helpers/temp';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { PathLike, Stats, StatSyncOptions } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { OTHER_VERSION } from '../../../../src/main/brain/index/coverage';
import { SCHEMA_VERSION } from '../../../../src/main/brain/index/store/schema';
import { IndexSchemaError, Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { createFixtureProject } from '../../../helpers/fixture-project';
import { MSG_FOLDER_UNREADABLE } from '../../../../src/main/services/project/project-connect';
import { DELETE_WHILE_INDEXING, STOP_WORK_FIRST } from '../../../../src/main/services/project/projects';

const h = vi.hoisted(() => ({ dir: '', picked: null as string | null, pretendDirectory: null as string | null }));
// addProject stats the folder. A path this test cannot create (`/home/me/app`) is reported as a directory; every other path uses the real call.
vi.mock('node:fs', async (importOriginal) => {
  const actual = (await importOriginal()) as { statSync: (path: PathLike, opts?: StatSyncOptions) => Stats };
  return {
    ...actual,
    statSync: (target: PathLike, opts?: StatSyncOptions) => {
      if (h.pretendDirectory !== null && String(target) === h.pretendDirectory) {
        return { isDirectory: () => true } as Stats;
      }
      return opts === undefined ? actual.statSync(target) : actual.statSync(target, opts);
    },
  };
});
vi.mock('electron', () => ({
  app: { getPath: () => h.dir, isPackaged: false },
  dialog: {
    showOpenDialog: vi.fn(async () =>
      h.picked ? { canceled: false, filePaths: [h.picked] } : { canceled: true, filePaths: [] },
    ),
  },
}));
let base = '';
beforeEach(() => {
  base = tempDir('projects-');
  h.dir = join(base, 'userData');
  h.picked = null;
  h.pretendDirectory = null;
  mkdirSync(h.dir, { recursive: true });
  vi.resetModules();
});
const load = () => import('../../../../src/main/services/project/projects');

describe('ids and index paths', () => {
  it('keep every index file inside userData/projects, and refuse an id that is a path', async () => {
    const { indexPathFor } = await load();
    expect(indexPathFor('abc123')).toBe(join(h.dir, 'projects', 'abc123.db'));
    for (const bad of ['', '..', '../x', '..\\x', 'a/b', 'a\\b', 'C:\\x', 'a b'])
      expect(() => indexPathFor(bad), bad).toThrow('Invalid project id.');
  });
});

describe('adding projects', () => {
  it('stores the folder, makes it active and does not add it twice', async () => {
    const { addProject, listProjects } = await load();
    const folder = join(base, 'example');
    mkdirSync(folder);
    const a = addProject(folder);
    const b = addProject(folder);
    expect(b.id).toBe(a.id);
    const list = listProjects();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: a.id,
      name: 'example',
      path: folder,
      active: true,
      folderExists: true,
      indexed: false,
      hasIndexFile: false,
      indexing: false,
      summary: null,
    });
  });

  it('refuses a file or a missing folder with a message that names no path', async () => {
    const { addProject } = await load();
    const file = join(base, 'a file.txt');
    writeFileSync(file, 'x');
    for (const bad of [file, join(base, 'missing folder')]) {
      let message = '';
      try {
        addProject(bad);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toBe(MSG_FOLDER_UNREADABLE);
    }
  });

  it('reports a folder that was moved or deleted after it was added', async () => {
    const { addProject, listProjects } = await load();
    const folder = join(base, 'gone');
    mkdirSync(folder);
    addProject(folder);
    rmSync(folder, { recursive: true });
    expect(listProjects()[0]).toMatchObject({ folderExists: false });
  });

  it('only one active project, and only a known one', async () => {
    const { addProject, setActiveProject, listProjects } = await load();
    const [one, two] = [join(base, 'one'), join(base, 'two')];
    mkdirSync(one);
    mkdirSync(two);
    const a = addProject(one);
    const b = addProject(two);
    expect(
      listProjects()
        .filter((p) => p.active)
        .map((p) => p.id),
    ).toEqual([b.id]);
    setActiveProject(a.id);
    expect(
      listProjects()
        .filter((p) => p.active)
        .map((p) => p.id),
    ).toEqual([a.id]);
    expect(() => setActiveProject('0123456789abcdef')).toThrow('Unknown project.');
  });

  it('stores /home/me/app on a posix system and refuses that string on win32', async () => {
    h.pretendDirectory = '/home/me/app';
    const { addProject, listProjects } = await load();
    let message = '';
    let entry: { id: string; name: string; path: string } | undefined;
    try {
      entry = addProject('/home/me/app');
    } catch (e) {
      message = (e as Error).message;
    }
    if (process.platform === 'win32') {
      expect(message).toBe('That folder cannot be used.');
      expect(entry).toBeUndefined();
      return;
    }
    expect(message).toBe('');
    expect(entry?.path).toBe('/home/me/app');
    expect(entry?.name).toBe('app');
    expect(entry?.id).toBe(createHash('sha1').update('/home/me/app').digest('hex').slice(0, 16));
    expect(listProjects().map((p) => p.path)).toEqual(['/home/me/app']);
  });

  it('refuses a relative path, a parent segment, an empty string, a NUL and a path over 1024 characters', async () => {
    const { addProject } = await load();
    const folder = join(base, 'example');
    mkdirSync(folder);
    const nul = String.fromCharCode(0);
    // join() would collapse the `..` before addProject saw it. The raw string is what is refused.
    const parent = `${folder}${process.platform === 'win32' ? '\\..\\' : '/../'}example`;
    const refused = ['rel/dir', parent, '', '/home/me/' + nul + 'app', '/' + 'a'.repeat(1024)];
    for (const bad of refused) {
      let message = '';
      try {
        addProject(bad);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message, JSON.stringify(bad)).toBe('That folder cannot be used.');
    }
  });

  it('refuses one more project when the other system already fills the cap, and the file keeps both of those entries', async () => {
    const native = Array.from({ length: 48 }, (_, i) => ({
      id: `n${i}`,
      name: 'N',
      path: process.platform === 'win32' ? `C:\\work\\n${i}` : `/work/n${i}`,
    }));
    const foreign = [0, 1].map((i) => ({
      id: `f${i}`,
      name: 'F',
      path: process.platform === 'win32' ? `/home/someone/extra-${i}` : `C:\\work\\f${i}`,
    }));
    writeFileSync(join(h.dir, 'settings.json'), JSON.stringify({ projects: [...native, ...foreign] }));
    const { addProject } = await load();
    const folder = join(base, 'one-more');
    mkdirSync(folder);
    let message = '';
    try {
      addProject(folder);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe('Too many projects.');
    const onDisk = JSON.parse(readFileSync(join(h.dir, 'settings.json'), 'utf8')) as { projects: { id: string }[] };
    expect(onDisk.projects.map((p) => p.id)).toEqual([...native.map((p) => p.id), 'f0', 'f1']);
  });
});

describe('picking a folder', () => {
  it('returns null when the dialog is cancelled and the project info when a folder is chosen', async () => {
    const { pickProject } = await load();
    expect(await pickProject(null)).toBeNull();
    const folder = join(base, 'chosen');
    mkdirSync(folder);
    h.picked = folder;
    expect(await pickProject(null)).toMatchObject({ name: 'chosen', path: folder, active: true });
  });

  it('asks the dialog stand-in when no folder picker is given, or the one given returns none', async () => {
    const { pickProject } = await load();
    const { dialog } = await import('electron');
    (dialog.showOpenDialog as ReturnType<typeof vi.fn>).mockClear();
    h.picked = null;
    expect(await pickProject(null)).toBeNull();
    expect(await pickProject(null, () => null)).toBeNull();
    expect(dialog.showOpenDialog).toHaveBeenCalledTimes(2);
  });

  it('takes the folder from a given folder picker and never opens the dialog', async () => {
    const { pickProject } = await load();
    const { dialog } = await import('electron');
    (dialog.showOpenDialog as ReturnType<typeof vi.fn>).mockClear();
    const folder = join(base, 'given');
    mkdirSync(folder);
    expect(await pickProject(null, () => folder)).toMatchObject({ name: 'given', path: folder });
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
  });
});

describe('the index of a project', () => {
  it('lists the stored coverage once the project is indexed', async () => {
    const { addProject, indexPathFor, listProjects } = await load();
    const fx = createFixtureProject(base);
    const entry = addProject(fx.project);
    await syncProject({
      git: fakeGit(),
      projectDir: fx.project,
      dbPath: indexPathFor(entry.id),
      claudeDir: fx.claudeDir,
    });
    expect(listProjects()[0]).toMatchObject({
      indexed: true,
      hasIndexFile: true,
      summary: { codeFiles: fx.codeFiles, sessions: fx.sessions },
    });
  });

  it('readProject says yes for a current index, and no for no index, an invalid id or an outdated index', async () => {
    const { addProject, indexPathFor, readProject } = await load();
    const fx = createFixtureProject(base);
    const entry = addProject(fx.project);
    expect(readProject(entry.id)).toBeNull(); // on the list, but no index file yet
    await syncProject({
      git: fakeGit(),
      projectDir: fx.project,
      dbPath: indexPathFor(entry.id),
      claudeDir: fx.claudeDir,
    });
    expect(readProject(entry.id)).toMatchObject({ id: entry.id, path: fx.project });
    expect(readProject('../' + entry.id)).toBeNull(); // not a valid id, so never a path
    expect(readProject('0000000000000000')).toBeNull(); // valid but not on the list
    const store = new Store(indexPathFor(entry.id));
    store.meta.set('repo-schema', 'an-older-schema'); // a reading that is not current
    store.close();
    expect(readProject(entry.id)).toBeNull();
  });

  it('lists a database without coverage as present but not indexed, and delete removes it with its WAL files', async () => {
    const { addProject, deleteIndex, indexPathFor, listProjects } = await load();
    const folder = join(base, 'cancelled');
    mkdirSync(folder);
    const { id } = addProject(folder);
    const db = indexPathFor(id);
    const { Store } = await import('../../../../src/main/brain/index/store');
    const store = new Store(db); // a first index that was cancelled: documents may exist, the coverage meta does not
    store.close();
    writeFileSync(`${db}-wal`, 'x');
    writeFileSync(`${db}-shm`, 'x');
    expect(listProjects()[0]).toMatchObject({ hasIndexFile: true, indexed: false, summary: null });
    deleteIndex(id);
    for (const f of [db, `${db}-wal`, `${db}-shm`]) expect(existsSync(f), f).toBe(false);
    expect(listProjects()[0]).toMatchObject({ hasIndexFile: false, indexed: false });
  });

  it('delete removes the database and its WAL files, keeps the project, and refuses unknown ids', async () => {
    const { addProject, deleteIndex, indexPathFor, listProjects } = await load();
    const folder = join(base, 'example');
    mkdirSync(folder);
    const { id } = addProject(folder);
    const db = indexPathFor(id);
    mkdirSync(join(h.dir, 'projects'), { recursive: true });
    for (const f of [db, `${db}-wal`, `${db}-shm`]) writeFileSync(f, 'x');
    const other = join(h.dir, 'projects', 'other000.db');
    writeFileSync(other, 'x');
    deleteIndex(id);
    for (const f of [db, `${db}-wal`, `${db}-shm`]) expect(existsSync(f), f).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(listProjects()).toHaveLength(1);
    expect(() => deleteIndex('0123456789abcdef')).toThrow('Unknown project.');
  });

  it('delete drops the lookup held of that index, before it removes the files', async () => {
    const { addProject, deleteIndex, indexPathFor } = await load();
    const { lookups } = await import('../../../../src/main/services/lookup/lookups');
    const folder = join(base, 'held');
    mkdirSync(folder);
    const { id } = addProject(folder);
    const db = indexPathFor(id);
    mkdirSync(join(h.dir, 'projects'), { recursive: true });
    writeFileSync(db, 'x');
    const drop = vi.spyOn(lookups, 'drop').mockImplementation((path) => expect(existsSync(path)).toBe(true));
    deleteIndex(id);
    expect(drop).toHaveBeenCalledExactlyOnceWith(db);
  });

  it('delete asks a running background vector sync of that index to stop, before it removes the files', async () => {
    const { addProject, deleteIndex, indexPathFor } = await load();
    const { beginWarm } = await import('../../../../src/main/services/notes/semantic-sync');
    const folder = join(base, 'warm');
    mkdirSync(folder);
    const { id } = addProject(folder);
    const warm = beginWarm(indexPathFor(id));
    expect(warm.shouldStop()).toBe(false);
    deleteIndex(id);
    expect(warm.shouldStop()).toBe(true);
    warm.end();
  });

  it('delete refuses while the project is being indexed', async () => {
    const { addProject, deleteIndex, indexPathFor } = await load();
    const { startIndex } = await import('../../../../src/main/services/project/indexer');
    const folder = join(base, 'busy');
    mkdirSync(folder);
    const entry = addProject(folder);
    const { EventEmitter } = await import('node:events');
    const worker = Object.assign(new EventEmitter(), { terminate: vi.fn(async () => 0) });
    const running = startIndex({
      project: entry,
      dbPath: indexPathFor(entry.id),
      workerFile: 'w.js',
      onProgress: () => {},
      spawn: () => worker as never,
    });
    expect(() => deleteIndex(entry.id)).toThrow(DELETE_WHILE_INDEXING);
    worker.emit('message', { type: 'error', message: 'Indexing failed' });
    await expect(running).rejects.toThrow();
    expect(() => deleteIndex(entry.id)).not.toThrow();
  });
});

describe('removing a project', () => {
  it('deletes the index, drops the entry, clears the active project and never touches the folder', async () => {
    const { addProject, removeProject, indexPathFor, listProjects } = await load();
    const { settings } = await import('../../../../src/main/services/config/settings');
    const [one, two] = [join(base, 'one'), join(base, 'two')];
    mkdirSync(one);
    mkdirSync(two);
    writeFileSync(join(one, 'keep.txt'), 'x');
    const a = addProject(one);
    const b = addProject(two); // b is active now
    mkdirSync(join(h.dir, 'projects'), { recursive: true });
    const [dbA, dbB] = [indexPathFor(a.id), indexPathFor(b.id)];
    for (const f of [dbA, `${dbA}-wal`, `${dbA}-shm`, dbB]) writeFileSync(f, 'x');
    removeProject(a.id);
    expect(listProjects().map((p) => p.id)).toEqual([b.id]);
    expect(settings().get().activeProjectId).toBe(b.id);
    for (const f of [dbA, `${dbA}-wal`, `${dbA}-shm`]) expect(existsSync(f), f).toBe(false);
    expect(existsSync(dbB)).toBe(true);
    expect(existsSync(join(one, 'keep.txt'))).toBe(true);
    removeProject(b.id);
    expect(listProjects()).toEqual([]);
    expect(settings().get().activeProjectId).toBeNull();
    expect(existsSync(two)).toBe(true);
  });

  it('leaves nothing behind: index, agreement and build record are gone, and re-adding starts with no agreement', async () => {
    const { addProject, removeProject, indexPathFor } = await load();
    const folder = join(base, 'full');
    mkdirSync(folder);
    const { id } = addProject(folder);
    mkdirSync(join(h.dir, 'projects'), { recursive: true });
    const db = indexPathFor(id);
    const store = new Store(db);
    store.meta.set('notes-consent', JSON.stringify({ on: true, history: true }));
    store.meta.set('build-run', JSON.stringify({ endedAt: 1 }));
    store.close();
    writeFileSync(`${db}-wal`, 'x');
    writeFileSync(`${db}-shm`, 'x');
    removeProject(id);
    for (const f of [db, `${db}-wal`, `${db}-shm`]) expect(existsSync(f), f).toBe(false);
    addProject(folder); // the same folder has the same id
    const again = new Store(indexPathFor(id));
    expect(again.meta.get('notes-consent')).toBeUndefined();
    expect(again.meta.get('build-run')).toBeUndefined();
    again.close();
  });

  it('removes a project with no index and one whose folder is gone, and refuses unknown ids', async () => {
    const { addProject, removeProject, listProjects } = await load();
    const folder = join(base, 'gone');
    mkdirSync(folder);
    const { id } = addProject(folder);
    rmSync(folder, { recursive: true });
    removeProject(id);
    expect(listProjects()).toEqual([]);
    expect(() => removeProject('0123456789abcdef')).toThrow('Unknown project.');
  });

  it('refuses with the fixed sentence while the project is being indexed, and changes nothing', async () => {
    const { addProject, removeProject, indexPathFor, listProjects } = await load();
    const { startIndex } = await import('../../../../src/main/services/project/indexer');
    const folder = join(base, 'busy-remove');
    mkdirSync(folder);
    const entry = addProject(folder);
    const { EventEmitter } = await import('node:events');
    const worker = Object.assign(new EventEmitter(), { terminate: vi.fn(async () => 0) });
    const running = startIndex({
      project: entry,
      dbPath: indexPathFor(entry.id),
      workerFile: 'w.js',
      onProgress: () => {},
      spawn: () => worker as never,
    });
    expect(() => removeProject(entry.id)).toThrow(STOP_WORK_FIRST);
    expect(listProjects()).toHaveLength(1);
    worker.emit('message', { type: 'error', message: 'Indexing failed' });
    await expect(running).rejects.toThrow();
  });
});

describe('robustness', () => {
  it('delete works after listing a project whose index file is not a database', async () => {
    const { addProject, deleteIndex, indexPathFor, listProjects } = await load();
    const folder = join(base, 'bad');
    mkdirSync(folder);
    const { id } = addProject(folder);
    mkdirSync(join(h.dir, 'projects'), { recursive: true });
    const db = indexPathFor(id);
    for (const f of [db, `${db}-wal`, `${db}-shm`]) writeFileSync(f, 'not a database '.repeat(40));
    expect(listProjects()[0]).toMatchObject({ hasIndexFile: true, indexed: false });
    deleteIndex(id);
    for (const f of [db, `${db}-wal`, `${db}-shm`]) expect(existsSync(f), f).toBe(false);
  });

  it('a failed removal gives one fixed message with no path or errno text', async () => {
    const { addProject, deleteIndex, indexPathFor } = await load();
    const folder = join(base, 'locked');
    mkdirSync(folder);
    const { id } = addProject(folder);
    // A directory where the database file should be makes the removal fail on every platform.
    mkdirSync(indexPathFor(id), { recursive: true });
    let message = '';
    try {
      deleteIndex(id);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain(folder);
    expect(message).not.toMatch(/\bE[A-Z]{3,}\b/); // no errno name
  });

  it('keeps a project whose folder name is longer than the stored limit', async () => {
    const { addProject, listProjects } = await load();
    const folder = join(base, 'n'.repeat(230));
    mkdirSync(folder);
    const entry = addProject(folder);
    expect(entry.name.length).toBeLessThanOrEqual(200);
    const { sanitizeStoredSettings } = await import('../../../../src/shared/settings-schema');
    const stored = sanitizeStoredSettings(JSON.parse(JSON.stringify({ projects: [entry] })));
    expect(stored.projects).toHaveLength(1);
    expect(listProjects()).toHaveLength(1);
  });
});

const unreadCoverage = {
  repo: { files: 0, skipped: {}, problem: 'git could not read this repo (x)', problemReason: 'other' },
  sessions: { included: 0, keptFromDeleted: 0, subagentRuns: 0 },
  excludedSessions: [],
  commits: 0,
  memoryFiles: 0,
  historyAvailable: false,
  tookMs: 1,
};

describe('a project whose code git could not read', () => {
  it('is not listed as read until there is an index of its code', async () => {
    const { addProject, listProjects, indexPathFor } = await load();
    const folder = join(base, 'unread');
    mkdirSync(folder);
    const { id } = addProject(folder);
    mkdirSync(join(indexPathFor(id), '..'), { recursive: true });
    const store = new Store(indexPathFor(id));
    store.meta.set('coverage', JSON.stringify(unreadCoverage));
    store.close();
    expect(listProjects()[0]).toMatchObject({ indexed: false, hasIndexFile: true });
  });
});

describe('a project with no current index of its code', () => {
  it('is not listed as read, though a summary of an earlier read is stored', async () => {
    const { addProject, listProjects, indexPathFor } = await load();
    const fx = createFixtureProject(base);
    const { id } = addProject(fx.project);
    await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath: indexPathFor(id), claudeDir: fx.claudeDir });
    const store = new Store(indexPathFor(id));
    // What a full re-read that did not end leaves behind.
    store.meta.set('repo-schema', '0');
    store.close();
    expect(listProjects()[0]).toMatchObject({ indexed: false, hasIndexFile: true });
    expect(listProjects()[0].summary).not.toBeNull();
  });

  it('says why when the index is of another version, also when read from disk again', async () => {
    const { addProject, listProjects, indexPathFor } = await load();
    const folder = join(base, 'older');
    mkdirSync(folder);
    const { id } = addProject(folder);
    mkdirSync(join(indexPathFor(id), '..'), { recursive: true });
    const old = new DatabaseSync(indexPathFor(id));
    old.exec('CREATE TABLE t (x); PRAGMA user_version = 2');
    old.close();
    for (let i = 0; i < 2; i++)
      expect(listProjects()[0]).toMatchObject({ indexed: false, hasIndexFile: true, indexProblem: OTHER_VERSION });
    expect(SCHEMA_VERSION).toBe(3);
  });
});

describe('a project whose index file is damaged', () => {
  it('says so and what helps', async () => {
    const { addProject, listProjects, indexPathFor } = await load();
    const folder = join(base, 'damaged');
    mkdirSync(folder);
    const { id } = addProject(folder);
    mkdirSync(join(indexPathFor(id), '..'), { recursive: true });
    writeFileSync(indexPathFor(id), 'this is not a database, '.repeat(50));
    expect(listProjects()[0]).toMatchObject({ indexed: false, indexProblem: expect.stringMatching(/damaged.*Remove/) });
  });
});

describe('removing a project whose index is of another version', () => {
  it('deletes the old index, so that adding the folder again starts afresh', async () => {
    const { addProject, removeProject, indexPathFor } = await load();
    const folder = join(base, 'old');
    mkdirSync(folder);
    const { id } = addProject(folder);
    mkdirSync(join(indexPathFor(id), '..'), { recursive: true });
    const old = new DatabaseSync(indexPathFor(id));
    old.exec('CREATE TABLE t (x); PRAGMA user_version = 99');
    old.close();
    expect(() => new Store(indexPathFor(id))).toThrow(IndexSchemaError);

    removeProject(id);
    expect(existsSync(indexPathFor(id))).toBe(false);
    expect(addProject(folder).id).toBe(id);
    new Store(indexPathFor(id)).close();
  });
});

describe('a project’s number with the account', () => {
  it('is 32 hex digits, made once, kept through deleting the index, and not shown to pages', async () => {
    const { addProject, accountProjectNumber, accountProjectOf, deleteIndex, forgetAccountProject, listProjects } =
      await load();
    const folder = join(base, 'numbered');
    mkdirSync(folder);
    const { id } = addProject(folder);
    expect(accountProjectOf(id)).toBeNull();
    const number = accountProjectNumber(id);
    expect(number).toMatch(/^[0-9a-f]{32}$/);
    deleteIndex(id);
    addProject(folder);
    expect(accountProjectNumber(id)).toBe(number);
    expect(accountProjectOf(id)).toBe(number);
    expect(JSON.stringify(listProjects())).not.toContain(number);
    expect(accountProjectNumber('0123456789abcdef')).toBeNull();

    forgetAccountProject(id);
    expect(accountProjectOf(id)).toBeNull();
    expect(listProjects().map((p) => p.id)).toContain(id);
  });
});
