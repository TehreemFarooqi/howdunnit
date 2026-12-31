import { tempDir } from '../../helpers/temp';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ProjectsService from '../../../src/main/services/project/projects';
import type * as ProjectIpc from '../../../src/main/ipc/project';
import { INVOKE_ARGS, IPC } from '../../../src/shared/ipc-contract';
import { NOT_FROM_THIS_WINDOW } from '../../../src/main/ipc/handle';
import { CURSOR_NOTICE_KEY, storedCoverageSummary } from '../../../src/main/brain/index/coverage';
import { REPO_SCHEMA, Store } from '../../../src/main/brain/index/store';
import type { Coverage } from '../../../src/main/brain/types';
import { cardView } from '../../../src/renderer/app/home/project-card';
import type { ListedProject } from '../../../src/shared/types';
import { homeProject, notesStatus } from '../../helpers/home-fixtures';

const h = vi.hoisted(() => ({
  handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  dir: '',
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => h.dir, getVersion: () => '0', getAppPath: () => '' },
  ipcMain: {
    on: vi.fn(),
    handle: (c: string, f: (e: unknown, ...a: unknown[]) => Promise<unknown>) => void h.handle.set(c, f),
  },
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return [];
    }
    static fromWebContents(): null {
      return null;
    }
  },
  dialog: { showMessageBox: vi.fn(), showOpenDialog: vi.fn() },
  shell: {},
  clipboard: {},
  safeStorage: {},
}));

const MAIN = 2;
const OVERLAY = 1;
const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const page = (name: string) => pathToFileURL(join(rendererDir, name, 'index.html')).href;
const event = (id: number, url = page('app')) => ({
  sender: { id, isDestroyed: () => false, send: vi.fn() },
  senderFrame: { url, parent: null },
});
const invoke = (e: unknown) => h.handle.get(IPC.projectList)!(e);

const pendingCoverage = (projectDir: string, cursorNotice = 2): Coverage => ({
  projectDir,
  sessions: { included: 2, keptFromDeleted: 0, subagentRuns: 0 },
  excludedSessions: [],
  suggestedPreviousLocations: [],
  memoryFiles: 0,
  repo: { files: 3, skipped: {} },
  commits: 1,
  unknownRecordTypes: {},
  malformedLines: 0,
  historyAvailable: true,
  cursorNotice,
  tookMs: 5,
});

describe('project:list contract', () => {
  it('takes no arguments', () => {
    expect(IPC.projectList).toBe('project:list');
    expect(INVOKE_ARGS[IPC.projectList].safeParse([]).success).toBe(true);
    expect(INVOKE_ARGS[IPC.projectList].safeParse(['extra']).success).toBe(false);
  });
});

