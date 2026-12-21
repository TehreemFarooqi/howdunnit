import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INVOKE_ARGS, IPC } from '../../../src/shared/ipc-contract';
import type { NotesStatus, PrepareDisclosure } from '../../../src/shared/types';
import type { PrepareDeps } from '../../../src/main/ipc/project';
import { providerFingerprint, PREPARE_FIRST } from '../../../src/main/services/project/consent-text';
import { PROVIDER_CHANGED_ON_SHEET } from '../../../src/main/services/project/consent-text';
import { BUILD_RUNNING } from '../../../src/main/services/notes/notes';
import { NOT_FROM_THIS_WINDOW } from '../../../src/main/ipc/handle';

const h = vi.hoisted(() => ({
  handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
}));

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
const fp = (model = 'fake-model', baseURL?: string, providerId = 'fake'): string =>
  providerFingerprint({ providerId, model, ...(baseURL ? { baseURL } : {}) });
const GOOD = { projectId: 'p1', fingerprint: fp() };
const CHANGED = PROVIDER_CHANGED_ON_SHEET;

const status = (over: Partial<NotesStatus> = {}): NotesStatus =>
  ({
    consent: null,
    staleNote: null,
    notes: [],
    missing: 0,
    pendingHistory: 0,
    blocked: null,
    running: false,
    progress: null,
    last: null,
    ...over,
  }) as NotesStatus;

