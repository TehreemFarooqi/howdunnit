import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const state = {
    calls: [] as string[],
    options: null as Record<string, unknown> | null,
    cfg: {
      overlay: { opacity: 0.78, fontSize: 13 },
      appearance: { theme: 'dark' },
    },
    win: null as ReturnType<typeof makeWin> | null,
    visible: true,
    minimized: false,
    bounds: { x: 0, y: 0, width: 0, height: 0 },
    extraWidth: 0,
    failNextBounds: false,
  };
  function makeWin() {
    const once = new Map<string, () => void>();
    const on = new Map<string, () => void>();
    const wcOn = new Map<string, (...a: unknown[]) => void>();
    const log = (s: string): void => void state.calls.push(s);
    return {
      once: (e: string, f: () => void) => void once.set(e, f),
      on: (e: string, f: () => void) => void on.set(e, f),
      fire: (e: string) => (once.get(e) ?? on.get(e))?.(),
      fireWc: (e: string, ...a: unknown[]) => wcOn.get(e)?.(...a),
      webContents: { on: (e: string, f: (...a: unknown[]) => void) => void wcOn.set(e, f) },
      isDestroyed: () => false,
      setContentProtection: (b: boolean) => log(`protect:${b}`),
      setAlwaysOnTop: (b: boolean, level?: string) => log(`top:${b}:${level ?? ''}`),
      destroy: () => log('destroy'),
      setOpacity: () => log('opacity'),
      show: () => {
        state.minimized = false;
        log('show');
      },
      showInactive: () => {
        state.minimized = false;
        log('showInactive');
      },
      restore: () => void (state.minimized = false),
      hide: () => log('hide'),
      isVisible: () => state.visible,
      isMinimized: () => state.minimized,
      setFocusable: (b: boolean) => log(`focusable:${b}`),
      focus: () => log('focus'),
      blur: () => log('blur'),
      setSkipTaskbar: (b: boolean) => log(`skipTaskbar:${b}`),
      // Windows reports a width larger than the one it was given on a scaled display.
      getBounds: () => ({ ...state.bounds, width: state.bounds.width + state.extraWidth }),
      getSize: () => [state.bounds.width + state.extraWidth, state.bounds.height],
      getPosition: () => [state.bounds.x, state.bounds.y],
      setSize: (w: number, hgt: number) => log(`setSize:${w},${hgt}`),
      setBounds: (b: { x: number; y: number; width: number; height: number }) => {
        if (state.failNextBounds) {
          state.failNextBounds = false;
          throw new Error('setBounds failed');
        }
        log(`bounds:${b.x},${b.y},${b.width},${b.height}`);
        state.bounds = { ...b };
      },
    };
  }
  return { state, makeWin };
});

vi.mock('../../../src/main/services/config/settings', () => ({
  settings: () => ({
    get: () => h.state.cfg,
  }),
}));
vi.mock('../../../src/main/windows/secure-window', () => ({
  createSecureWindow: (_page: string, options: Record<string, unknown>, beforeLoad: (w: unknown) => void) => {
    h.state.options = options;
    h.state.win = h.makeWin();
    h.state.bounds = {
      x: options.x as number,
      y: options.y as number,
      width: options.width as number,
      height: options.height as number,
    };
    beforeLoad(h.state.win);
    return h.state.win;
  },
}));

/** A fake of Electron's `screen`: displays are work areas, a rectangle belongs to the one it overlaps most (else the first), and events can be fired. */
const fake = vi.hoisted(() => {
  const state = {
    displays: [] as { x: number; y: number; width: number; height: number }[],
    listeners: new Map<string, Set<() => void>>(),
  };
  const overlap = (
    r: { x: number; y: number; width: number; height: number },
    d: { x: number; y: number; width: number; height: number },
  ): number =>
    Math.max(0, Math.min(r.x + r.width, d.x + d.width) - Math.max(r.x, d.x)) *
    Math.max(0, Math.min(r.y + r.height, d.y + d.height) - Math.max(r.y, d.y));
  const screen = {
    getDisplayMatching: (r: { x: number; y: number; width: number; height: number }) => {
      let best = state.displays[0]!;
      for (const d of state.displays) if (overlap(r, d) > overlap(r, best)) best = d;
      return { workArea: best };
    },
    on: (e: string, f: () => void) => void (state.listeners.get(e) ?? state.listeners.set(e, new Set()).get(e)!).add(f),
    removeListener: (e: string, f: () => void) => void state.listeners.get(e)?.delete(f),
  };
  const emit = (e: string): void => state.listeners.get(e)?.forEach((f) => f());
  return { state, screen, emit };
});
const screen = fake.screen;

