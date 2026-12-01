import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  registered: new Map<string, () => void>(),
  sent: [] as string[],
  state: 'idle',
  noted: 0,
  visible: true,
  shown: 0,
  shownFocused: 0,
  focused: 0,
  minimized: false,
  restored: 0,
  hasOverlay: true,
  destroyed: false,
  showMain: [] as unknown[],
  unregistered: [] as string[],
  refuse: new Set<string>(),
  throwFor: new Set<string>(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  globalShortcut: {
    unregisterAll: vi.fn(),
    register: (accelerator: string, fn: () => void) => {
      if (h.throwFor.has(accelerator)) throw new Error('invalid accelerator');
      if (h.refuse.has(accelerator)) return false;
      h.registered.set(accelerator, fn);
      return true;
    },
    unregister: (accelerator: string) => {
      h.unregistered.push(accelerator);
      h.registered.delete(accelerator);
    },
  },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: class {},
  dialog: {},
}));
vi.mock('../../src/main/services/config/settings', () => ({
  settings: () => ({ get: () => ({ hotkeys: { toggleVisibility: 'T', askNow: 'A' } }) }),
}));
vi.mock('../../src/main/windows/overlay', () => ({
  getOverlay: () =>
    !h.hasOverlay
      ? null
      : {
          webContents: { send: (c: string) => h.sent.push(c) },
          isDestroyed: () => h.destroyed,
          isVisible: () => h.visible,
          isMinimized: () => h.minimized,
          restore: () => {
            h.restored++;
            h.minimized = false;
          },
          showInactive: () => {
            h.shown++;
            h.visible = true;
          },
          show: () => void h.shownFocused++,
          focus: () => void h.focused++,
        },
}));
vi.mock('../../src/main/windows/main-window', () => ({ showMainWindow: (r: unknown) => void h.showMain.push(r) }));
vi.mock('../../src/main/services/registry', () => ({
  getMeeting: () => ({ status: () => ({ state: h.state }), noteHotkey: () => void h.noted++ }),
}));

beforeEach(() => {
  h.registered.clear();
  h.sent.length = 0;
  h.noted = 0;
  h.visible = true;
  h.shown = 0;
  h.shownFocused = 0;
  h.focused = 0;
  h.minimized = false;
  h.restored = 0;
  h.hasOverlay = true;
  h.destroyed = false;
  h.showMain.length = 0;
  h.unregistered.length = 0;
  h.refuse.clear();
  h.throwFor.clear();
});

describe('the Ask hotkey', () => {
  it('while listening, notes the press time and tells the overlay', async () => {
    h.state = 'listening';
    const { registerShortcuts } = await import('../../src/main/shortcuts');
    registerShortcuts();
    h.registered.get('A')!();
    expect(h.noted).toBe(1);
    expect(h.sent).toEqual(['hotkey:force-answer']);
    expect(h.shown).toBe(0); // already visible
  });

  it('while listening, a hidden overlay is shown again (without focus) so the answer is not streamed into an invisible window', async () => {
    h.state = 'listening';
    h.visible = false;
    const { registerShortcuts } = await import('../../src/main/shortcuts');
    registerShortcuts();
    h.registered.get('A')!();
    expect(h.shown).toBe(1);
    expect(h.shownFocused).toBe(0);
    expect(h.sent).toEqual(['hotkey:force-answer']);
  });

  it('when not listening, only tells the overlay (it opens the typed input)', async () => {
    h.state = 'idle';
    const { registerShortcuts } = await import('../../src/main/shortcuts');
    registerShortcuts();
    h.registered.get('A')!();
    expect(h.noted).toBe(0);
    expect(h.sent).toEqual(['hotkey:force-answer']);
    expect(h.shown + h.shownFocused).toBe(0);
  });

  it('when idle and the bar is not visible, shows it without focus so the typed input appears', async () => {
    h.state = 'idle';
    h.visible = false;
    const { registerShortcuts } = await import('../../src/main/shortcuts');
    registerShortcuts();
    h.registered.get('A')!();
    expect(h.noted).toBe(0);
    expect(h.shown).toBe(1);
    expect(h.shownFocused + h.focused).toBe(0);
    expect(h.sent).toEqual(['hotkey:force-answer']);
  });

  it('a minimized bar is restored and shown without focus, in any state', async () => {
    const { registerShortcuts } = await import('../../src/main/shortcuts');
    registerShortcuts();
    for (const state of ['idle', 'starting', 'listening', 'error']) {
      h.state = state;
      h.minimized = true;
      h.visible = false;
      h.restored = 0;
      h.shown = 0;
      h.registered.get('A')!();
      expect(h.restored).toBe(1);
      expect(h.shown).toBe(1);
      expect(h.shownFocused + h.focused).toBe(0);
    }
  });

  it('while starting, a hidden overlay is shown without focus and the press is not noted', async () => {
    h.state = 'starting';
    h.visible = false;
    const { registerShortcuts } = await import('../../src/main/shortcuts');
    registerShortcuts();
    h.registered.get('A')!();
    expect(h.shown).toBe(1);
    expect(h.shownFocused).toBe(0);
    expect(h.noted).toBe(0);
    expect(h.sent).toEqual(['hotkey:force-answer']);
  });

  it('after an error, a hidden bar is shown without focus as well', async () => {
    h.state = 'error';
    h.visible = false;
    const { registerShortcuts } = await import('../../src/main/shortcuts');
    registerShortcuts();
    h.registered.get('A')!();
    expect(h.shown).toBe(1);
    expect(h.shownFocused + h.focused).toBe(0);
    expect(h.noted).toBe(0);
  });
});

