import { tempDir } from '../../helpers/temp';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ProjectsService from '../../../src/main/services/project/projects';
import type * as SemanticSync from '../../../src/main/services/notes/semantic-sync';
import { INVOKE_ARGS, IPC } from '../../../src/shared/ipc-contract';
import type { MeetingState } from '../../../src/shared/types';
import { NOT_FROM_THIS_WINDOW } from '../../../src/main/ipc/handle';
import { STOP_WORK_FIRST } from '../../../src/main/services/project/projects';

const h = vi.hoisted(() => ({
  handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  dir: '',
  calls: [] as string[],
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

vi.mock('../../../src/main/services/notes/semantic-sync', async (importOriginal) => {
  const real = await importOriginal<typeof SemanticSync>();
  return {
    ...real,
    stopSemanticSync: (path: string) => void h.calls.push(`stop:${existsSync(path) ? 'file-present' : 'file-gone'}`),
  };
});

const MAIN = 2;
const OVERLAY = 1;
const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const page = (name: string) => pathToFileURL(join(rendererDir, name, 'index.html')).href;
const event = (id: number, url = page('app')) => ({
  sender: { id, isDestroyed: () => false, send: vi.fn() },
  senderFrame: { url, parent: null },
});
const invoke = (e: unknown, ...a: unknown[]) => h.handle.get(IPC.projectRemove)!(e, ...a);

describe('project:remove contract', () => {
  it('takes one project id and nothing else', () => {
    const schema = INVOKE_ARGS[IPC.projectRemove];
    expect(IPC.projectRemove).toBe('project:remove');
    expect(schema.safeParse(['0123456789abcdef']).success).toBe(true);
    for (const bad of [[], [''], ['../x'], ['a/b'], [42], ['0123456789abcdef', 'extra']])
      expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe('project:remove handler', () => {
  let base = '';
  let folder = '';
  let id = '';
  let notes: { status: ReturnType<typeof vi.fn>; forget: ReturnType<typeof vi.fn> };
  let state: { meeting: MeetingState; connect: boolean; bar: boolean };
  let svc: typeof ProjectsService;
  let freePlace: ReturnType<typeof vi.fn<(project: string) => void>>;

  beforeEach(async () => {
    base = tempDir('remove-ipc-');
    h.dir = join(base, 'userData');
    h.calls = [];
    mkdirSync(h.dir, { recursive: true });
    vi.resetModules();
    h.handle.clear();
    notes = {
      status: vi.fn(() => ({ running: false })),
      forget: vi.fn(
        () => void h.calls.push(`forget:${existsSync(svc.indexPathFor(id)) ? 'file-present' : 'file-gone'}`),
      ),
    };
    state = { meeting: 'idle', connect: false, bar: false };
    freePlace = vi.fn();
    const handleMod = await import('../../../src/main/ipc/handle');
    handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
    handleMod.setWindowIds({ main: () => MAIN, bar: () => 1 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    svc = await import('../../../src/main/services/project/projects');
    folder = join(base, 'example');
    mkdirSync(folder);
    id = svc.addProject(folder).id;
    mkdirSync(join(h.dir, 'projects'), { recursive: true });
    writeFileSync(svc.indexPathFor(id), 'x');
    (await import('../../../src/main/ipc/project')).registerProjectRemoveIpc({
      meetingState: () => state.meeting,
      connectBusy: () => state.connect,
      barExists: () => state.bar,
      notes: notes as never,
      freePlace,
    });
  });

  const listed = (): string[] => svc.listProjects().map((p) => p.id);
  const refusedAndKept = async (sentence: string): Promise<void> => {
    await expect(invoke(event(MAIN), id)).rejects.toThrow(sentence);
    expect(listed()).toEqual([id]);
    expect(existsSync(svc.indexPathFor(id))).toBe(true);
    expect(notes.forget).not.toHaveBeenCalled();
  };

  it('removes from the main window: index gone, entry gone, folder kept', async () => {
    await invoke(event(MAIN), id);
    expect(listed()).toEqual([]);
    expect(existsSync(svc.indexPathFor(id))).toBe(false);
    expect(existsSync(folder)).toBe(true);
  });
  it('frees the place of a project that had a number with the account, once it is gone, and says nothing of others', async () => {
    const number = svc.accountProjectNumber(id);
    await invoke(event(MAIN), id);
    expect(freePlace).toHaveBeenCalledExactlyOnceWith(number);
    const other = svc.addProject(folder).id;
    await invoke(event(MAIN), other);
    expect(freePlace).toHaveBeenCalledOnce();
  });
  it('frees no place when the removal is refused', async () => {
    svc.accountProjectNumber(id);
    state.connect = true;
    await refusedAndKept(STOP_WORK_FIRST);
    expect(freePlace).not.toHaveBeenCalled();
  });
  it('refuses the overlay window, a page outside out/renderer, and a bad id', async () => {
    await expect(invoke(event(OVERLAY, page('overlay')), id)).rejects.toThrow();
    await expect(invoke(event(OVERLAY, page('app')), id)).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    await expect(invoke(event(MAIN, 'https://example.com/app/index.html'), id)).rejects.toThrow('sender not allowed');
    await expect(invoke(event(MAIN), '../x')).rejects.toThrow('invalid arguments');
    expect(listed()).toEqual([id]);
  });
  it('refuses while that project is being indexed', async () => {
    const { startIndex } = await import('../../../src/main/services/project/indexer');
    const worker = Object.assign(new EventEmitter(), { terminate: vi.fn(async () => 0) });
    const entry = svc.getProject(id)!;
    const running = startIndex({
      project: entry,
      dbPath: svc.indexPathFor(id),
      workerFile: 'w.js',
      onProgress: () => {},
      spawn: () => worker as never,
    });
    await refusedAndKept(STOP_WORK_FIRST);
    worker.emit('message', { type: 'error', message: 'Indexing failed' });
    await expect(running).rejects.toThrow();
  });
  it('refuses while the notes build of that project runs', async () => {
    notes.status.mockReturnValue({ running: true });
    await refusedAndKept(STOP_WORK_FIRST);
    expect(notes.status).toHaveBeenCalledWith(id);
  });
  it('refuses while a meeting is active, but not when it is idle or ended in an error', async () => {
    for (const meeting of ['listening', 'starting'] as const) {
      state.meeting = meeting;
      await refusedAndKept(STOP_WORK_FIRST);
    }
    state.meeting = 'error';
    await invoke(event(MAIN), id);
    expect(listed()).toEqual([]);
  });
  it('refuses while the bar exists even though the meeting is still idle, and goes through with no bar', async () => {
    state.bar = true; // meeting:agree makes the bar before the bar's start changes the state
    await refusedAndKept(STOP_WORK_FIRST);
    state.bar = false;
    await invoke(event(MAIN), id);
    expect(listed()).toEqual([]);
  });
  it('refuses while a connect is in flight, for any project', async () => {
    state.connect = true;
    await refusedAndKept(STOP_WORK_FIRST);
  });
  it('is not stopped by a notes status that throws for an unknown id', async () => {
    notes.status.mockImplementation(() => {
      throw new Error('Unknown project.');
    });
    await invoke(event(MAIN), id);
    expect(listed()).toEqual([]);
    expect(notes.forget).toHaveBeenCalledWith(id);
  });
  it('leaves the project in the list and says "in use" when the index cannot be deleted', async () => {
    rmSync(svc.indexPathFor(id), { force: true });
    mkdirSync(svc.indexPathFor(id)); // a directory where the database should be: the removal fails everywhere
    await refusedAndKept('The index is in use. Try again in a moment.');
  });
  it('stops the vector sync before the index is deleted, and forgets the notes after it', async () => {
    await invoke(event(MAIN), id);
    expect(h.calls).toEqual(['stop:file-present', 'forget:file-gone']);
    expect(notes.forget).toHaveBeenCalledWith(id);
  });
});