import type * as OverlayModule from '../../../src/main/windows/overlay';
let overlay: typeof OverlayModule;

const WORK = { x: 0, y: 0, width: 1024, height: 720 };
/** The bar's screen-share choice as the agreement carries it. */
const HIDDEN = { hideFromScreenShare: true };
const SHOWN = { hideFromScreenShare: false };

beforeEach(async () => {
  vi.resetModules();
  h.state.calls.length = 0;
  h.state.visible = true;
  h.state.minimized = false;
  h.state.extraWidth = 0;
  fake.state.displays = [{ x: 0, y: 0, width: 1024, height: 720 }];
  fake.state.listeners.clear();
  overlay = await import('../../../src/main/windows/overlay');
});

describe('overlay window creation', () => {
  it('is created hidden, 860 wide, centred and 12 below the top of the work area, not resizable by its border', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    expect(h.state.options).toMatchObject({
      show: false,
      x: 82,
      y: 12,
      width: 860,
      height: 96,
      resizable: false,
      frame: false,
      transparent: true,
      skipTaskbar: true,
    });
  });

  it('is made at the bounds of the work area it is given', () => {
    overlay.createOverlay({}, { x: 100, y: 50, width: 800, height: 600 }, screen, SHOWN);
    expect(h.state.options).toMatchObject({ x: 112, y: 62, width: 776, height: 96 });
  });

  it('with hiding chosen, is content-protected before it can be shown, then shown without taking focus', () => {
    overlay.createOverlay({}, WORK, screen, HIDDEN);
    expect(h.state.calls).toContain('protect:true');
    expect(h.state.calls.some((c) => c === 'show' || c === 'showInactive')).toBe(false);
    h.state.win!.fire('ready-to-show');
    const protect = h.state.calls.indexOf('protect:true');
    const shown = h.state.calls.indexOf('showInactive');
    expect(shown).toBeGreaterThan(protect);
    expect(h.state.calls).not.toContain('show');
  });

  it('with hiding not chosen (the default), protection is set to off before it can be shown: the bar shows in screen shares', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    expect(h.state.calls).toContain('protect:false');
    expect(h.state.calls).not.toContain('protect:true');
    h.state.win!.fire('ready-to-show');
    expect(h.state.calls.indexOf('showInactive')).toBeGreaterThan(h.state.calls.indexOf('protect:false'));
  });

  it('follows the choice it is given, not the settings, and has no window opacity', () => {
    for (const opacity of [1, 0.78, 0.55]) {
      h.state.calls.length = 0;
      h.state.cfg.overlay.opacity = opacity;
      overlay.createOverlay({}, WORK, screen, HIDDEN);
      h.state.win!.fire('ready-to-show');
      expect(h.state.calls).toContain('protect:true');
      expect(h.state.calls).not.toContain('opacity');
    }
  });

  it('calls onGone when the window closes, its renderer dies, or its page navigates or reloads', () => {
    const onGone = vi.fn();
    overlay.createOverlay({ onGone }, WORK, screen, SHOWN);
    h.state.win!.fire('closed');
    h.state.win!.fireWc('render-process-gone');
    h.state.win!.fireWc('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(onGone).toHaveBeenCalledTimes(3);
    h.state.win!.fireWc('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    h.state.win!.fireWc('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    expect(onGone).toHaveBeenCalledTimes(3);
  });
});