describe('project:list handler and pending notice delivery', () => {
  let base = '';
  let folder = '';
  let id = '';
  let dbPath = '';
  let svc: typeof ProjectsService;
  let projectMod: typeof ProjectIpc;

  beforeEach(async () => {
    base = tempDir('list-ipc-');
    h.dir = join(base, 'userData');
    mkdirSync(h.dir, { recursive: true });
    vi.resetModules();
    h.handle.clear();
    const handleMod = await import('../../../src/main/ipc/handle');
    handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
    handleMod.setWindowIds({ main: () => MAIN, bar: () => OVERLAY });
    svc = await import('../../../src/main/services/project/projects');
    projectMod = await import('../../../src/main/ipc/project');
    folder = join(base, 'example');
    mkdirSync(folder);
    id = svc.addProject(folder).id;
    dbPath = svc.indexPathFor(id);
    const store = new Store(dbPath);
    try {
      store.meta.set('coverage', JSON.stringify(pendingCoverage(folder, 2)));
      // The mark of a finished file index, without which a project is not listed as read.
      store.meta.set('repo-schema', String(REPO_SCHEMA));
      store.meta.set(CURSOR_NOTICE_KEY, 'pending');
    } finally {
      store.close();
    }
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('keeps notice pending across internal listProjects, storedCoverageSummary, and projectInfo lookups until project:list serves the window', async () => {
    projectMod.registerProjectListIpc();
    expect(storedCoverageSummary(dbPath)?.notices).toHaveLength(1);
    expect(svc.listProjects()[0]).toMatchObject({ id, indexed: true });
    expect(projectMod.projectInfo(id)).toMatchObject({ id, indexed: true, name: 'example' });

    const beforeWindow = new Store(dbPath);
    try {
      expect(beforeWindow.meta.get(CURSOR_NOTICE_KEY)).toBe('pending');
    } finally {
      beforeWindow.close();
    }

    await expect(invoke(event(OVERLAY))).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    const stillPending = new Store(dbPath);
    try {
      expect(stillPending.meta.get(CURSOR_NOTICE_KEY)).toBe('pending');
    } finally {
      stillPending.close();
    }

    const listed = (await invoke(event(MAIN))) as Array<{
      id: string;
      indexed: boolean;
      summary: { notices?: string[] };
    }>;
    expect(listed[0].indexed).toBe(true);
    expect(listed[0].summary.notices).toHaveLength(1);
    expect(listed[0].summary.notices?.[0]).toMatch(/\b2\b/);

    const afterWindow = new Store(dbPath);
    try {
      expect(afterWindow.meta.get(CURSOR_NOTICE_KEY)).toBe('delivered');
    } finally {
      afterWindow.close();
    }
  });

  it('still lists the project as indexed if marking the notice delivered throws', async () => {
    projectMod.registerProjectListIpc({
      listProjects: svc.listProjects,
      indexPathFor: svc.indexPathFor,
      notesStatus: () => notesStatus(),
      markNoticeDelivered: (): boolean => {
        throw Object.assign(new Error('SQLITE_BUSY: database is locked'), { code: 'ERR_SQLITE_ERROR' });
      },
    });
    const thrownListed = (await invoke(event(MAIN))) as Array<{
      id: string;
      indexed: boolean;
      summary: { notices?: string[] };
    }>;
    expect(thrownListed[0].indexed).toBe(true);
    expect(thrownListed[0].summary.notices).toHaveLength(1);
    expect(thrownListed[0].summary.notices?.[0]).toMatch(/\b2\b/);
  });

  it('still lists the project as indexed while a WAL write lock is held past busy_timeout', async () => {
    projectMod.registerProjectListIpc();
    const holder = new DatabaseSync(dbPath);
    holder.exec('PRAGMA journal_mode = WAL; BEGIN IMMEDIATE');
    try {
      const started = Date.now();
      const lockedListed = (await invoke(event(MAIN))) as Array<{
        id: string;
        indexed: boolean;
        summary: { notices?: string[] };
      }>;
      // The mark must not wait out the 2000 ms busy timeout on the main thread.
      expect(Date.now() - started).toBeLessThan(1000);
      expect(lockedListed[0].indexed).toBe(true);
      expect(lockedListed[0].summary.notices).toHaveLength(1);
    } finally {
      holder.exec('ROLLBACK');
      holder.close();
    }
    const stillPending = new Store(dbPath);
    try {
      expect(stillPending.meta.get(CURSOR_NOTICE_KEY)).toBe('pending');
    } finally {
      stillPending.close();
    }
    await invoke(event(MAIN));
    const delivered = new Store(dbPath);
    try {
      expect(delivered.meta.get(CURSOR_NOTICE_KEY)).toBe('delivered');
    } finally {
      delivered.close();
    }
  });

  it('marks an index once after the mark succeeds, and tries again after a failed mark', async () => {
    let succeed = false;
    const mark = vi.fn(() => succeed);
    projectMod.registerProjectListIpc({
      listProjects: svc.listProjects,
      indexPathFor: svc.indexPathFor,
      notesStatus: () => notesStatus(),
      markNoticeDelivered: mark,
    });
    await invoke(event(MAIN));
    await invoke(event(MAIN));
    expect(mark).toHaveBeenCalledTimes(2);
    succeed = true;
    await invoke(event(MAIN));
    await invoke(event(MAIN));
    await invoke(event(MAIN));
    expect(mark).toHaveBeenCalledTimes(3);
  });

  it('does not remember an index whose mark threw', async () => {
    let fail = true;
    const mark = vi.fn(() => {
      if (fail) throw new Error('locked');
      return true;
    });
    projectMod.registerProjectListIpc({
      listProjects: svc.listProjects,
      indexPathFor: svc.indexPathFor,
      notesStatus: () => notesStatus(),
      markNoticeDelivered: mark,
    });
    await invoke(event(MAIN));
    fail = false;
    await invoke(event(MAIN));
    await invoke(event(MAIN));
    expect(mark).toHaveBeenCalledTimes(2);
  });

  it('answers with the list and the notes statuses of one moment, so the row for reading the code stays when the build takes over', async () => {
    let building = false;
    projectMod.registerProjectListIpc({
      listProjects: () => {
        // Reading ends and the build starts right after the list was taken.
        queueMicrotask(() => (building = true));
        return [homeProject(building ? {} : { indexing: true, summary: null })];
      },
      indexPathFor: svc.indexPathFor,
      notesStatus: () => notesStatus({ running: building, notes: [] }),
      markNoticeDelivered: () => true,
    });
    const indexRow = async (): Promise<string | undefined> => {
      const [p] = (await invoke(event(MAIN))) as ListedProject[];
      const progress = { projectId: p.id, phase: 'code' as const, thenBuild: true };
      return cardView(p, p.notes, progress).progress?.rows.find((r) => r.key === 'index')?.state;
    };
    expect(await indexRow()).toBe('running');
    expect(await indexRow()).toBe('done');
  });

  it('still lists every project when the notes status of one cannot be read', async () => {
    projectMod.registerProjectListIpc({
      listProjects: () => [homeProject({ id: 'a' }), homeProject({ id: 'b' })],
      indexPathFor: svc.indexPathFor,
      notesStatus: (project) => {
        if (project === 'a') throw new Error('locked');
        return notesStatus();
      },
      markNoticeDelivered: () => true,
    });
    const listed = (await invoke(event(MAIN))) as ListedProject[];
    expect(listed.map((p) => [p.id, p.notes?.usable ?? null])).toEqual([
      ['a', null],
      ['b', true],
    ]);
  });
});
