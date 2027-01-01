import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...a: unknown[]) => void;
const h = vi.hoisted(() => {
  const state = {
    systemDark: true,
    overlay: null as null | object,
    calls: [] as string[],
    created: [] as { page: string; options: Record<string, unknown>; theme: unknown }[],
    visibleReports: [] as boolean[],
    win: null as null | ReturnType<typeof makeWin>,
    platform: 'win32',
    /** Each press on the Dock, and the resolver of the latest `dock.show()`, which macOS answers later. */
    dock: [] as string[],
    dockShown: [] as (() => void)[],
  };
  function makeWin() {
    const handlers = new Map<string, Handler>();
    const wcHandlers = new Map<string, Handler>();
    const w = {
      visible: false,
      minimized: false,
      loading: true,
      destroyed: false,
      on: (e: string, f: Handler) => void handlers.set(e, f),
      once: (e: string, f: Handler) => void handlers.set(e, f),
      has: (e: string) => handlers.has(e),
      fire: (e: string, ...a: unknown[]) => handlers.get(e)?.(...a),
      fireWc: (e: string, ...a: unknown[]) => wcHandlers.get(e)?.(...a),
      isDestroyed: () => w.destroyed,
      isVisible: () => w.visible,
      isMinimized: () => w.minimized,
      show: vi.fn(() => void (w.visible = true)),
      hide: vi.fn(() => void (w.visible = false)),
      restore: vi.fn(() => void (w.minimized = false)),
      focus: vi.fn(),
      setBackgroundColor: vi.fn(),
      setTitleBarOverlay: vi.fn(),
      hookWindowMessage: (message: number, f: Handler) => void handlers.set(`message:${message}`, f),
      setContentProtection: vi.fn((b: boolean) => void state.calls.push(`protect:${b}`)),
      webContents: {
        id: 2,
        isLoading: () => w.loading,
        send: vi.fn(),
        on: (e: string, f: Handler) => void wcHandlers.set(e, f),
        once: (e: string, f: Handler) => void wcHandlers.set(e, f),
      },
    };
    return w;
  }
  return { state, makeWin };
});

vi.mock('../../../src/main/platform/host', () => ({ hostPlatform: () => h.state.platform }));
vi.mock('electron', () => ({
  app: {
    dock: {
      hide: () => void h.state.dock.push('hide'),
      show: () => {
        h.state.dock.push('show');
        return new Promise<void>((done) => h.state.dockShown.push(done));
      },
    },
  },
  nativeTheme: {
    get shouldUseDarkColors() {
      return h.state.systemDark;
    },
  },
}));
vi.mock('../../../src/main/services/config/settings', () => ({
  settings: () => ({ get: () => ({ appearance: { theme: 'dark' } }) }),
}));
vi.mock('../../../src/main/windows/overlay', () => ({
  getOverlay: () => h.state.overlay,
  overlayPresence: () => {
    const o = h.state.overlay as null | { isDestroyed(): boolean; isVisible(): boolean; isMinimized(): boolean };
    return { onScreen: !!o && !o.isDestroyed() && (o.isVisible() || o.isMinimized()), opening: false };
  },
  setMainWindowVisible: (v: boolean) => void h.state.visibleReports.push(v),
}));
vi.mock('../../../src/main/windows/secure-window', () => ({
  createSecureWindow: (
    page: string,
    options: Record<string, unknown>,
    beforeLoad: (w: unknown) => void,
    _f: unknown,
    theme: unknown,
  ) => {
    h.state.created.push({ page, options, theme });
    h.state.win = h.makeWin();
    h.state.calls.length = 0;
    beforeLoad?.(h.state.win);
    return h.state.win;
  },
  pageUrl: (_page: string, _q: unknown, theme: string) => `file:///main.html?theme=${theme}`,
  windowBackground: (theme: string, systemDark: boolean) =>
    theme === 'light' || (theme === 'system' && !systemDark) ? '#eef0f1' : '#1c1e20',
  titleBarColors: (theme: string, systemDark: boolean) =>
    theme === 'light' || (theme === 'system' && !systemDark)
      ? { color: '#eef0f1', symbolColor: '#17191b' }
      : { color: '#1c1e20', symbolColor: '#eef0f1' },
}));

