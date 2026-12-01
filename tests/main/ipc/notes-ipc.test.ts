import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../../src/shared/ipc-contract';
import { DEFAULT_SETTINGS } from '../../../src/shared/constants';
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
  },
  dialog: { showMessageBox: vi.fn() },
  shell: {},
  clipboard: {},
  safeStorage: {},
}));

const SETUP = 2;
const OVERLAY = 1;
const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const page = (name: string) => pathToFileURL(join(rendererDir, name, 'index.html')).href;
const event = (senderId: number, url = page('app')) => ({
  sender: { id: senderId, isDestroyed: () => false, send: vi.fn() },
  senderFrame: { url, parent: null },
});

function fakeService() {
  const status = { consent: null, running: false, progress: null, last: null, notes: [], missing: 0, blocked: null };
  return {
    build: vi.fn(async () => undefined),
    status: vi.fn(() => status),
    delete: vi.fn(),
    stop: vi.fn(() => status),
  };
}

describe('notes handlers', () => {
  let svc: ReturnType<typeof fakeService>;
  beforeEach(async () => {
    vi.resetModules();
    h.handle.clear();
    svc = fakeService();
    const handleMod = await import('../../../src/main/ipc/handle');
    handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
    handleMod.setWindowIds({ main: () => SETUP, bar: () => OVERLAY });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const mod = await import('../../../src/main/ipc/notes');
    mod.registerNotesIpc(svc as never);
  });
  const invoke = (channel: string, e: unknown, ...args: unknown[]) => h.handle.get(channel)!(e, ...args);

  it('registers the three channels, and there is no channel that turns the project notes off or changes a spending limit', () => {
    for (const c of [IPC.notesBuild, IPC.notesStatus, IPC.notesStop]) expect(h.handle.has(c), c).toBe(true);
    expect([...h.handle.keys()].filter((c) => c.startsWith('notes:')).sort()).toEqual([
      'notes:build',
      'notes:status',
      'notes:stop',
    ]);
    expect('notesSetConsent' in IPC).toBe(false);
    expect('notesSetCap' in IPC).toBe(false);
  });

  it('serves the setup window', async () => {
    await invoke(IPC.notesBuild, event(SETUP), 'p1');
    expect(svc.build).toHaveBeenCalledWith('p1');
    await invoke(IPC.notesStatus, event(SETUP), 'p1');
    await invoke(IPC.notesStop, event(SETUP), 'p1');
    expect(svc.stop).toHaveBeenCalledWith('p1');
  });

  it('refuses the overlay, even though it is one of our pages, on every channel', async () => {
    const overlay = event(OVERLAY, page('overlay'));
    await expect(invoke(IPC.notesBuild, overlay, 'p1')).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    await expect(invoke(IPC.notesStatus, overlay, 'p1')).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    await expect(invoke(IPC.notesStop, overlay, 'p1')).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    expect(svc.build).not.toHaveBeenCalled();
    expect(svc.delete).not.toHaveBeenCalled();
    expect(svc.stop).not.toHaveBeenCalled();
  });

  it('refuses a foreign frame, and a window that is not the setup window id even on a settings page', async () => {
    await expect(invoke(IPC.notesBuild, event(SETUP, 'https://evil.example/'), 'p1')).rejects.toThrow(
      'IPC notes:build: sender not allowed',
    );
    await expect(invoke(IPC.notesBuild, event(99), 'p1')).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    await expect(invoke(IPC.notesStop, event(SETUP, 'https://evil.example/'), 'p1')).rejects.toThrow(
      'IPC notes:stop: sender not allowed',
    );
    await expect(invoke(IPC.notesStop, event(99), 'p1')).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    expect(svc.build).not.toHaveBeenCalled();
    expect(svc.stop).not.toHaveBeenCalled();
  });

  it('refuses bad arguments before the service sees them', async () => {
    await expect(invoke(IPC.notesBuild, event(SETUP), 'C:\\project')).rejects.toThrow('invalid arguments');
    for (const bad of [[], [5], ['p1', 'p2'], ['C:\\project']])
      await expect(invoke(IPC.notesStop, event(SETUP), ...bad)).rejects.toThrow('invalid arguments');
    expect(svc.stop).not.toHaveBeenCalled();
  });

  it('has no notes:delete channel: the project notes go only with the project', () => {
    expect(h.handle.has('notes:delete')).toBe(false);
    expect('notesDelete' in IPC).toBe(false);
  });

  it('refuses everything when the setup window is closed', async () => {
    h.handle.clear();
    vi.resetModules();
    const handleMod = await import('../../../src/main/ipc/handle');
    handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
    handleMod.setWindowIds({ main: () => null, bar: () => OVERLAY });
    const mod = await import('../../../src/main/ipc/notes');
    mod.registerNotesIpc(svc as never);
    await expect(invoke(IPC.notesStatus, event(SETUP), 'p1')).rejects.toThrow();
    expect(svc.status).not.toHaveBeenCalled();
  });
});