describe('overlay focus', () => {
  const focusable = (): string[] => h.state.calls.filter((c) => c.startsWith('focusable:'));

  it('is focusable while idle, passive while listening, focusable only while the Ask input is open', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.calls.length = 0;
    overlay.setOverlayListening(true);
    expect(focusable()).toEqual(['focusable:false']);
    overlay.setOverlayAskInput(true);
    expect(focusable()).toEqual(['focusable:false', 'focusable:true']);
    expect(h.state.calls.at(-1)).toBe('focus');
    overlay.setOverlayAskInput(false);
    expect(focusable().at(-1)).toBe('focusable:false');
    expect(h.state.calls).toContain('blur');
    overlay.setOverlayListening(false);
    expect(focusable().at(-1)).toBe('focusable:true');
  });

  it('stopping the meeting while the input is open closes the input and makes the window focusable', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    overlay.setOverlayListening(true);
    overlay.setOverlayAskInput(true);
    h.state.calls.length = 0;
    overlay.setOverlayListening(false);
    expect(focusable()).toEqual(['focusable:true']);
  });

  it('opening the input while not listening changes no focus rule (the window is focusable already)', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.calls.length = 0;
    overlay.setOverlayAskInput(true);
    expect(focusable()).toEqual(['focusable:true']);
  });

  it('keeps the window off the taskbar after a focus change', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.calls.length = 0;
    overlay.setOverlayListening(true);
    expect(h.state.calls).toEqual(['focusable:false', 'skipTaskbar:true']);
  });
});

describe('overlay during a meeting', () => {
  it('nothing in a whole bar lifetime changes its screen-share choice, hidden or shown', () => {
    for (const opts of [HIDDEN, SHOWN]) {
      h.state.calls.length = 0;
      overlay.createOverlay({}, WORK, screen, opts);
      h.state.win!.fire('ready-to-show');
      overlay.setOverlayMeetingActive(true);
      overlay.setOverlayListening(true);
      overlay.setOverlayAskInput(true);
      overlay.setOverlayAskInput(false);
      overlay.resizeOverlay(300);
      overlay.setOverlayCollapsed(true);
      overlay.setOverlayCollapsed(false);
      overlay.setMainWindowVisible(true);
      overlay.setMainWindowVisible(false);
      overlay.setOverlayListening(false);
      overlay.setOverlayMeetingActive(false);
      expect(h.state.calls.filter((c) => c.startsWith('protect:'))).toEqual([`protect:${opts.hideFromScreenShare}`]);
    }
  });

  it('exports no way to hide, minimize or change the privacy of the bar', () => {
    expect(Object.keys(overlay).sort()).toEqual(
      [
        'createOverlay',
        'getOverlay',
        'isOverlayCollapsed',
        'overlayPresence',
        'resizeOverlay',
        'setOverlayCollapsed',
        'setMainWindowVisible',
        'setOverlayAskInput',
        'setOverlayListening',
        'setOverlayMeetingActive',
      ].sort(),
    );
  });
});

describe('overlay guard lines', () => {
  const focusable = (): string[] => h.state.calls.filter((c) => c.startsWith('focusable:'));

  it('Stop with the Ask input open, then a second meeting is passive while listening', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    overlay.setOverlayListening(true);
    overlay.setOverlayAskInput(true);
    overlay.setOverlayListening(false);
    h.state.calls.length = 0;
    overlay.setOverlayListening(true);
    expect(focusable()).toEqual(['focusable:false']);
  });

  it('the Ask input opened while idle does not leave the next meeting focusable', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    overlay.setOverlayAskInput(true);
    h.state.calls.length = 0;
    overlay.setOverlayListening(true);
    expect(focusable()).toEqual(['focusable:false']);
  });

  it('a hidden bar is shown inactive when the meeting starts', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.visible = false;
    h.state.calls.length = 0;
    overlay.setOverlayMeetingActive(true);
    expect(h.state.calls).toEqual(['showInactive']);
  });

  it('a minimized bar is shown inactive when the meeting starts', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.minimized = true;
    h.state.calls.length = 0;
    overlay.setOverlayMeetingActive(true);
    expect(h.state.calls).toEqual(['showInactive']);
    expect(h.state.minimized).toBe(false);
  });

  it('does not put a minimized window back on the skip-taskbar list after a focus change', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.minimized = true;
    h.state.calls.length = 0;
    overlay.setOverlayListening(true);
    expect(h.state.calls).toEqual(['focusable:false']);
  });
});

