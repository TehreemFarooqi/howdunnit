import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Hooks {
  onGone?: () => void;
  onClosed?: () => void;
}
interface Fake {
  /** The window's own `closed` event, as overlay.ts fires it: clear the slot, then the hooks. */
  fireClosed(): void;
}
const h = vi.hoisted(() => {
  const state = {
    overlay: null as null | (Fake & { isDestroyed: () => boolean; close: () => void }),
    hooks: null as Hooks | null,
    created: 0,
    destroyed: false,
    timers: [] as { fn: () => void; ms: number; cleared: boolean }[],
    started: false,
    createdWith: [] as unknown[],
    optsWith: [] as unknown[],
    calls: [] as string[],
    mainExists: true,
    mainVisible: false,
    quitting: false,
    showMain: vi.fn(),
    resized: [] as unknown[][],
    collapsed: [] as unknown[][],
    keys: [] as string[],
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  };
  return state;
});

vi.mock('electron', () => ({
  screen: {
    getPrimaryDisplay: () => ({ workArea: h.workArea }),
    getDisplayMatching: () => ({ workArea: h.workArea }),
    on: () => undefined,
    removeListener: () => undefined,
  },
}));
vi.mock('../../../src/main/windows/overlay', () => ({
  getOverlay: () => h.overlay,
  resizeOverlay: (...a: unknown[]) => void h.resized.push(a),
  setOverlayCollapsed: (...a: unknown[]) => void h.collapsed.push(a),
  createOverlay: (hooks: Hooks, workArea: unknown, _screen: unknown, opts: unknown) => {
    h.created++;
    h.createdWith.push(workArea);
    h.optsWith.push(opts);
    h.hooks = hooks;
    const win = {
      isDestroyed: () => h.destroyed,
      close: () => void h.calls.push('close'),
      fireClosed: () => {
        if (h.overlay === win) h.overlay = null;
        hooks.onGone?.();
        hooks.onClosed?.();
      },
    };
    h.overlay = win;
    return win;
  },
}));
vi.mock('../../../src/main/windows/main-window', () => ({
  getMainWindow: () => (h.mainExists ? { isVisible: () => h.mainVisible, isMinimized: () => false } : null),
  showMainWindow: h.showMain,
  isQuitting: () => h.quitting,
}));

import type * as Mod from '../../../src/main/windows/open-overlay';
let m: typeof Mod;
const SHOWN = { hideFromScreenShare: false };
const onGone = vi.fn();
const neverStarted = vi.fn();
const fire = (i: number): void => {
  const t = h.timers[i]!;
  if (!t.cleared) t.fn();
};

beforeEach(async () => {
  vi.resetModules();
  h.overlay = null;
  h.destroyed = false;
  h.timers.length = 0;
  h.started = false;
  neverStarted.mockReset();
  h.hooks = null;
  h.created = 0;
  h.createdWith.length = 0;
  h.optsWith.length = 0;
  h.resized.length = 0;
  h.collapsed.length = 0;
  h.keys.length = 0;
  h.calls.length = 0;
  h.mainExists = true;
  h.mainVisible = false;
  h.quitting = false;
  h.showMain.mockClear();
  onGone.mockReset(); // not mockClear: the "does not loop" test gives it an implementation that must not leak
  m = await import('../../../src/main/windows/open-overlay');
  m.configureWindows({
    onOverlayGone: onGone,
    barWatch: { mark: () => () => h.started, onNeverStarted: neverStarted },
    collapseKey: { register: () => void h.keys.push('register'), unregister: () => void h.keys.push('unregister') },
    timers: {
      set: (fn, ms) => h.timers.push({ fn, ms, cleared: false }) - 1,
      clear: (id) => {
        h.timers[id as number]!.cleared = true;
      },
    },
  });
});

describe('createBar', () => {
  it("creates one window on the primary display's work area", () => {
    m.createBar(SHOWN);
    expect(h.created).toBe(1);
    expect(h.createdWith).toEqual([{ x: 0, y: 0, width: 1920, height: 1040 }]);
  });

  it('never touches a bar that exists already: no second window, no show, no focus', () => {
    m.createBar(SHOWN);
    m.createBar(SHOWN);
    expect(h.created).toBe(1);
    expect(h.calls).toEqual([]);
  });

  it('passes the onGone hook to the new window', () => {
    m.createBar(SHOWN);
    h.hooks!.onGone!();
    expect(onGone).toHaveBeenCalledTimes(1);
  });
});