import type * as MainModule from '../../../src/main/windows/main-window';
let m: typeof MainModule;
const win = () => h.state.win!;

beforeEach(async () => {
  vi.resetModules();
  h.state.systemDark = true;
  h.state.overlay = null;
  h.state.calls.length = 0;
  h.state.created.length = 0;
  h.state.visibleReports.length = 0;
  h.state.win = null;
  h.state.platform = 'win32';
  h.state.dock.length = 0;
  h.state.dockShown.length = 0;
  m = await import('../../../src/main/windows/main-window');
});

describe('the first load of the main window', () => {
  it('runs the callback once, when the page has loaded, and not again on a reload', () => {
    const first = vi.fn();
    m.openMainWindow(first);
    expect(first).not.toHaveBeenCalled();
    win().fireWc('did-finish-load');
    expect(first).toHaveBeenCalledOnce();
    win().fireWc('did-finish-load');
    expect(first).toHaveBeenCalledOnce();
  });

  it('does not run it for a window that is already closed', () => {
    const first = vi.fn();
    m.openMainWindow(first);
    win().destroyed = true;
    win().fireWc('did-finish-load');
    expect(first).not.toHaveBeenCalled();
  });
});

describe('creating the main window', () => {
  it('uses the fixed size, a hidden title bar with drawn caption buttons, and the theme colours', () => {
    m.openMainWindow();
    expect(h.state.created).toHaveLength(1);
    expect(h.state.created[0].page).toBe('app');
    expect(h.state.created[0].options).toEqual({
      width: 980,
      height: 700,
      minWidth: 760,
      minHeight: 560,
      title: 'howdunnit',
      show: false,
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#1c1e20', symbolColor: '#eef0f1', height: 40 },
      backgroundColor: '#1c1e20',
    });
  });

  it('is created once; openMainWindow again does not make a second', () => {
    m.openMainWindow();
    m.openMainWindow();
    expect(h.state.created).toHaveLength(1);
  });

  it('is shown when ready and never set apart from screen capture (it is on the taskbar anyway)', () => {
    m.openMainWindow();
    expect(win().show).not.toHaveBeenCalled();
    win().fire('ready-to-show');
    expect(win().show).toHaveBeenCalledTimes(1);
    expect(win().setContentProtection).not.toHaveBeenCalled();
    expect('syncMainWindowProtection' in m).toBe(false);
  });

  it('exposes the window and its id', () => {
    expect(m.getMainWindow()).toBeNull();
    expect(m.mainWindowId()).toBeNull();
    m.openMainWindow();
    expect(m.getMainWindow()).toBe(win());
    expect(m.mainWindowId()).toBe(2);
    win().destroyed = true;
    expect(m.getMainWindow()).toBeNull();
  });
});

describe('syncing the theme', () => {
  it('syncMainWindowTheme recolours the background and the title bar, resolving system from the OS', () => {
    m.openMainWindow();
    m.syncMainWindowTheme('light');
    expect(win().setBackgroundColor).toHaveBeenLastCalledWith('#eef0f1');
    expect(win().setTitleBarOverlay).toHaveBeenLastCalledWith({ color: '#eef0f1', symbolColor: '#17191b', height: 40 });
    m.syncMainWindowTheme('dark');
    expect(win().setBackgroundColor).toHaveBeenLastCalledWith('#1c1e20');
    expect(win().setTitleBarOverlay).toHaveBeenLastCalledWith({ color: '#1c1e20', symbolColor: '#eef0f1', height: 40 });
    h.state.systemDark = false;
    m.syncMainWindowTheme('system');
    expect(win().setBackgroundColor).toHaveBeenLastCalledWith('#eef0f1');
    h.state.systemDark = true;
    m.syncMainWindowTheme('system');
    expect(win().setBackgroundColor).toHaveBeenLastCalledWith('#1c1e20');
  });

  it('syncMainWindowTheme is safe on a window without setTitleBarOverlay', () => {
    m.openMainWindow();
    (win() as { setTitleBarOverlay?: unknown }).setTitleBarOverlay = undefined;
    expect(() => m.syncMainWindowTheme('light')).not.toThrow();
    expect(win().setBackgroundColor).toHaveBeenLastCalledWith('#eef0f1');
  });

  it('do nothing when no window exists', () => {
    expect(() => {
      m.syncMainWindowTheme('light');
    }).not.toThrow();
    expect(h.state.created).toHaveLength(0);
  });
});