describe('resizing the bar to its content', () => {
  it('sets the height and keeps x, y and width', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.calls.length = 0;
    overlay.resizeOverlay(300);
    expect(h.state.calls).toEqual(['bounds:82,12,860,300']);
  });

  it('keeps x, y and width after the user has dragged the bar', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.bounds = { x: 100, y: 340, width: 860, height: 96 };
    overlay.resizeOverlay(250);
    expect(h.state.bounds).toEqual({ x: 100, y: 340, width: 860, height: 250 });
  });

  it("clamps between the bar's own height and 70% of the work area", () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    overlay.resizeOverlay(10);
    expect(h.state.bounds.height).toBe(96);
    overlay.resizeOverlay(4000);
    expect(h.state.bounds.height).toBe(504);
    overlay.resizeOverlay(504);
    expect(h.state.bounds.height).toBe(504);
  });

  it('does nothing and throws nothing when there is no bar', () => {
    expect(() => overlay.resizeOverlay(300)).not.toThrow();
    expect(h.state.calls).toEqual([]);
  });

  it('sets the intended bounds once more right after creation, before it is shown', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    expect(h.state.calls.filter((c) => c.startsWith('bounds:'))).toEqual(['bounds:82,12,860,96']);
    expect(h.state.calls).not.toContain('showInactive');
  });

  it('never grows: three resizes on a display that reports a wider window each set the remembered width', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.extraWidth = 14; // what Windows reports back for a non-resizable window on a scaled display
    h.state.calls.length = 0;
    overlay.resizeOverlay(200);
    overlay.resizeOverlay(300);
    overlay.resizeOverlay(250);
    expect(h.state.calls).toEqual(['bounds:82,12,860,200', 'bounds:82,12,860,300', 'bounds:82,12,860,250']);
  });

  it('keeps the dragged position (from getPosition) and passes no width or height read from the window', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.extraWidth = 14;
    h.state.bounds = { x: 100, y: 340, width: 874, height: 96 };
    h.state.calls.length = 0;
    overlay.resizeOverlay(250);
    expect(h.state.calls).toEqual(['bounds:100,340,860,250']);
    expect(h.state.calls.some((c) => c.startsWith('setSize:'))).toBe(false);
  });
});

describe('the overlay level: always on top, whatever any setting says', () => {
  const lastTop = (): string | undefined => h.state.calls.filter((c) => c.startsWith('top:')).at(-1);

  it('is created always on top and not minimizable', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    expect(h.state.options).toMatchObject({ alwaysOnTop: true, minimizable: false });
  });

  it('is at the screen-saver level while the main window is hidden and at the ordinary level while it is on screen', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    expect(lastTop()).toBe('top:true:screen-saver');
    overlay.setMainWindowVisible(true);
    expect(lastTop()).toBe('top:true:floating');
    overlay.setMainWindowVisible(false);
    expect(lastTop()).toBe('top:true:screen-saver');
  });

  it('nothing in a whole bar lifetime turns always-on-top off', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.win!.fire('ready-to-show');
    overlay.setMainWindowVisible(true);
    overlay.setOverlayMeetingActive(true);
    overlay.setOverlayListening(true);
    overlay.setMainWindowVisible(false);
    overlay.setMainWindowVisible(true);
    overlay.setOverlayListening(false);
    overlay.setOverlayMeetingActive(false);
    expect(h.state.calls.filter((c) => c.startsWith('top:false'))).toEqual([]);
    expect(h.state.calls.filter((c) => c.startsWith('top:')).length).toBeGreaterThan(0);
  });

  it('a window created while the main window is visible starts at the ordinary level, still on top', () => {
    overlay.setMainWindowVisible(true);
    h.state.calls.length = 0;
    overlay.createOverlay({}, WORK, screen, SHOWN);
    expect(h.state.calls).toContain('top:true:floating');
    expect(h.state.calls.filter((c) => c.startsWith('top:false'))).toEqual([]);
    expect(h.state.calls).not.toContain('top:true:screen-saver');
  });

  it('setMainWindowVisible with no overlay does nothing and throws nothing', () => {
    expect(() => overlay.setMainWindowVisible(true)).not.toThrow();
    expect(h.state.calls).toEqual([]);
  });
});