describe('with no overlay', () => {
  it('Ask shows the main window on its Ask view and sends no force-answer, noting no press', async () => {
    h.hasOverlay = false;
    h.state = 'idle';
    const { registerShortcuts } = await import('../../src/main/shortcuts');
    registerShortcuts();
    h.registered.get('A')!();
    expect(h.showMain).toEqual([{ view: 'ask' }]);
    expect(h.sent).toEqual([]);
    expect(h.noted).toBe(0);
  });

  it('Ask with an overlay does not touch the main window', async () => {
    h.state = 'idle';
    const { registerShortcuts } = await import('../../src/main/shortcuts');
    registerShortcuts();
    h.registered.get('A')!();
    expect(h.showMain).toEqual([]);
    expect(h.sent).toEqual(['hotkey:force-answer']);
  });

  it('registers the Ask shortcut and nothing else: the hide-or-show shortcut is not bound, whatever the setting holds', async () => {
    const { registerShortcuts } = await import('../../src/main/shortcuts');
    registerShortcuts();
    expect([...h.registered.keys()]).toEqual(['A']);
  });
});

describe('a bar that is destroyed but not yet closed', () => {
  beforeEach(() => void vi.resetModules());

  it('a press of the collapse key sends nothing and throws nothing', async () => {
    const m = await import('../../src/main/shortcuts');
    m.registerCollapseShortcut();
    h.destroyed = true;
    expect(() => h.registered.get('T')!()).not.toThrow();
    expect(h.sent).toEqual([]);
  });

  it('a press of the Ask key sends nothing, shows nothing, notes nothing and throws nothing', async () => {
    h.state = 'listening';
    h.minimized = true;
    h.visible = false;
    const m = await import('../../src/main/shortcuts');
    m.registerShortcuts();
    h.destroyed = true;
    expect(() => h.registered.get('A')!()).not.toThrow();
    expect(h.sent).toEqual([]);
    expect(h.shown + h.shownFocused + h.restored + h.focused + h.noted).toBe(0);
  });
});

describe('the collapse shortcut', () => {
  beforeEach(() => void vi.resetModules());

  it('is registered only when asked to be (a bar exists), under the stored accelerator, and not by registerShortcuts', async () => {
    const m = await import('../../src/main/shortcuts');
    m.registerShortcuts();
    expect([...h.registered.keys()]).toEqual(['A']);
    m.registerCollapseShortcut();
    expect([...h.registered.keys()]).toEqual(['A', 'T']);
  });

  it('pressing it tells the bar page and nothing else: nothing is shown, hidden or noted', async () => {
    h.state = 'listening';
    h.visible = false;
    const m = await import('../../src/main/shortcuts');
    m.registerCollapseShortcut();
    h.registered.get('T')!();
    expect(h.sent).toEqual(['hotkey:toggle-collapse']);
    expect(h.shown + h.shownFocused + h.restored + h.focused + h.noted).toBe(0);
    expect(h.showMain).toEqual([]);
  });

  it('with no bar a press does nothing and throws nothing', async () => {
    const m = await import('../../src/main/shortcuts');
    m.registerCollapseShortcut();
    h.hasOverlay = false;
    expect(() => h.registered.get('T')!()).not.toThrow();
    expect(h.sent).toEqual([]);
    expect(h.showMain).toEqual([]);
  });

  it('is given back when the bar closes, and only its own key: the Ask shortcut stays', async () => {
    const m = await import('../../src/main/shortcuts');
    m.registerShortcuts();
    m.registerCollapseShortcut();
    m.unregisterCollapseShortcut();
    expect(h.unregistered).toEqual(['T']);
    expect([...h.registered.keys()]).toEqual(['A']);
    m.unregisterCollapseShortcut(); // twice: nothing more to give back
    expect(h.unregistered).toEqual(['T']);
  });

  it('a key another program holds does not throw, warns once, and leaves nothing to give back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    h.refuse.add('T');
    const m = await import('../../src/main/shortcuts');
    expect(() => m.registerCollapseShortcut()).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('T');
    m.unregisterCollapseShortcut();
    expect(h.unregistered).toEqual([]);
    warn.mockRestore();
  });

  it('an accelerator Electron rejects as invalid does not throw either', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    h.throwFor.add('T');
    const m = await import('../../src/main/shortcuts');
    expect(() => m.registerCollapseShortcut()).not.toThrow();
    m.unregisterCollapseShortcut();
    expect(h.unregistered).toEqual([]);
    err.mockRestore();
  });

  it('registering it again does not leave the first registration behind', async () => {
    const m = await import('../../src/main/shortcuts');
    m.registerCollapseShortcut();
    m.registerCollapseShortcut();
    expect(h.unregistered).toEqual(['T']); // the first registration was given back before the second was made
    m.unregisterCollapseShortcut();
    expect(h.unregistered).toEqual(['T', 'T']);
    expect([...h.registered.keys()]).toEqual([]);
  });
});