describe('closing the main window', () => {
  const overlay = (visible: boolean, minimized = false) => {
    const o = {
      destroyed: false,
      isDestroyed: () => o.destroyed,
      isVisible: () => visible,
      isMinimized: () => minimized,
      destroy: vi.fn(() => void (o.destroyed = true)),
    };
    return o;
  };
  const close = () => {
    const event = { preventDefault: vi.fn() };
    win().fire('close', event);
    return event;
  };

  it('with a visible overlay, hides instead of closing', () => {
    m.openMainWindow();
    h.state.overlay = overlay(true);
    expect(close().preventDefault).toHaveBeenCalledTimes(1);
    expect(win().hide).toHaveBeenCalledTimes(1);
  });

  it('with a minimized overlay (it keeps a taskbar button), hides instead of closing', () => {
    m.openMainWindow();
    h.state.overlay = overlay(false, true);
    expect(close().preventDefault).toHaveBeenCalledTimes(1);
    expect(win().hide).toHaveBeenCalledTimes(1);
  });

  it('with a hidden overlay, closes and destroys the overlay so no window is left and the app ends', () => {
    m.openMainWindow();
    const o = overlay(false);
    h.state.overlay = o;
    expect(close().preventDefault).not.toHaveBeenCalled();
    expect(win().hide).not.toHaveBeenCalled();
    expect(o.destroy).toHaveBeenCalledTimes(1);
    expect(o.isDestroyed()).toBe(true);
  });

  it('with no overlay, closes (not prevented) and has nothing else to close', () => {
    m.openMainWindow();
    expect(close().preventDefault).not.toHaveBeenCalled();
    expect(win().hide).not.toHaveBeenCalled();
  });

  it('with a visible or minimized overlay, the overlay is left alone', () => {
    m.openMainWindow();
    const o = overlay(true);
    h.state.overlay = o;
    close();
    expect(o.destroy).not.toHaveBeenCalled();
    const o2 = overlay(false, true);
    h.state.overlay = o2;
    close();
    expect(o2.destroy).not.toHaveBeenCalled();
  });

  it('after markQuitting, closes even with a visible overlay', () => {
    m.openMainWindow();
    h.state.overlay = overlay(true);
    m.markQuitting();
    expect(m.isQuitting()).toBe(true);
    expect(close().preventDefault).not.toHaveBeenCalled();
  });

  it.each(['session-end', 'query-session-end'])(
    'after %s (Windows shutdown or log-off), a close goes through',
    (name) => {
      m.openMainWindow();
      h.state.overlay = overlay(true);
      expect(m.isQuitting()).toBe(false);
      win().fire(name);
      expect(m.isQuitting()).toBe(true);
      expect(close().preventDefault).not.toHaveBeenCalled();
      expect(win().hide).not.toHaveBeenCalled();
    },
  );
});

describe('what is told when the app starts quitting', () => {
  it.each(['markQuitting', 'session-end', 'closing with a hidden overlay'])('hears of it: %s', (how) => {
    const heard = vi.fn(() => (h.state.overlay as null | { destroyed: boolean })?.destroyed);
    m.onQuitting(heard);
    m.openMainWindow();
    const o = {
      destroyed: false,
      isDestroyed: () => o.destroyed,
      isVisible: () => false,
      isMinimized: () => false,
      destroy: () => void (o.destroyed = true),
    };
    h.state.overlay = o;
    if (how === 'markQuitting') m.markQuitting();
    else if (how === 'closing with a hidden overlay') win().fire('close', { preventDefault: vi.fn() });
    else win().fire(how);
    expect(heard).toHaveBeenCalled();
    // Before the overlay goes: its going ends a meeting, which must find the app quitting.
    expect(heard.mock.results[0]?.value).toBe(false);
  });
});