describe('overlay closing hooks', () => {
  it('onClosed runs after the overlay is gone, from the closed event only', () => {
    const seen: (unknown | null)[] = [];
    const onClosed = vi.fn(() => void seen.push(overlay.getOverlay()));
    overlay.createOverlay({ onClosed }, WORK, screen, SHOWN);
    h.state.win!.fireWc('render-process-gone');
    expect(onClosed).not.toHaveBeenCalled();
    h.state.win!.fire('closed');
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([null]);
  });

  it('a crashed renderer calls onGone and then destroys the window', () => {
    const order: string[] = [];
    overlay.createOverlay({ onGone: () => order.push('gone') }, WORK, screen, SHOWN);
    h.state.calls.length = 0;
    h.state.win!.fireWc('render-process-gone');
    order.push(...h.state.calls.filter((c) => c === 'destroy'));
    expect(order).toEqual(['gone', 'destroy']);
  });

  it('an old window that closes after a newer bar exists neither ends the newer meeting nor shows the main window', () => {
    const onGone = vi.fn();
    const onClosed = vi.fn();
    overlay.createOverlay({ onGone, onClosed }, WORK, screen, SHOWN);
    const old = h.state.win!;
    const second = overlay.createOverlay({ onGone, onClosed }, WORK, screen, SHOWN);
    old.fire('closed');
    old.fireWc('render-process-gone');
    old.fireWc('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(onGone).not.toHaveBeenCalled();
    expect(onClosed).not.toHaveBeenCalled();
    expect(overlay.getOverlay()).toBe(second); // and the newer window is still the bar
  });
});

describe('collapsing the bar to a tile', () => {
  const boundsCalls = (): string[] => h.state.calls.filter((c) => c.startsWith('bounds:'));

  it('is not collapsed on a new bar, and a new bar after a collapsed one is not collapsed either', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    expect(overlay.isOverlayCollapsed()).toBe(false);
    overlay.setOverlayCollapsed(true);
    expect(overlay.isOverlayCollapsed()).toBe(true);
    overlay.createOverlay({}, WORK, screen, SHOWN);
    expect(overlay.isOverlayCollapsed()).toBe(false);
  });

  it('a setBounds that throws leaves the flag as it was, so the page can revert and later resizes still apply', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.failNextBounds = true;
    expect(() => overlay.setOverlayCollapsed(true)).toThrow();
    expect(overlay.isOverlayCollapsed()).toBe(false);
    h.state.calls.length = 0;
    overlay.resizeOverlay(200);
    expect(boundsCalls()).toHaveLength(1);
    overlay.setOverlayCollapsed(true);
    expect(overlay.isOverlayCollapsed()).toBe(true);
    h.state.failNextBounds = true;
    expect(() => overlay.setOverlayCollapsed(false)).toThrow();
    expect(overlay.isOverlayCollapsed()).toBe(true);
  });

  it("collapse sets the tile at the bar's top-left corner, expand brings the bar back at the same place with the stored width", () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.bounds = { x: 100, y: 340, width: 860, height: 96 };
    h.state.extraWidth = 14; // a scaled display reports a wider window: nothing is read back from it
    h.state.calls.length = 0;
    overlay.setOverlayCollapsed(true);
    overlay.setOverlayCollapsed(false);
    expect(boundsCalls()).toEqual(['bounds:100,340,132,44', 'bounds:100,340,860,96']);
  });

  it('a resize asked for while collapsed is remembered, not applied; expanding gives the bar the last height asked, clamped', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    overlay.setOverlayCollapsed(true);
    h.state.calls.length = 0;
    overlay.resizeOverlay(300);
    overlay.resizeOverlay(4000);
    overlay.resizeOverlay(250);
    expect(boundsCalls()).toEqual([]);
    expect(h.state.bounds).toMatchObject({ width: 132, height: 44 });
    overlay.setOverlayCollapsed(false);
    expect(boundsCalls()).toEqual(['bounds:82,12,860,250']);
    overlay.setOverlayCollapsed(true);
    overlay.resizeOverlay(4000);
    overlay.setOverlayCollapsed(false);
    expect(h.state.bounds).toMatchObject({ width: 860, height: 504 });
  });

  it('collapse and expand pressed quickly end at the size of the last state, with the stored width', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    overlay.resizeOverlay(200);
    for (const c of [true, false, true, false, true, true, false, true]) overlay.setOverlayCollapsed(c);
    expect(h.state.bounds).toMatchObject({ x: 82, y: 12, width: 132, height: 44 });
    overlay.setOverlayCollapsed(false);
    expect(h.state.bounds).toMatchObject({ x: 82, y: 12, width: 860, height: 200 });
    expect(h.state.calls.some((c) => c.startsWith('setSize:'))).toBe(false);
  });

  it('a resize while expanded applies at once as before, and a collapse with no bar does nothing and throws nothing', () => {
    overlay.setOverlayCollapsed(true);
    overlay.createOverlay({}, WORK, screen, SHOWN);
    overlay.resizeOverlay(300);
    expect(h.state.bounds).toMatchObject({ width: 860, height: 300 });
  });

  it('changes nothing about the level, the protection or the focus rule', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    overlay.setOverlayListening(true);
    h.state.calls.length = 0;
    overlay.setOverlayCollapsed(true);
    overlay.setOverlayCollapsed(false);
    expect(h.state.calls.filter((c) => !c.startsWith('bounds:'))).toEqual([]);
  });
});

