import { tempDir } from '../../../helpers/temp';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as IndexerService from '../../../../src/main/services/project/indexer';
import type { NotesService } from '../../../../src/main/services/notes/notes';
import { IPC } from '../../../../src/shared/ipc-contract';
import { STOP_WORK_FIRST } from '../../../../src/main/services/project/projects';
import { BUILD_RUNNING } from '../../../../src/main/services/notes/notes';

// The real wiring of src/main/ipc/project.ts: the services and the channels built from the real dependencies, with only the
// index job (a worker) and Electron replaced. The injected-dependency tests elsewhere cannot show that these connections exist.

const h = vi.hoisted(() => ({
  handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  dir: '',
  failIndex: null as null | ((e: Error) => void),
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

// An index job that never finishes until the test ends it: a catch-up (or prepare) stays in flight.
vi.mock('../../../../src/main/services/project/indexer', async (importOriginal) => {
  const real = await importOriginal<typeof IndexerService>();
  return { ...real, startIndex: () => new Promise((_resolve, reject) => void (h.failIndex = reject)) };
});

const MAIN = 2;
const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const page = (name: string) => pathToFileURL(join(rendererDir, name, 'index.html')).href;
const event = (id: number) => ({
  sender: { id, isDestroyed: () => false, send: vi.fn() },
  senderFrame: { url: page('app'), parent: null },
});
const invoke = (channel: string, ...a: unknown[]) => h.handle.get(channel)!(event(MAIN), ...a);

describe('the real wiring in ipc/project.ts', () => {
  let id = '';

  beforeEach(async () => {
    const base = tempDir('project-wiring-');
    h.dir = join(base, 'userData');
    h.failIndex = null;
    mkdirSync(h.dir, { recursive: true });
    vi.resetModules();
    h.handle.clear();
    const handleMod = await import('../../../../src/main/ipc/handle');
    handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
    handleMod.setWindowIds({ main: () => MAIN, bar: () => 1 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const projects = await import('../../../../src/main/services/project/projects');
    const folder = join(base, 'example');
    mkdirSync(folder);
    writeFileSync(join(folder, 'a.ts'), 'export {}');
    id = projects.addProject(folder).id;
    const ipc = await import('../../../../src/main/ipc/project');
    ipc.registerProjectPrepareIpc(undefined);
    ipc.registerProjectCatchUpIpc(undefined);
    ipc.registerProjectRemoveIpc(undefined);
  });

  it('while a catch-up is in flight, prepare and remove are refused with their fixed sentences', async () => {
    const disclosure = (await invoke(IPC.projectDisclosure, id)) as { fingerprint: string };
    const catchUp = invoke(IPC.projectCatchUp, id);
    const caught = catchUp.then(
      () => null,
      (e: Error) => e,
    );
    await vi.waitFor(() => expect(h.failIndex).not.toBeNull());
    await expect(invoke(IPC.projectPrepare, { projectId: id, fingerprint: disclosure.fingerprint })).rejects.toThrow(
      'Already catching up.',
    );
    await expect(invoke(IPC.projectRemove, id)).rejects.toThrow(STOP_WORK_FIRST);
    const { listProjects } = await import('../../../../src/main/services/project/projects');
    expect(listProjects().map((p) => p.id)).toEqual([id]);
    h.failIndex!(new Error('index stopped'));
    expect(await caught).toBeInstanceOf(Error);
    // Once it has ended, remove works again through the same wiring.
    await invoke(IPC.projectRemove, id);
    expect(listProjects()).toEqual([]);
  });

  it('realConnectDeps gives ProjectConnect its "can the build start" check from the notes service', async () => {
    const { realConnectDeps } = await import('../../../../src/main/ipc/project');
    const notes = {
      blockedForGrant: vi.fn((_id: string) => BUILD_RUNNING as string | null),
      grantConsent: vi.fn(),
      build: vi.fn(async () => undefined),
      onIndexed: vi.fn(() => null),
      reportProblem: vi.fn(),
      clearProblem: vi.fn(),
    };
    const d = realConnectDeps(() => notes as unknown as NotesService);
    expect(d.blockedReason('p1')).toBe(BUILD_RUNNING);
    expect(notes.blockedForGrant).toHaveBeenCalledWith('p1');
    notes.blockedForGrant.mockReturnValue(null);
    expect(d.blockedReason('p1')).toBeNull();
    d.grantConsent('p1');
    expect(notes.grantConsent).toHaveBeenCalledWith('p1');
    await d.build('p1');
    expect(notes.build).toHaveBeenCalledWith('p1');
    d.onIndexed('p1', { autoStart: false });
    expect(notes.onIndexed).toHaveBeenCalledWith('p1', { autoStart: false });
    d.report('p1', 'm');
    expect(notes.reportProblem).toHaveBeenCalledWith('p1', 'm');
    d.clearProblem('p1');
    expect(notes.clearProblem).toHaveBeenCalledWith('p1');
  });
});