describe('Windows asking whether the session may end', () => {
  const WM_ENDSESSION = 0x0016;
  const answer = (ends: boolean): Buffer => Buffer.from([ends ? 1 : 0, 0, 0, 0, 0, 0, 0, 0]);

  function listen() {
    const heard = { quitting: vi.fn(), asked: vi.fn(), stays: vi.fn() };
    m.onQuitting(heard.quitting);
    m.onSessionEndAsked(heard.asked, heard.stays);
    m.openMainWindow();
    return heard;
  }

  it('says it was asked, and not that the app is quitting', () => {
    const heard = listen();
    win().fire('query-session-end');
    expect(heard.asked).toHaveBeenCalledOnce();
    expect(heard.quitting).not.toHaveBeenCalled();
  });

  it('says the session stays when the answer was no, and nothing of it when the session ends', () => {
    const heard = listen();
    win().fire('query-session-end');
    win().fire(`message:${WM_ENDSESSION}`, answer(true), answer(false));
    expect(heard.stays).not.toHaveBeenCalled();
    win().fire(`message:${WM_ENDSESSION}`, answer(false), answer(false));
    expect(heard.stays).toHaveBeenCalledOnce();
  });
});

describe('after Windows asked whether the session may end and the answer was no', () => {
  const WM_ENDSESSION = 0x0016;
  const refused = (): void => void win().fire(`message:${WM_ENDSESSION}`, Buffer.alloc(8), Buffer.alloc(8));
  const bar = {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    destroy: vi.fn(),
  };
  const close = () => {
    const event = { preventDefault: vi.fn() };
    win().fire('close', event);
    return event;
  };

  it('the app is not quitting: ending a meeting brings the main window back, and closing it hides it', () => {
    m.openMainWindow();
    h.state.overlay = bar;
    win().fire('query-session-end');
    expect(m.isQuitting()).toBe(true);
    refused();
    expect(m.isQuitting()).toBe(false);
    expect(close().preventDefault).toHaveBeenCalled();
    expect(win().hide).toHaveBeenCalledOnce();
  });

  it('a main window hidden for a meeting that ended meanwhile comes back', () => {
    m.openMainWindow();
    m.hideMainWindow();
    win().fire('query-session-end');
    refused();
    expect(win().show).toHaveBeenCalledOnce();
  });

  it('a main window hidden for a meeting that goes on stays hidden', () => {
    m.openMainWindow();
    m.hideMainWindow();
    h.state.overlay = bar;
    win().fire('query-session-end');
    refused();
    expect(win().show).not.toHaveBeenCalled();
  });

  it('an app that was quitting all along still is', () => {
    m.openMainWindow();
    m.markQuitting();
    win().fire('query-session-end');
    refused();
    expect(m.isQuitting()).toBe(true);
    h.state.overlay = bar;
    expect(close().preventDefault).not.toHaveBeenCalled();
  });
});

describe('telling the overlay whether the main window is visible', () => {
  it('reports visible and not minimized on show, hide, minimize and restore', () => {
    m.openMainWindow();
    win().visible = true;
    win().fire('show');
    win().visible = false;
    win().fire('hide');
    win().visible = true;
    win().minimized = true;
    win().fire('minimize');
    win().minimized = false;
    win().fire('restore');
    expect(h.state.visibleReports).toEqual([true, false, false, true]);
  });

  it('reports not visible when the window is closed', () => {
    m.openMainWindow();
    win().fire('closed');
    expect(h.state.visibleReports.at(-1)).toBe(false);
    expect(m.getMainWindow()).toBeNull();
  });
});

describe('hideMainWindow', () => {
  it('hides the window and tells the bar the main window is no longer visible', () => {
    m.openMainWindow();
    win().visible = true;
    m.hideMainWindow();
    expect(win().hide).toHaveBeenCalledTimes(1);
    win().fire('hide'); // what Electron does next
    expect(h.state.visibleReports.at(-1)).toBe(false);
  });

  it('hides a minimized window too, so no taskbar button is left', () => {
    m.openMainWindow();
    win().visible = true;
    win().minimized = true;
    m.hideMainWindow();
    expect(win().hide).toHaveBeenCalledTimes(1);
  });

  it('does not close or destroy the window: it comes back with showMainWindow', () => {
    m.openMainWindow();
    win().visible = true;
    m.hideMainWindow();
    expect(m.getMainWindow()).toBe(win());
    m.showMainWindow();
    expect(win().show).toHaveBeenCalledTimes(1);
  });

  it('does nothing, and creates nothing, when there is no main window', () => {
    expect(() => m.hideMainWindow()).not.toThrow();
    expect(h.state.created).toHaveLength(0);
  });
});