describe('notesLlmFor', () => {
  const settingsFor = (provider: string, model = '') => {
    const s = structuredClone(DEFAULT_SETTINGS);
    return { ...s, llm: { ...s.llm, provider, model } };
  };
  const load = async () => {
    vi.resetModules();
    return (await import('../../../src/main/services/notes/notes-wiring')).notesLlmFor;
  };

  it('uses the notes model table for cloud providers and needs a key', async () => {
    const notesLlmFor = await load();
    expect(notesLlmFor(settingsFor('openai', 'ignored'), { apiKey: 'k' })).toMatchObject({
      provider: 'openai',
      apiKey: 'k',
      pricing: 'known',
    });
    expect(notesLlmFor(settingsFor('gemini'), { apiKey: null })).toBeNull();
  });

  it('passes an Ollama address on as given; the SDK layer derives the OpenAI-style form from it', async () => {
    const notesLlmFor = await load();
    for (const url of ['http://localhost:11434', 'http://localhost:11434/v1']) {
      expect(notesLlmFor(settingsFor('ollama', 'tiny'), { apiKey: null, baseURL: url })).toMatchObject({
        provider: 'ollama',
        model: 'tiny',
        baseURL: url,
        pricing: 'free',
      });
    }
  });

  it('needs a model for local providers and an endpoint for an OpenAI-compatible one', async () => {
    const notesLlmFor = await load();
    expect(notesLlmFor(settingsFor('ollama', ''), { apiKey: null, baseURL: 'http://localhost:11434' })).toBeNull();
    expect(notesLlmFor(settingsFor('openai-compatible', 'm'), { apiKey: null })).toBeNull();
    expect(
      notesLlmFor(settingsFor('openai-compatible', 'm'), { apiKey: null, baseURL: 'http://x.test/v1' }),
    ).toMatchObject({ baseURL: 'http://x.test/v1', pricing: 'unknown' });
  });
});

describe('notesLlmFor, empty addresses', () => {
  const settingsFor = (provider: string, model: string) => {
    const s = structuredClone(DEFAULT_SETTINGS);
    return { ...s, llm: { ...s.llm, provider, model } };
  };
  it('Ollama with no address is called at its default; a compatible provider with none is not called', async () => {
    vi.resetModules();
    const { notesLlmFor } = await import('../../../src/main/services/notes/notes-wiring');
    const { providerContext } = await import('../../../src/main/services/config/provider-context');
    const ollama = settingsFor('ollama', 'tiny');
    ollama.llm.endpoints.ollama.baseURL = '';
    expect(notesLlmFor(ollama, providerContext('ollama', ollama))).toMatchObject({
      provider: 'ollama',
      baseURL: 'http://localhost:11434',
    });
    const compat = settingsFor('openai-compatible', 'm');
    expect(notesLlmFor(compat, providerContext('openai-compatible', compat))).toBeNull();
    expect(DEFAULT_SETTINGS.llm.endpoints.ollama.baseURL, 'the shared defaults are left alone').toBe(
      'http://localhost:11434',
    );
  });
});