describe('when the bar closes', () => {
  it('shows the main window once when it is hidden', () => {
    m.createBar(SHOWN);
    h.overlay!.fireClosed();
    expect(h.showMain).toHaveBeenCalledTimes(1);
    expect(h.showMain).toHaveBeenCalledWith();
    expect(onGone).toHaveBeenCalledTimes(1);
  });

  it('does nothing while the main window is visible', () => {
    h.mainVisible = true;
    m.createBar(SHOWN);
    h.overlay!.fireClosed();
    expect(h.showMain).not.toHaveBeenCalled();
    expect(onGone).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the app is quitting', () => {
    h.quitting = true;
    m.createBar(SHOWN);
    h.overlay!.fireClosed();
    expect(h.showMain).not.toHaveBeenCalled();
  });

  it('does nothing when there is no main window', () => {
    h.mainExists = false;
    m.createBar(SHOWN);
    h.overlay!.fireClosed();
    expect(h.showMain).not.toHaveBeenCalled();
  });
});

describe('closeBar', () => {
  it('closes the bar that exists', () => {
    m.createBar(SHOWN);
    m.closeBar();
    expect(h.calls).toEqual(['close']);
  });
  it('is a no-op with none', () => {
    expect(() => m.closeBar()).not.toThrow();
    expect(h.calls).toEqual([]);
  });
  it('does not loop: the closed event ends the meeting once (onGone), and ending it asks to close a bar that is already gone', () => {
    // The real chain: closeBar -> window closed -> onGone -> meeting.stop() -> teardown -> closeBar again.
    onGone.mockImplementation(() => m.closeBar());
    m.createBar(SHOWN);
    m.closeBar();
    h.overlay!.fireClosed();
    expect(onGone).toHaveBeenCalledTimes(1);
    expect(h.calls).toEqual(['close']); // the second closeBar found no bar
  });
  it("a close request applies to the bar that exists at that moment (the next meeting's, once the old one is gone)", () => {
    m.createBar(SHOWN);
    h.overlay!.fireClosed();
    m.createBar(SHOWN);
    const second = h.overlay!;
    h.calls.length = 0;
    m.closeBar();
    expect(h.calls).toEqual(['close']);
    expect(h.overlay).toBe(second);
  });
});

describe('a bar whose page goes away is closed, with or without a meeting', () => {
  it('the page navigates with no meeting running: the bar is closed once, the meeting hook ran, and a later bar can be made', () => {
    m.createBar(SHOWN);
    h.hooks!.onGone!();
    expect(onGone).toHaveBeenCalledTimes(1);
    expect(h.calls).toEqual(['close']);
    h.overlay!.fireClosed(); // the window's closed event runs the hook again: no bar is left to close
    expect(h.calls).toEqual(['close']);
    expect(h.overlay).toBeNull(); // the slot is free, so an agreement is accepted again
    m.createBar(SHOWN);
    expect(h.created).toBe(2);
  });

  it('the page navigates while a meeting runs: the meeting ends and the bar is closed once', () => {
    onGone.mockImplementation(() => m.closeBar()); // the real chain: the stop ends the meeting, whose end asks to close the bar
    m.createBar(SHOWN);
    h.hooks!.onGone!();
    expect(h.calls).toEqual(['close']);
    h.overlay!.fireClosed();
    expect(h.calls).toEqual(['close']);
    expect(onGone).toHaveBeenCalledTimes(2); // the navigation, then the closed event
  });

  it('an event from an old bar does not close a newer one', () => {
    m.createBar(SHOWN);
    const oldHooks = h.hooks!;
    h.overlay!.fireClosed();
    m.createBar(SHOWN);
    const newer = h.overlay;
    h.calls.length = 0;
    oldHooks.onGone!();
    expect(h.calls).toEqual([]);
    expect(h.overlay).toBe(newer);
  });

  it('the hook of a bar that was destroyed closes nothing', () => {
    m.createBar(SHOWN);
    h.destroyed = true;
    h.hooks!.onGone!();
    expect(h.calls).toEqual([]);
  });
});