describe('showMainWindow', () => {
  it('restores a minimized window, shows a hidden one and focuses', () => {
    m.openMainWindow();
    win().minimized = true;
    win().visible = false;
    m.showMainWindow();
    expect(win().restore).toHaveBeenCalledTimes(1);
    expect(win().show).toHaveBeenCalledTimes(1);
    expect(win().focus).toHaveBeenCalledTimes(1);
  });

  it('does not show a visible window again, but focuses it', () => {
    m.openMainWindow();
    win().visible = true;
    m.showMainWindow();
    expect(win().show).not.toHaveBeenCalled();
    expect(win().restore).not.toHaveBeenCalled();
    expect(win().focus).toHaveBeenCalledTimes(1);
  });

  it('creates the window when there is none', () => {
    m.showMainWindow();
    expect(h.state.created).toHaveLength(1);
  });

  it('a request after load is delivered at once, with exactly that object', () => {
    m.openMainWindow();
    win().loading = false;
    const req = { view: 'settings', section: 'transcription', focus: 'stt-key' } as const;
    m.showMainWindow(req);
    expect(win().webContents.send).toHaveBeenCalledTimes(1);
    expect(win().webContents.send).toHaveBeenCalledWith('window:show-view', req);
  });

  it('a request before load is kept and delivered once after load', () => {
    m.openMainWindow();
    m.showMainWindow({ view: 'ask' });
    expect(win().webContents.send).not.toHaveBeenCalled();
    win().loading = false;
    win().fireWc('did-finish-load');
    expect(win().webContents.send).toHaveBeenCalledTimes(1);
    expect(win().webContents.send).toHaveBeenCalledWith('window:show-view', { view: 'ask' });
    win().fireWc('did-finish-load');
    expect(win().webContents.send).toHaveBeenCalledTimes(1);
  });

  it('two requests before load deliver only the second', () => {
    m.openMainWindow();
    m.showMainWindow({ view: 'ask' });
    m.showMainWindow({ view: 'home' });
    win().loading = false;
    win().fireWc('did-finish-load');
    expect(win().webContents.send).toHaveBeenCalledTimes(1);
    expect(win().webContents.send).toHaveBeenCalledWith('window:show-view', { view: 'home' });
  });

  it('with no request sends nothing', () => {
    m.openMainWindow();
    win().loading = false;
    m.showMainWindow();
    win().fireWc('did-finish-load');
    expect(win().webContents.send).not.toHaveBeenCalled();
  });
});

