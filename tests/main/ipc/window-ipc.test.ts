import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../../src/shared/ipc-contract';
import { NOT_FROM_THIS_WINDOW } from '../../../src/main/ipc/handle';

const h = vi.hoisted(() => ({
  handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  resizeBar: vi.fn(),
  collapseBar: vi.fn(),
  showMainWindow: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  ipcMain: {
    on: vi.fn(),
    handle: (c: string, f: (e: unknown, ...a: unknown[]) => Promise<unknown>) => void h.handle.set(c, f),
  },
}));
vi.mock('../../../src/main/windows/main-window', () => ({
  mainWindowId: () => 2,
  showMainWindow: h.showMainWindow,
}));
vi.mock('../../../src/main/windows/open-overlay', () => ({ resizeBar: h.resizeBar, collapseBar: h.collapseBar }));
vi.mock('../../../src/main/windows/overlay', () => ({
  getOverlay: () => ({ isDestroyed: () => false, webContents: { id: 1 } }),
}));

const MAIN = 2;
const OVERLAY = 1;
const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const page = (name: string) => pathToFileURL(join(rendererDir, name, 'index.html')).href;
const event = (senderId: number, url: string) => ({
  sender: { id: senderId, isDestroyed: () => false, send: vi.fn() },
  senderFrame: { url, parent: null },
});
const fromMain = () => event(MAIN, page('app'));
const fromOverlay = () => event(OVERLAY, page('overlay'));
const foreign = (id: number) =>
  event(id, pathToFileURL(join(tmpdir(), 'elsewhere', 'renderer', 'app', 'index.html')).href);
const WRONG = NOT_FROM_THIS_WINDOW;

beforeEach(async () => {
  vi.resetModules();
  h.handle.clear();
  h.resizeBar.mockClear();
  h.collapseBar.mockClear();
  h.showMainWindow.mockClear();
  const handleMod = await import('../../../src/main/ipc/handle');
  handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
  handleMod.setWindowIds({ main: () => MAIN, bar: () => OVERLAY });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const mod = await import('../../../src/main/ipc/windows');
  mod.registerWindowIpc();
});
const invoke = (channel: string, e: unknown, ...args: unknown[]) => h.handle.get(channel)!(e, ...args);

describe('window:show-main', () => {
  it('shows the main window on Home for the bar', async () => {
    expect(IPC.windowShowMain).toBe('window:show-main');
    await invoke(IPC.windowShowMain, fromOverlay());
    expect(h.showMainWindow).toHaveBeenCalledWith({ view: 'home' });
    expect(h.showMainWindow).toHaveBeenCalledTimes(1);
  });
  it('refuses the main window, a foreign page and extra arguments', async () => {
    await expect(invoke(IPC.windowShowMain, fromMain())).rejects.toThrow(WRONG);
    await expect(invoke(IPC.windowShowMain, foreign(OVERLAY))).rejects.toThrow('sender not allowed');
    await expect(invoke(IPC.windowShowMain, fromOverlay(), 1)).rejects.toThrow('invalid arguments');
    expect(h.showMainWindow).not.toHaveBeenCalled();
  });
});

describe('overlay:resize', () => {
  it('sets the height of the bar for the bar', async () => {
    expect(IPC.overlayResize).toBe('overlay:resize');
    await invoke(IPC.overlayResize, fromOverlay(), 320);
    expect(h.resizeBar).toHaveBeenCalledWith(320);
    await invoke(IPC.overlayResize, fromOverlay(), 1);
    await invoke(IPC.overlayResize, fromOverlay(), 4000);
    expect(h.resizeBar).toHaveBeenCalledTimes(3);
  });
  it('refuses the main window and a foreign page', async () => {
    await expect(invoke(IPC.overlayResize, fromMain(), 320)).rejects.toThrow(WRONG);
    await expect(invoke(IPC.overlayResize, foreign(OVERLAY), 320)).rejects.toThrow('sender not allowed');
    expect(h.resizeBar).not.toHaveBeenCalled();
  });
  it('refuses anything but one integer from 1 to 4000', async () => {
    for (const bad of [0, -1, 4001, 1.5, NaN, Infinity, '300', null, undefined, {}, [300]]) {
      await expect(invoke(IPC.overlayResize, fromOverlay(), bad)).rejects.toThrow('invalid arguments');
    }
    await expect(invoke(IPC.overlayResize, fromOverlay())).rejects.toThrow('invalid arguments');
    await expect(invoke(IPC.overlayResize, fromOverlay(), 300, 2)).rejects.toThrow('invalid arguments');
    expect(h.resizeBar).not.toHaveBeenCalled();
  });
});

describe('overlay:collapse', () => {
  it('tells main the state the bar page is in, for the bar', async () => {
    expect(IPC.overlayCollapse).toBe('overlay:collapse');
    await invoke(IPC.overlayCollapse, fromOverlay(), true);
    await invoke(IPC.overlayCollapse, fromOverlay(), false);
    expect(h.collapseBar.mock.calls).toEqual([[true], [false]]);
  });
  it('refuses the main window and a foreign page', async () => {
    await expect(invoke(IPC.overlayCollapse, fromMain(), true)).rejects.toThrow(WRONG);
    await expect(invoke(IPC.overlayCollapse, foreign(OVERLAY), true)).rejects.toThrow('sender not allowed');
    expect(h.collapseBar).not.toHaveBeenCalled();
  });
  it('refuses anything but one boolean', async () => {
    for (const bad of [0, 1, 'true', null, undefined, {}, [true]]) {
      await expect(invoke(IPC.overlayCollapse, fromOverlay(), bad)).rejects.toThrow('invalid arguments');
    }
    await expect(invoke(IPC.overlayCollapse, fromOverlay())).rejects.toThrow('invalid arguments');
    await expect(invoke(IPC.overlayCollapse, fromOverlay(), true, false)).rejects.toThrow('invalid arguments');
    expect(h.collapseBar).not.toHaveBeenCalled();
  });
});

describe('the channels the bar no longer has', () => {
  it('are not in the contract and not registered', () => {
    const gone = [
      'window:open-overlay',
      'window:close-overlay',
      'window:open-settings',
      'overlay:set-privacy',
      'overlay:minimize',
    ];
    for (const name of gone) {
      expect(Object.values(IPC)).not.toContain(name);
      expect(h.handle.has(name)).toBe(false);
    }
  });
});

describe('the quit channel is gone', () => {
  it('has no app:quit in the contract or the registry', async () => {
    expect(Object.values(IPC)).not.toContain('app:quit');
    expect(h.handle.has('app:quit')).toBe(false);
  });
});