describe('createBar and a destroyed window', () => {
  it('a destroyed window in the slot is no bar: a new one is made', () => {
    m.createBar(SHOWN);
    h.destroyed = true;
    m.createBar(SHOWN);
    expect(h.created).toBe(2);
  });
});

describe('a bar whose meeting never starts', () => {
  it('starts one 15 second timer when the bar is made', () => {
    m.createBar(SHOWN);
    expect(h.timers.map((t) => t.ms)).toEqual([15_000]);
  });

  it('is closed after 15 seconds and the main window is told once', () => {
    m.createBar(SHOWN);
    fire(0);
    expect(h.calls).toEqual(['close']);
    expect(neverStarted).toHaveBeenCalledTimes(1);
  });

  it('is left alone when the meeting reached starting or listening', () => {
    m.createBar(SHOWN);
    h.started = true;
    fire(0);
    expect(h.calls).toEqual([]);
    expect(neverStarted).not.toHaveBeenCalled();
  });

  it('is left alone when the bar is already gone', () => {
    m.createBar(SHOWN);
    h.overlay = null;
    fire(0);
    expect(h.calls).toEqual([]);
    expect(neverStarted).not.toHaveBeenCalled();
  });

  it('a bar closed before 15 seconds leaves no timer that closes a newer bar', () => {
    m.createBar(SHOWN);
    m.closeBar();
    h.overlay!.fireClosed();
    expect(h.timers[0]!.cleared).toBe(true);
    m.createBar(SHOWN);
    h.calls.length = 0;
    fire(0); // even a timer that was not cleared would find a different bar
    expect(h.calls).toEqual([]);
    expect(neverStarted).not.toHaveBeenCalled();
    expect(h.timers.length).toBe(2);
    expect(h.timers[1]!.cleared).toBe(false);
  });

  it('an old timer that was never cleared does nothing to a newer bar', () => {
    m.createBar(SHOWN);
    const first = h.timers[0]!;
    h.overlay = null; // the old bar went without the timer hearing of it
    m.createBar(SHOWN);
    h.calls.length = 0;
    first.fn();
    expect(h.calls).toEqual([]);
    expect(neverStarted).not.toHaveBeenCalled();
  });
});

describe('resizeBar', () => {
  it('passes the height on: the display the bar is on is found by overlay.ts, not the primary one here', () => {
    m.resizeBar(300);
    expect(h.resized).toEqual([[300]]);
  });
});

describe('collapseBar', () => {
  it('passes the state on, and nothing about any display', () => {
    m.collapseBar(true);
    m.collapseBar(false);
    expect(h.collapsed).toEqual([[true], [false]]);
  });
});

describe('the collapse key lives exactly as long as a bar', () => {
  it('is registered when a bar is made and unregistered when it closes', () => {
    expect(h.keys).toEqual([]);
    m.createBar(SHOWN);
    expect(h.keys).toEqual(['register']);
    h.overlay!.fireClosed();
    expect(h.keys).toEqual(['register', 'unregister']);
  });

  it('a second createBar that finds a bar registers nothing more', () => {
    m.createBar(SHOWN);
    m.createBar(SHOWN);
    expect(h.keys).toEqual(['register']);
  });

  it('a bar closed by the start limit, or by closeBar, gives the key back once its closed event runs', () => {
    m.createBar(SHOWN);
    fire(0);
    h.overlay!.fireClosed();
    expect(h.keys).toEqual(['register', 'unregister']);
    m.createBar(SHOWN);
    m.closeBar();
    h.overlay!.fireClosed();
    expect(h.keys).toEqual(['register', 'unregister', 'register', 'unregister']);
  });

  it('an old bar late close does not take the key from a newer bar (its hooks are not called once it is superseded)', () => {
    m.createBar(SHOWN);
    h.overlay!.fireClosed();
    m.createBar(SHOWN);
    expect(h.keys).toEqual(['register', 'unregister', 'register']);
  });

  it('a registration that throws does not stop the bar from being made', () => {
    m.configureWindows({
      onOverlayGone: onGone,
      collapseKey: {
        register: () => {
          throw new Error('no');
        },
        unregister: () => undefined,
      },
    });
    expect(() => m.createBar(SHOWN)).not.toThrow();
    expect(h.created).toBe(1);
  });
});