describe('the audio test ends with the main window', () => {
  const setup = async () => {
    const at = await import('../../../src/main/windows/audio-test');
    const notes: unknown[] = [];
    let windowUp = false;
    at.configureAudioTest({
      mainId: () => 2,
      meetingBusy: () => false,
      now: () => 0,
      open: () => {
        windowUp = true;
        return 30;
      },
      destroy: () => {
        windowUp = false;
      },
      notify: (s) => void notes.push(s),
    });
    m.openMainWindow();
    at.audioTest().start(2, { microphone: true, micDeviceId: null });
    return { at, notes, up: () => windowUp };
  };

  it('destroys the test window when the page navigates or reloads, but not for a move inside the page or a sub-frame', async () => {
    const { notes, up } = await setup();
    win().fireWc('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    win().fireWc('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    expect(up()).toBe(true);
    win().fireWc('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(up()).toBe(false);
    expect(notes).toEqual([{ running: false, testId: 1, reason: 'navigation' }]);
  });

  it('destroys the test window when the page crashes', async () => {
    const { notes, up } = await setup();
    win().fireWc('render-process-gone', {}, { reason: 'crashed' });
    expect(up()).toBe(false);
    expect(notes).toEqual([{ running: false, testId: 1, reason: 'crashed' }]);
  });

  it('closing the main window with no bar destroys the test window and lets the window close, so the app ends', async () => {
    const { up } = await setup();
    const prevent = vi.fn();
    win().fire('close', { preventDefault: prevent });
    expect(up()).toBe(false);
    expect(prevent).not.toHaveBeenCalled(); // not hidden: the window closes, and no window is left (the bar is none, the test window is gone)
    expect(win().hide).not.toHaveBeenCalled();
  });

  it('a close that only hides the window (a bar is on screen) also destroys the test window', async () => {
    const { up } = await setup();
    h.state.overlay = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false };
    win().fire('close', { preventDefault: () => undefined });
    expect(up()).toBe(false);
  });

  it('destroys it when the window is gone', async () => {
    const { up, at } = await setup();
    win().fire('closed');
    expect(up()).toBe(false);
    expect(at.audioTest().windowId()).toBeNull();
  });
});

describe('the macOS Dock icon', () => {
  /** macOS answers every `dock.show()` asked so far. */
  const answerDock = async (): Promise<void> => {
    for (const done of h.state.dockShown.splice(0)) done();
    await new Promise((r) => setTimeout(r, 0));
  };
  const listening = (): void => {
    m.openMainWindow();
    win().visible = true;
    m.hideMainWindow();
    win().show.mockClear();
    win().focus.mockClear();
    h.state.dock.length = 0;
  };
  beforeEach(() => {
    h.state.platform = 'darwin';
  });

  it('goes when the meeting hides the window', () => {
    m.openMainWindow();
    win().visible = true;
    m.hideMainWindow();
    expect(h.state.dock).toEqual(['hide']);
  });

  it('goes when a close during a meeting only hides the window', () => {
    m.openMainWindow();
    win().visible = true;
    h.state.overlay = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false };
    win().fire('close', { preventDefault: () => undefined });
    expect(h.state.dock).toEqual(['hide']);
  });

  it('stays when the window really closes', () => {
    m.openMainWindow();
    win().visible = true;
    win().fire('close', { preventDefault: () => undefined });
    expect(h.state.dock).toEqual([]);
  });

  it('comes back before the window is shown and focused', async () => {
    listening();
    m.showMainWindow();
    expect(h.state.dock).toEqual(['show']);
    expect(win().show).not.toHaveBeenCalled();
    await answerDock();
    expect(win().show).toHaveBeenCalledTimes(1);
    expect(win().focus).toHaveBeenCalledTimes(1);
  });

  it('a second show while the first still waits leaves the window shown', async () => {
    listening();
    m.showMainWindow();
    m.showMainWindow();
    await answerDock();
    expect(win().visible).toBe(true);
  });

  it('a show that a new meeting overtook neither shows the window nor leaves the icon', async () => {
    listening();
    m.showMainWindow();
    m.hideMainWindow();
    // Electron ignores a hide in the second after macOS showed the icon.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      for (const done of h.state.dockShown.splice(0)) done();
      await vi.advanceTimersByTimeAsync(0);
      h.state.dock.length = 0;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.state.dock).toEqual([]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.state.dock).toEqual(['hide']);
    } finally {
      vi.useRealTimers();
    }
    expect(win().show).not.toHaveBeenCalled();
    expect(win().focus).not.toHaveBeenCalled();
  });

  it('comes back for a window made while it is gone', async () => {
    listening();
    win().destroyed = true;
    win().fire('closed');
    m.showMainWindow();
    expect(h.state.dock).toEqual(['show']);
    win().fire('ready-to-show');
    expect(win().show).not.toHaveBeenCalled();
    await answerDock();
    expect(win().visible).toBe(true);
  });

  it('keeps the view asked for, whenever the window appears', () => {
    listening();
    win().loading = false;
    m.showMainWindow({ view: 'ask' });
    expect(win().webContents.send).toHaveBeenCalledWith(expect.any(String), { view: 'ask' });
  });

  it.each(['win32', 'linux'])('is never touched on %s', (platform) => {
    h.state.platform = platform;
    m.openMainWindow();
    win().visible = true;
    m.hideMainWindow();
    m.showMainWindow();
    expect(win().show).toHaveBeenCalledTimes(1);
    expect(h.state.dock).toEqual([]);
  });
});