describe('the prepare channels contract', () => {
  const prepare = INVOKE_ARGS[IPC.projectPrepare];
  it('names the channels and drops project:connect', () => {
    expect(IPC.projectPrepare).toBe('project:prepare');
    expect(IPC.projectDisclosure).toBe('project:disclosure');
    expect((IPC as Record<string, string>).projectConnect).toBeUndefined();
  });
  it('accepts exactly the two keys (project id, fingerprint)', () => {
    expect(prepare.safeParse([GOOD]).success).toBe(true);
    for (const bad of [
      [{ ...GOOD, capUsd: 5 }],
      [{ ...GOOD, projectId: '../x' }],
      [{ ...GOOD, fingerprint: 'a b' }],
      [{ ...GOOD, fingerprint: 'zz' }],
      [{ ...GOOD, provider: 'fake' }],
      [{ projectId: 'p1' }],
      [{ ...GOOD, extra: 1 }],
      [{ ...GOOD, build: true }],
      [{ ...GOOD, build: false }],
      [{ ...GOOD, path: 'C:\\x' }],
      [],
      [GOOD, GOOD],
    ]) {
      expect(prepare.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it('the disclosure channel takes one project id', () => {
    const s = INVOKE_ARGS[IPC.projectDisclosure];
    expect(s.safeParse(['p1']).success).toBe(true);
    for (const bad of [[], ['../x'], [1], ['p1', 'x']])
      expect(s.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe('project:prepare and project:disclosure handlers', () => {
  let deps: PrepareDeps;
  let state: { provider: string; model: string; baseURL?: string; notes: NotesStatus };
  let prepare: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    h.handle.clear();
    state = { provider: 'fake', model: 'fake-model', notes: status() };
    prepare = vi.fn(async () => undefined);
    deps = {
      connect: { prepare } as never,
      projectName: (id: string) => {
        if (id !== 'p1') throw new Error('Unknown project.');
        return 'example';
      },
      llm: () => ({
        provider: state.provider,
        model: state.model,
        ...(state.baseURL ? { baseURL: state.baseURL } : {}),
      }),
      providerName: () => 'Fake',
      pricing: () => 'known',
      notes: { status: () => state.notes },
    };
    const handleMod = await import('../../../src/main/ipc/handle');
    handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
    handleMod.setWindowIds({ main: () => MAIN, bar: () => 1 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    (await import('../../../src/main/ipc/project')).registerProjectPrepareIpc(deps);
  });

  describe('project:prepare', () => {
    it('from the main window prepares the project', async () => {
      await invoke(IPC.projectPrepare, event(MAIN), GOOD);
      expect(prepare).toHaveBeenCalledWith('p1', expect.any(Function), expect.any(Function));
    });
    it('answers that the prepare started, or that the account has no plan yet and a plan is to be chosen first', async () => {
      expect(await invoke(IPC.projectPrepare, event(MAIN), GOOD)).toEqual({ ok: true });
      const { PlanNeededError } = await import('../../../src/main/services/project/project-connect');
      prepare.mockRejectedValue(new PlanNeededError());
      expect(await invoke(IPC.projectPrepare, event(MAIN), GOOD)).toEqual({ ok: false, reason: 'plan-needed' });
    });
    it('hands the connect service a check of the agreed fingerprint against the settings at the moment it is asked', async () => {
      await invoke(IPC.projectPrepare, event(MAIN), GOOD);
      const stillAgreed = prepare.mock.calls[0][2] as () => boolean;
      expect(stillAgreed()).toBe(true);
      state.provider = 'openai'; // changed in Settings while the folder is read
      expect(stillAgreed()).toBe(false);
      state.provider = 'fake';
      state.baseURL = 'http://elsewhere.test/v1';
      expect(stillAgreed()).toBe(false);
    });
    it('sends progress to the sender only', async () => {
      const e = event(MAIN);
      prepare.mockImplementation(async (_i, on: (p: unknown) => void) => on({ phase: 'files' }));
      await invoke(IPC.projectPrepare, e, GOOD);
      expect(e.sender.send).toHaveBeenCalledWith(IPC.evProjectProgress, { phase: 'files', thenBuild: true });
    });
    it('marks every progress event of a prepare with thenBuild, because a build always follows', async () => {
      prepare.mockImplementation(async (_i, on: (p: unknown) => void) => on({ phase: 'code', done: 1, total: 2 }));
      const e = event(MAIN);
      await invoke(IPC.projectPrepare, e, GOOD);
      expect(e.sender.send.mock.calls[0][1]).toEqual({ phase: 'code', done: 1, total: 2, thenBuild: true });
    });
    it('refuses with the fixed sentence when the provider is no longer the configured one, and calls nothing', async () => {
      state.provider = 'openai';
      await expect(invoke(IPC.projectPrepare, event(MAIN), GOOD)).rejects.toThrow(CHANGED);
      expect(prepare).not.toHaveBeenCalled();
    });
    it('refuses when the model changed after the sheet opened, and calls nothing', async () => {
      state.model = 'another-model';
      await expect(invoke(IPC.projectPrepare, event(MAIN), GOOD)).rejects.toThrow(CHANGED);
      expect(prepare).not.toHaveBeenCalled();
    });
    it('refuses when the base URL changed after the sheet opened, and calls nothing', async () => {
      const before = { ...GOOD, fingerprint: fp('fake-model', 'http://a.test/v1') };
      state.baseURL = 'http://a.test/v1';
      await invoke(IPC.projectPrepare, event(MAIN), before);
      expect(prepare).toHaveBeenCalledTimes(1);
      prepare.mockClear();
      state.baseURL = 'http://b.test/v1';
      await expect(invoke(IPC.projectPrepare, event(MAIN), before)).rejects.toThrow(CHANGED);
      expect(prepare).not.toHaveBeenCalled();
    });
    it('refuses with the build-running sentence while the project notes are being written, and calls nothing', async () => {
      state.notes = status({ running: true });
      await expect(invoke(IPC.projectPrepare, event(MAIN), GOOD)).rejects.toThrow(BUILD_RUNNING);
      expect(prepare).not.toHaveBeenCalled();
    });
    it('goes on as before when no build is running', async () => {
      state.notes = status({ running: false });
      await invoke(IPC.projectPrepare, event(MAIN), GOOD);
      expect(prepare).toHaveBeenCalledTimes(1);
    });
    it('refuses the overlay and a foreign page before it looks at a running build', async () => {
      state.notes = status({ running: true });
      await expect(invoke(IPC.projectPrepare, event(OVERLAY, page('overlay')), GOOD)).rejects.toThrow(
        NOT_FROM_THIS_WINDOW,
      );
      await expect(invoke(IPC.projectPrepare, event(OVERLAY), GOOD)).rejects.toThrow(NOT_FROM_THIS_WINDOW);
      await expect(invoke(IPC.projectPrepare, event(MAIN, FOREIGN), GOOD)).rejects.toThrow('sender not allowed');
      expect(prepare).not.toHaveBeenCalled();
    });
    it('refuses the overlay and a foreign page', async () => {
      await expect(invoke(IPC.projectPrepare, event(OVERLAY, page('overlay')), GOOD)).rejects.toThrow(
        NOT_FROM_THIS_WINDOW,
      );
      await expect(invoke(IPC.projectPrepare, event(OVERLAY), GOOD)).rejects.toThrow(NOT_FROM_THIS_WINDOW);
      await expect(invoke(IPC.projectPrepare, event(MAIN, FOREIGN), GOOD)).rejects.toThrow('sender not allowed');
      expect(prepare).not.toHaveBeenCalled();
    });
    it('refuses bad arguments', async () => {
      const bad: unknown[] = [
        { ...GOOD, capUsd: 5 },
        { ...GOOD, projectId: '../x' },
        { projectId: 'p1' },
        { ...GOOD, extra: 1 },
        { ...GOOD, build: true },
      ];
      for (const b of bad)
        await expect(invoke(IPC.projectPrepare, event(MAIN), b)).rejects.toThrow('invalid arguments');
      expect(prepare).not.toHaveBeenCalled();
    });
    it('a wrong-window refusal logs nothing about the arguments', async () => {
      const err = vi.mocked(console.error);
      err.mockClear();
      await invoke(IPC.projectPrepare, event(OVERLAY), { ...GOOD }).catch(() => undefined);
      await invoke(IPC.projectPrepare, event(MAIN), { ...GOOD, extra: 'C:\\secret' }).catch(() => undefined);
      expect(JSON.stringify(err.mock.calls)).not.toMatch(/7\.77|secret|example/);
    });
  });

  describe('project:disclosure', () => {
    it('gives the main window the sheet text, written in main', async () => {
      const d = (await invoke(IPC.projectDisclosure, event(MAIN), 'p1')) as PrepareDisclosure;
      expect(d.projectName).toBe('example');
      expect(d.providerId).toBe('fake');
      expect(d.providerName).toBe('Fake');
      expect(d.fingerprint).toBe(fp());
      expect(d.summary).toHaveLength(4);
      expect(d.lines.length).toBeGreaterThan(0);
      expect(d.lines.join('\n')).toContain('Fake');
      expect(d.pricing).toBe('known');
      expect(d).not.toHaveProperty('capUsd');
      expect(d.hasConsent).toBe(false);
      expect(d.blocked).toBeNull();
    });
    it('reports that consent exists', async () => {
      state.notes = status({ consent: { on: true } });
      const d = (await invoke(IPC.projectDisclosure, event(MAIN), 'p1')) as PrepareDisclosure;
      expect(d.hasConsent).toBe(true);
    });
    it('names no cap in the estimate, whatever an older record held', async () => {
      state.notes = status({ consent: { on: false, capUsd: 12 } as never });
      const d = (await invoke(IPC.projectDisclosure, event(MAIN), 'p1')) as PrepareDisclosure;
      expect(JSON.stringify(d.estimate)).not.toMatch(/cap|\$12/i);
      expect(d.hasConsent).toBe(false);
    });
    it('is not blocked when the only reason is that the project is not indexed yet', async () => {
      state.notes = status({ blocked: PREPARE_FIRST });
      expect(((await invoke(IPC.projectDisclosure, event(MAIN), 'p1')) as PrepareDisclosure).blocked).toBeNull();
    });
    it('carries any other reason', async () => {
      state.notes = status({ blocked: 'Add an API key for Fake first.' });
      expect(((await invoke(IPC.projectDisclosure, event(MAIN), 'p1')) as PrepareDisclosure).blocked).toBe(
        'Add an API key for Fake first.',
      );
    });
    it('the fingerprint follows the endpoint and holds no key', async () => {
      state.baseURL = 'http://a.test/v1';
      const d = (await invoke(IPC.projectDisclosure, event(MAIN), 'p1')) as PrepareDisclosure;
      expect(d.fingerprint).toBe(fp('fake-model', 'http://a.test/v1'));
      expect(d.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    });
    it('refuses the overlay, a foreign page and a bad id', async () => {
      await expect(invoke(IPC.projectDisclosure, event(OVERLAY), 'p1')).rejects.toThrow(NOT_FROM_THIS_WINDOW);
      await expect(invoke(IPC.projectDisclosure, event(MAIN, FOREIGN), 'p1')).rejects.toThrow('sender not allowed');
      await expect(invoke(IPC.projectDisclosure, event(MAIN), '../x')).rejects.toThrow('invalid arguments');
    });
    it('an unknown project gives the plain sentence', async () => {
      await expect(invoke(IPC.projectDisclosure, event(MAIN), 'nope')).rejects.toThrow(
        'Something went wrong. Try again.',
      );
    });
  });
});

describe('project:pick', () => {
  it('is accepted from the main window only', async () => {
    vi.resetModules();
    h.handle.clear();
    const handleMod = await import('../../../src/main/ipc/handle');
    handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
    handleMod.setWindowIds({ main: () => MAIN, bar: () => 1 });
    const pick = vi.fn(async () => ({ id: 'p1' }));
    (await import('../../../src/main/ipc/project')).registerProjectPickIpc(pick as never);
    expect(await invoke(IPC.projectPick, event(MAIN))).toEqual({ id: 'p1' });
    await expect(invoke(IPC.projectPick, event(OVERLAY))).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    await expect(invoke(IPC.projectPick, event(MAIN, FOREIGN))).rejects.toThrow('sender not allowed');
    expect(pick).toHaveBeenCalledTimes(1);
  });
});