describe('the tile and the bar stay wholly on a display', () => {
  const PRIMARY = { x: 0, y: 0, width: 1024, height: 720 };
  const SECOND = { x: 1024, y: -100, width: 1280, height: 1000 };
  const bounds = (): { x: number; y: number; width: number; height: number } => ({ ...h.state.bounds });

  it('a bar dragged partly off the display collapses to a tile and expands back, both wholly on it', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.bounds = { x: -500, y: 40, width: 860, height: 96 };
    overlay.setOverlayCollapsed(true);
    expect(bounds()).toEqual({ x: 0, y: 40, width: 132, height: 44 });
    overlay.setOverlayCollapsed(false);
    expect(bounds()).toEqual({ x: 0, y: 40, width: 860, height: 96 });
  });

  it('collapsing remembers where the bar was: a bar that fits goes back to exactly that place, through a clamped tile', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.bounds = { x: 300, y: 600, width: 860, height: 96 }; // 160 px off the right edge, and low
    overlay.setOverlayCollapsed(true);
    expect(bounds()).toEqual({ x: 300, y: 600, width: 132, height: 44 });
    h.state.bounds = { x: 1000, y: 700, width: 132, height: 44 }; // pretend the tile was pushed (a display change) before the expand
    overlay.setOverlayCollapsed(false);
    expect(bounds()).toEqual({ x: 164, y: 600, width: 860, height: 96 }); // the remembered (300, 600), moved inside: x is 1024-860, y already fits
  });

  it('on a narrower display the bar is as wide as barBounds gives for it, and wholly inside', () => {
    overlay.createOverlay({}, { x: 0, y: 0, width: 1024, height: 720 }, screen, SHOWN);
    fake.state.displays = [{ x: 0, y: 0, width: 700, height: 720 }];
    h.state.bounds = { x: 150, y: 12, width: 860, height: 96 };
    overlay.setOverlayCollapsed(true);
    overlay.setOverlayCollapsed(false);
    expect(bounds()).toEqual({ x: 24, y: 12, width: 676, height: 96 }); // the bar's width on a 700 wide display: 700 less the two margins
  });

  it('resize, collapse and expand use the work area of the display the bar is on, not the primary one', () => {
    fake.state.displays = [PRIMARY, SECOND];
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.bounds = { x: 1400, y: 0, width: 860, height: 96 };
    overlay.resizeOverlay(4000);
    expect(bounds()).toEqual({ x: 1400, y: 0, width: 860, height: 700 }); // 70% of 1000, not 70% of 720
    h.state.bounds = { x: 100, y: 0, width: 860, height: 700 };
    overlay.resizeOverlay(4000);
    expect(bounds().height).toBe(504); // the primary display's 70%
    h.state.bounds = { x: 1400, y: 0, width: 860, height: 504 };
    overlay.setOverlayCollapsed(true);
    overlay.resizeOverlay(4000);
    overlay.setOverlayCollapsed(false);
    expect(bounds()).toEqual({ x: 1400, y: 0, width: 860, height: 700 });
  });

  it('a bar on a second display whose work area has a negative origin stays inside it', () => {
    fake.state.displays = [PRIMARY, SECOND];
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.bounds = { x: 2200, y: -150, width: 860, height: 96 }; // right edge and top off the second display
    overlay.setOverlayCollapsed(true);
    expect(bounds()).toEqual({ x: 2172, y: -100, width: 132, height: 44 });
    overlay.setOverlayCollapsed(false);
    expect(bounds()).toEqual({ x: 1444, y: -100, width: 860, height: 96 });
  });

  it("when the bar's display is removed, the tile is clamped again and the bar returns inside the remaining display", () => {
    fake.state.displays = [PRIMARY, SECOND];
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.bounds = { x: 1300, y: 100, width: 860, height: 96 };
    overlay.setOverlayCollapsed(true);
    expect(bounds()).toEqual({ x: 1300, y: 100, width: 132, height: 44 });
    fake.state.displays = [PRIMARY];
    fake.emit('display-removed');
    expect(bounds()).toEqual({ x: 892, y: 100, width: 132, height: 44 });
    overlay.setOverlayCollapsed(false);
    expect(bounds()).toEqual({ x: 164, y: 100, width: 860, height: 96 });
  });

  it('when the display of an open bar is removed, the bar is clamped again, with a height the new display allows', () => {
    fake.state.displays = [PRIMARY, SECOND];
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.bounds = { x: 1300, y: 100, width: 860, height: 96 };
    overlay.resizeOverlay(650);
    expect(bounds().height).toBe(650);
    fake.state.displays = [PRIMARY];
    fake.emit('display-removed');
    expect(bounds()).toEqual({ x: 164, y: 100, width: 860, height: 504 });
  });

  it("a change of the display's size or scale clamps the current shape again", () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.bounds = { x: 100, y: 12, width: 860, height: 96 };
    fake.state.displays = [{ x: 0, y: 0, width: 900, height: 600 }];
    fake.emit('display-metrics-changed');
    expect(bounds()).toEqual({ x: 40, y: 12, width: 860, height: 96 });
    overlay.setOverlayCollapsed(true);
    fake.state.displays = [{ x: 0, y: 0, width: 100, height: 600 }];
    fake.emit('display-metrics-changed');
    expect(bounds()).toEqual({ x: 0, y: 12, width: 132, height: 44 }); // wider than the display: its corner is the display's corner
  });

  const inside = (
    r: { x: number; y: number; width: number; height: number },
    d: { x: number; y: number; width: number; height: number },
  ): boolean => r.x >= d.x && r.y >= d.y && r.x + r.width <= d.x + d.width && r.y + r.height <= d.y + d.height;

  it('a resize after the display narrowed to 800 gives a bar as wide as barBounds gives, wholly inside', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    const narrow = { x: 0, y: 0, width: 800, height: 720 };
    fake.state.displays = [narrow]; // no event reached the bar
    overlay.resizeOverlay(300);
    expect(bounds().width).toBe(776);
    expect(bounds().height).toBe(300);
    expect(inside(bounds(), narrow)).toBe(true);
  });

  it('a bar near the bottom asked to grow to 700 ends wholly inside, with its top moved up', () => {
    const tall = { x: 0, y: 0, width: 1024, height: 1000 };
    fake.state.displays = [tall];
    overlay.createOverlay({}, tall, screen, SHOWN);
    h.state.bounds = { x: 82, y: 880, width: 860, height: 96 };
    overlay.resizeOverlay(700);
    expect(bounds()).toEqual({ x: 82, y: 300, width: 860, height: 700 });
    h.state.bounds = { x: 82, y: 650, width: 860, height: 96 };
    fake.state.displays = [WORK];
    overlay.resizeOverlay(700); // 70% of 720 is 504
    expect(bounds()).toEqual({ x: 82, y: 216, width: 860, height: 504 });
  });

  it('a bar straddling two displays is placed wholly inside the one getDisplayMatching picks', () => {
    fake.state.displays = [PRIMARY, SECOND];
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.bounds = { x: 900, y: 0, width: 860, height: 96 }; // 124 px on the primary, 736 on the second
    overlay.resizeOverlay(300);
    expect(inside(bounds(), SECOND)).toBe(true);
    expect(bounds()).toEqual({ x: 1024, y: 0, width: 860, height: 300 });
  });

  it('collapse on a display, that display removed, expand: the bar is wholly inside the display that is left', () => {
    fake.state.displays = [PRIMARY, SECOND];
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.bounds = { x: 100, y: 0, width: 860, height: 96 };
    overlay.setOverlayCollapsed(true);
    fake.state.displays = [SECOND]; // the primary is gone and no event was seen
    overlay.setOverlayCollapsed(false);
    expect(inside(bounds(), SECOND)).toBe(true);
    expect(bounds()).toEqual({ x: 1024, y: 0, width: 860, height: 96 });
  });

  it("a work area smaller than the bar's minimum height gives no NaN and no negative numbers", () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    const tiny = { x: 0, y: 0, width: 20, height: 50 };
    fake.state.displays = [tiny];
    overlay.resizeOverlay(500);
    const b = bounds();
    for (const n of [b.x, b.y, b.width, b.height]) {
      expect(Number.isFinite(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(0);
    }
    expect(b.x).toBe(tiny.x); // the bar is never narrower than the tile, so on a work area narrower than that it starts at the edge
    overlay.setOverlayCollapsed(true);
    overlay.setOverlayCollapsed(false);
    expect(bounds().x).toBe(tiny.x);
  });

  it('listens for display changes only while the bar exists', () => {
    const count = (): number => [...fake.state.listeners.values()].reduce((n, set) => n + set.size, 0);
    expect(count()).toBe(0);
    overlay.createOverlay({}, WORK, screen, SHOWN);
    expect([...fake.state.listeners.keys()].sort()).toEqual(['display-metrics-changed', 'display-removed']);
    expect(count()).toBe(2);
    h.state.win!.fire('closed');
    expect(count()).toBe(0);
    fake.emit('display-removed'); // a change after the bar is gone touches nothing
  });

  it('never changes the level, the protection or the focus rule when it moves', () => {
    overlay.createOverlay({}, WORK, screen, SHOWN);
    h.state.bounds = { x: -500, y: 40, width: 860, height: 96 };
    h.state.calls.length = 0;
    overlay.setOverlayCollapsed(true);
    fake.emit('display-metrics-changed');
    overlay.setOverlayCollapsed(false);
    expect(h.state.calls.filter((c) => !c.startsWith('bounds:'))).toEqual([]);
  });
});

describe('the closed event releases what the bar held, whatever onGone does', () => {
  it('onClosed still runs when onGone throws, and the error still comes out of the event', () => {
    const boom = new Error('onGone failed');
    const onClosed = vi.fn();
    overlay.createOverlay(
      {
        onGone: () => {
          throw boom;
        },
        onClosed,
      },
      WORK,
      screen,
      SHOWN,
    );
    expect(() => h.state.win!.fire('closed')).toThrow(boom);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it('the display listeners are given back when onGone throws too', () => {
    overlay.createOverlay(
      {
        onGone: () => {
          throw new Error('x');
        },
      },
      WORK,
      screen,
      SHOWN,
    );
    expect(() => h.state.win!.fire('closed')).toThrow();
    expect([...fake.state.listeners.values()].reduce((n, set) => n + set.size, 0)).toBe(0);
  });
});
