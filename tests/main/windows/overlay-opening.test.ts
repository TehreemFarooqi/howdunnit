import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

type Handler = (...a: unknown[]) => void;
const h = vi.hoisted(() => {
  const state = { wins: [] as ReturnType<typeof makeWin>[], mainTitle: 0 };
  function makeWin(page: string) {
    const handlers = new Map<string, Handler>();
    const w = {
      page,
      visible: false,
      minimized: false,
      destroyed: false,
      on: (e: string, f: Handler) => void handlers.set(e, f),
      once: (e: string, f: Handler) => void handlers.set(e, f),
      fire: (e: string, ...a: unknown[]) => handlers.get(e)?.(...a),
      isDestroyed: () => w.destroyed,
      isVisible: () => w.visible,
      isMinimized: () => w.minimized,
      show: vi.fn(() => void (w.visible = true)),
      showInactive: vi.fn(() => void (w.visible = true)),
      hide: vi.fn(() => void (w.visible = false)),
      restore: vi.fn(() => void (w.minimized = false)),
      focus: vi.fn(),
      destroy: vi.fn(() => {
        w.destroyed = true;
        handlers.get('closed')?.();
      }),
      close: vi.fn(() => void handlers.get('closed')?.()),
      setBackgroundColor: vi.fn(),
      setTitleBarOverlay: vi.fn(),
      setContentProtection: vi.fn(),
      setBounds: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      setOpacity: vi.fn(),
      setSkipTaskbar: vi.fn(),
      webContents: { id: 2, isLoading: () => true, send: vi.fn(), on: vi.fn(), once: vi.fn() },
    };
    state.wins.push(w);
    return w;
  }
  return { state, makeWin };
});

const WORK = { x: 0, y: 0, width: 1024, height: 720 };
vi.mock('electron', () => ({
  app: {}, // no Dock here
  nativeTheme: { shouldUseDarkColors: true },
  screen: {
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1024, height: 720 } }),
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1024, height: 720 } }),
    on: () => undefined,
    removeListener: () => undefined,
  },
}));
vi.mock('../../../src/main/services/config/settings', () => ({
  settings: () => ({
    get: () => ({
      appearance: { theme: 'dark' },
      overlay: { opacity: 0.78 },
    }),
  }),
}));
vi.mock('../../../src/main/windows/secure-window', () => ({
  createSecureWindow: (page: string, _o: unknown, beforeLoad: (w: unknown) => void) => {
    const w = h.makeWin(page);
    beforeLoad?.(w);
    return w;
  },
  windowBackground: () => '#1c1e20',
  titleBarColors: () => ({ color: '#1c1e20', symbolColor: '#eef0f1' }),
}));

import type * as MainModule from '../../../src/main/windows/main-window';
import type * as OverlayModule from '../../../src/main/windows/overlay';
let main: typeof MainModule;
let overlay: typeof OverlayModule;
const mainWin = () => h.state.wins.find((w) => w.page === 'app')!;
const overlays = () => h.state.wins.filter((w) => w.page === 'overlay');
const make = () =>
  overlay.createOverlay(
    {},
    WORK,
    {
      getDisplayMatching: (r: { x: number; y: number; width: number; height: number }) => ({ workArea: r }),
      on: () => undefined,
      removeListener: () => undefined,
    },
    { hideFromScreenShare: false },
  ) as unknown as ReturnType<typeof h.makeWin>;
const closeMain = () => {
  const event = { preventDefault: vi.fn() };
  mainWin().fire('close', event);
  return event;
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  vi.resetModules();
  h.state.wins.length = 0;
  main = await import('../../../src/main/windows/main-window');
  overlay = await import('../../../src/main/windows/overlay');
  main.openMainWindow();
});
afterEach(() => vi.useRealTimers());

describe('closing the main window while the meeting bar is still opening', () => {
  it('hides the main window and leaves the bar alone, then shows the bar when it is ready', () => {
    const bar = make();
    const event = closeMain();
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(mainWin().hide).toHaveBeenCalledTimes(1);
    expect(bar.destroy).not.toHaveBeenCalled();
    expect(main.isQuitting()).toBe(false);

    bar.fire('ready-to-show');
    expect(bar.showInactive).toHaveBeenCalledTimes(1);
    expect(bar.destroy).not.toHaveBeenCalled();
    expect(mainWin().hide).toHaveBeenCalledTimes(1);
  });

  it('a hidden bar that was shown once lets the close end the app', () => {
    const bar = make();
    bar.fire('ready-to-show');
    bar.hide();
    const event = closeMain();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(bar.destroy).toHaveBeenCalledTimes(1);
    expect(main.isQuitting()).toBe(true);
  });

  it('a bar shown by show() before ready-to-show counts as shown once when hidden', () => {
    const bar = make();
    bar.show();
    bar.fire('show');
    bar.hide();
    expect(closeMain().preventDefault).not.toHaveBeenCalled();
    expect(bar.destroy).toHaveBeenCalledTimes(1);
  });

  it('a bar that never shows stops counting as opening after 10 seconds', () => {
    const bar = make();
    vi.setSystemTime(1_000_000 + 10_000);
    const event = closeMain();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(bar.destroy).toHaveBeenCalledTimes(1);
    expect(main.isQuitting()).toBe(true);
  });

  it('a bar younger than 10 seconds still counts as opening', () => {
    const bar = make();
    vi.setSystemTime(1_000_000 + 9_999);
    expect(closeMain().preventDefault).toHaveBeenCalledTimes(1);
    expect(bar.destroy).not.toHaveBeenCalled();
  });

  it('shown, then closed by the user, the bar brings the hidden main window back', async () => {
    const open = await import('../../../src/main/windows/open-overlay');
    open.createBar({ hideFromScreenShare: false });
    const bar = overlays()[0];
    expect(closeMain().preventDefault).toHaveBeenCalledTimes(1);
    bar.fire('ready-to-show');
    expect(bar.showInactive).toHaveBeenCalledTimes(1);
    expect(mainWin().visible).toBe(false);
    open.closeBar();
    expect(mainWin().show).toHaveBeenCalledTimes(1);
  });

  it('a new bar starts "shown once" again', () => {
    const first = make();
    first.fire('ready-to-show');
    first.fire('closed');
    expect(overlay.getOverlay()).toBeNull();
    const second = make();
    expect(overlays()).toHaveLength(2);
    expect(closeMain().preventDefault).toHaveBeenCalledTimes(1);
    expect(second.destroy).not.toHaveBeenCalled();
  });

  it('a late ready-to-show of a closed bar does not mark the second bar as shown', () => {
    const first = make();
    first.fire('closed');
    const second = make();
    first.fire('ready-to-show');
    expect(overlay.overlayPresence().opening).toBe(true);
    expect(second.showInactive).not.toHaveBeenCalled();
  });

  it('while quitting, a close is never prevented', () => {
    make();
    main.markQuitting();
    expect(closeMain().preventDefault).not.toHaveBeenCalled();
  });

  it('with no bar, the close goes through', () => {
    expect(closeMain().preventDefault).not.toHaveBeenCalled();
    expect(mainWin().hide).not.toHaveBeenCalled();
  });
});
