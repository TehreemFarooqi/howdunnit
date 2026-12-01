import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INVOKE_ARGS, IPC } from '../../../src/shared/ipc-contract';
import type { CatchUpIpcDeps } from '../../../src/main/ipc/project';
import { NOT_FROM_THIS_WINDOW } from '../../../src/main/ipc/handle';
import { MSG_CONNECT_BUSY, MSG_FOLDER_UNREADABLE } from '../../../src/main/services/project/project-connect';
import { MEETING_RUNNING } from '../../../src/main/services/project/consent-text';

const h = vi.hoisted(() => ({ handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>() }));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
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
const invoke = (channel: string, e: unknown, ...a: unknown[]) => h.handle.get(channel)!(e, ...a);
const FOREIGN = pathToFileURL(join(tmpdir(), 'elsewhere', 'index.html')).href;
const RESULT = { changedFiles: 2, stalePages: 1, started: true, off: false, blocked: null };

describe('the project:catch-up channel contract', () => {
  const s = INVOKE_ARGS[IPC.projectCatchUp];
  it('is named, replaces project:index, and takes one project id and nothing else', () => {
    expect(IPC.projectCatchUp).toBe('project:catch-up');
    expect((IPC as Record<string, string>).projectIndex).toBeUndefined();
    expect(s.safeParse(['p1']).success).toBe(true);
    for (const bad of [[], [''], ['../x'], [1], ['p1', 'x'], ['p1', 5], [{ projectId: 'p1' }]])
      expect(s.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe('project:catch-up handler', () => {
  let run: ReturnType<typeof vi.fn>;
  let state: { folder: boolean; connectBusy: boolean; meeting: boolean };
  beforeEach(async () => {
    vi.resetModules();
    h.handle.clear();
    state = { folder: true, connectBusy: false, meeting: false };
    run = vi.fn(async () => RESULT);
    const deps: CatchUpIpcDeps = {
      catchUp: { run } as never,
      folderExists: (id) => {
        if (id !== 'p1') throw new Error('Unknown project.');
        return state.folder;
      },
      connectBusy: () => state.connectBusy,
      meetingActive: () => state.meeting,
    };
    (await import('../../../src/main/ipc/handle')).setSenderPolicy({ devOrigin: null, rendererDir });
    (await import('../../../src/main/ipc/handle')).setWindowIds({ main: () => MAIN, bar: () => 1 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    (await import('../../../src/main/ipc/project')).registerProjectCatchUpIpc(deps);
  });

  it('from the main window returns the result, with progress to the sender only', async () => {
    const e = event(MAIN);
    run.mockImplementation(async (_id: string, on: (p: unknown) => void) => (on({ phase: 'files' }), RESULT));
    expect(await invoke(IPC.projectCatchUp, e, 'p1')).toEqual(RESULT);
    expect(run).toHaveBeenCalledWith('p1', expect.any(Function));
    expect(e.sender.send).toHaveBeenCalledWith(IPC.evProjectProgress, { phase: 'files' });
    expect(e.sender.send.mock.calls[0][1]).not.toHaveProperty('thenBuild');
  });
  it('refuses the overlay and a foreign page', async () => {
    await expect(invoke(IPC.projectCatchUp, event(OVERLAY, page('overlay')), 'p1')).rejects.toThrow(
      NOT_FROM_THIS_WINDOW,
    );
    await expect(invoke(IPC.projectCatchUp, event(OVERLAY), 'p1')).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    await expect(invoke(IPC.projectCatchUp, event(MAIN, FOREIGN), 'p1')).rejects.toThrow('sender not allowed');
    expect(run).not.toHaveBeenCalled();
  });
  it('refuses bad arguments', async () => {
    for (const bad of [['../x'], [''], [5], ['p1', 'extra']])
      await expect(invoke(IPC.projectCatchUp, event(MAIN), ...bad)).rejects.toThrow('invalid arguments');
    expect(run).not.toHaveBeenCalled();
  });
  it('a folder that is gone builds nothing and says so', async () => {
    state.folder = false;
    await expect(invoke(IPC.projectCatchUp, event(MAIN), 'p1')).rejects.toThrow(MSG_FOLDER_UNREADABLE);
    expect(run).not.toHaveBeenCalled();
  });
  it('refuses while a prepare is running or a meeting is active', async () => {
    state.connectBusy = true;
    await expect(invoke(IPC.projectCatchUp, event(MAIN), 'p1')).rejects.toThrow(MSG_CONNECT_BUSY);
    state.connectBusy = false;
    state.meeting = true;
    await expect(invoke(IPC.projectCatchUp, event(MAIN), 'p1')).rejects.toThrow(MEETING_RUNNING);
    expect(run).not.toHaveBeenCalled();
  });
});
