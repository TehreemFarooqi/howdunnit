import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false }, BrowserWindow: class {} }));

import {
  afterOverlayClosed,
  askShortcutTarget,
  BAR_WIDTH,
  barBounds,
  barPlacement,
  TILE_WIDTH,
  unstartedBarShouldClose,
  clampBarHeight,
  closeDecision,
  closePlan,
  OVERLAY_OPENING_MS,
  overlayOpening,
} from '../../../src/main/windows/window-rules';
import { titleBarColors } from '../../../src/main/windows/secure-window';

describe('unstartedBarShouldClose', () => {
  it('closes only this same bar, and only when its meeting never started', () => {
    for (const isThisBar of [true, false])
      for (const started of [true, false]) {
        expect(unstartedBarShouldClose({ isThisBar, started })).toBe(isThisBar && !started);
      }
    expect(unstartedBarShouldClose({ isThisBar: true, started: false })).toBe(true);
    expect(unstartedBarShouldClose({ isThisBar: true, started: true })).toBe(false);
    expect(unstartedBarShouldClose({ isThisBar: false, started: false })).toBe(false);
  });
});

describe('closeDecision', () => {
  it('hides the main window only while the overlay is on screen or opening and the app is not quitting', () => {
    for (const overlayOnScreen of [true, false])
      for (const overlayOpening of [true, false])
        for (const quitting of [true, false]) {
          const expected = (overlayOnScreen || overlayOpening) && !quitting ? 'hide' : 'close';
          expect(closeDecision({ overlayOnScreen, overlayOpening, quitting })).toBe(expected);
        }
    expect(closeDecision({ overlayOnScreen: false, overlayOpening: true, quitting: false })).toBe('hide');
    expect(closeDecision({ overlayOnScreen: false, overlayOpening: false, quitting: false })).toBe('close');
  });
});

describe('overlayOpening', () => {
  const limit = OVERLAY_OPENING_MS;
  it('is true only for a bar not yet shown and younger than its opening time', () => {
    expect(overlayOpening({ shownOnce: false, ageMs: 0 })).toBe(true);
    expect(overlayOpening({ shownOnce: false, ageMs: limit - 1 })).toBe(true);
    expect(overlayOpening({ shownOnce: false, ageMs: limit })).toBe(false);
    expect(overlayOpening({ shownOnce: false, ageMs: limit + 5000 })).toBe(false);
    expect(overlayOpening({ shownOnce: true, ageMs: 0 })).toBe(false);
    expect(overlayOpening({ shownOnce: true, ageMs: limit })).toBe(false);
  });
});

describe('afterOverlayClosed', () => {
  it('shows the main window only when it exists, is not visible and the app is not quitting', () => {
    expect(afterOverlayClosed({ mainExists: true, mainVisible: false, quitting: false })).toBe('show-main');
    expect(afterOverlayClosed({ mainExists: true, mainVisible: true, quitting: false })).toBe('none');
    expect(afterOverlayClosed({ mainExists: true, mainVisible: false, quitting: true })).toBe('none');
    expect(afterOverlayClosed({ mainExists: false, mainVisible: false, quitting: false })).toBe('none');
  });
});

describe('askShortcutTarget', () => {
  it('goes to the overlay when there is one, else to the main window', () => {
    expect(askShortcutTarget({ overlayExists: true })).toBe('overlay');
    expect(askShortcutTarget({ overlayExists: false })).toBe('main-ask');
  });
});

describe('barBounds', () => {
  it('is 860 wide, centred, 12 below the top of a 1024 by 720 work area', () => {
    expect(barBounds({ x: 0, y: 0, width: 1024, height: 720 })).toEqual({ x: 82, y: 12, width: 860, height: 96 });
  });
  it('is 860 wide, centred, 12 below the top of a 1920 by 1040 work area', () => {
    expect(barBounds({ x: 0, y: 0, width: 1920, height: 1040 })).toEqual({ x: 530, y: 12, width: 860, height: 96 });
  });
  it('leaves 12 on each side of a work area narrower than 884', () => {
    expect(barBounds({ x: 0, y: 0, width: 800, height: 600 })).toEqual({ x: 12, y: 12, width: 776, height: 96 });
    expect(barBounds({ x: 0, y: 0, width: 884, height: 600 })).toEqual({ x: 12, y: 12, width: 860, height: 96 });
    expect(barBounds({ x: 0, y: 0, width: 883, height: 600 })).toEqual({ x: 12, y: 12, width: 859, height: 96 });
  });
  it('follows a work area that does not start at 0,0 (a task bar on the left or the top)', () => {
    expect(barBounds({ x: 100, y: 50, width: 1920, height: 1040 })).toEqual({ x: 630, y: 62, width: 860, height: 96 });
    expect(barBounds({ x: -1920, y: 0, width: 1920, height: 1040 })).toEqual({
      x: -1390,
      y: 12,
      width: 860,
      height: 96,
    });
  });
});

describe('barPlacement', () => {
  const wa = { x: 0, y: 0, width: 1024, height: 720 };
  it('is the bar at the given position when it fits', () => {
    expect(barPlacement({ x: 82, y: 12 }, 96, wa)).toEqual({ x: 82, y: 12, width: 860, height: 96 });
  });
  it('takes its width from the constant and the work area each time', () => {
    expect(barPlacement({ x: 0, y: 0 }, 96, { ...wa, width: 800 }).width).toBe(776);
    expect(barPlacement({ x: 0, y: 0 }, 96, { ...wa, width: 2000 }).width).toBe(BAR_WIDTH);
  });
  it('is never narrower than the tile, on a work area narrower than the margins', () => {
    for (const width of [20, 100]) {
      const p = barPlacement({ x: 5, y: 5 }, 96, { x: 0, y: 0, width, height: 720 });
      expect(p.width).toBe(TILE_WIDTH);
      expect(p.x).toBe(0);
    }
    expect(barBounds({ x: 0, y: 0, width: 20, height: 720 }).width).toBe(TILE_WIDTH);
  });
  it('moves a bar that would extend below the bottom up, and never above the top or off the sides', () => {
    expect(barPlacement({ x: 82, y: 650 }, 500, wa)).toEqual({ x: 82, y: 220, width: 860, height: 500 });
    expect(barPlacement({ x: -300, y: -40 }, 96, wa)).toEqual({ x: 0, y: 0, width: 860, height: 96 });
    expect(barPlacement({ x: 900, y: 12 }, 96, wa).x).toBe(164);
  });
  it('clamps the height as clampBarHeight does', () => {
    expect(barPlacement({ x: 0, y: 0 }, 4000, wa).height).toBe(504);
    expect(barPlacement({ x: 0, y: 0 }, 1, wa).height).toBe(96);
  });
  it('stays wholly inside a work area smaller than the bar, with no negative or non-finite number', () => {
    const r = barPlacement({ x: 50, y: 50 }, 500, { x: 10, y: 20, width: 20, height: 50 });
    expect(r).toEqual({ x: 10, y: 20, width: TILE_WIDTH, height: 50 }); // never narrower than the tile; wider than the span, it starts at the span's edge
  });
});

describe('clampBarHeight', () => {
  const area = { height: 1000 };
  it("is never below the bar's own height", () => {
    expect(clampBarHeight(1, area)).toBe(96);
    expect(clampBarHeight(95, area)).toBe(96);
    expect(clampBarHeight(96, area)).toBe(96);
  });
  it('keeps a height inside the range', () => {
    expect(clampBarHeight(97, area)).toBe(97);
    expect(clampBarHeight(450, area)).toBe(450);
    expect(clampBarHeight(700, area)).toBe(700);
  });
  it('is never above 70% of the work area, rounded down', () => {
    expect(clampBarHeight(701, area)).toBe(700);
    expect(clampBarHeight(4000, area)).toBe(700);
    expect(clampBarHeight(4000, { height: 1040 })).toBe(728);
    expect(clampBarHeight(4000, { height: 719 })).toBe(503);
    expect(clampBarHeight(4000, { height: 720 })).toBe(504); // 0.7 * 720 is 503.99999999999994 in floating point
    expect(clampBarHeight(4000, { height: 1080 })).toBe(756);
  });
  it("falls back to the bar's own height when 70% of a tiny work area is less than that", () => {
    expect(clampBarHeight(4000, { height: 100 })).toBe(96);
  });
});

describe('titleBarColors', () => {
  const dark = { color: '#1c1e20', symbolColor: '#eef0f1' };
  const light = { color: '#eef0f1', symbolColor: '#17191b' };
  it('resolves each theme, and system from the OS', () => {
    expect(titleBarColors('dark', false)).toEqual(dark);
    expect(titleBarColors('light', true)).toEqual(light);
    expect(titleBarColors('system', false)).toEqual(light);
    expect(titleBarColors('system', true)).toEqual(dark);
  });
});

describe('the tile and keeping the bar on a display', () => {
  const WA = { x: 0, y: 0, width: 1920, height: 1040 };
  // A second display to the left of the first, higher up: its work area has a negative, non-zero origin.
  const LEFT = { x: -1280, y: -200, width: 1280, height: 960 };

  it('clampInto leaves a rectangle that is wholly inside as it is', async () => {
    const { clampInto } = await import('../../../src/main/windows/window-rules');
    expect(clampInto({ x: 82, y: 12, width: 860, height: 96 }, WA)).toEqual({ x: 82, y: 12, width: 860, height: 96 });
  });

  it('clampInto moves a rectangle whose left edge, right edge, top or bottom is off the work area', async () => {
    const { clampInto } = await import('../../../src/main/windows/window-rules');
    expect(clampInto({ x: -500, y: 40, width: 860, height: 96 }, WA)).toEqual({ x: 0, y: 40, width: 860, height: 96 });
    expect(clampInto({ x: 1500, y: 40, width: 860, height: 96 }, WA)).toEqual({
      x: 1060,
      y: 40,
      width: 860,
      height: 96,
    });
    expect(clampInto({ x: 100, y: -30, width: 860, height: 96 }, WA)).toEqual({ x: 100, y: 0, width: 860, height: 96 });
    expect(clampInto({ x: 100, y: 1000, width: 860, height: 96 }, WA)).toEqual({
      x: 100,
      y: 944,
      width: 860,
      height: 96,
    });
  });

  it('clampInto puts a rectangle larger than the work area at the top-left corner of the work area, size unchanged', async () => {
    const { clampInto } = await import('../../../src/main/windows/window-rules');
    expect(
      clampInto({ x: 300, y: 300, width: 2000, height: 1200 }, { x: 100, y: 50, width: 800, height: 600 }),
    ).toEqual({ x: 100, y: 50, width: 2000, height: 1200 });
  });

  it('clampInto works on a work area with a negative, non-zero origin', async () => {
    const { clampInto } = await import('../../../src/main/windows/window-rules');
    expect(clampInto({ x: -1500, y: -300, width: 860, height: 96 }, LEFT)).toEqual({
      x: -1280,
      y: -200,
      width: 860,
      height: 96,
    });
    expect(clampInto({ x: -100, y: 700, width: 860, height: 96 }, LEFT)).toEqual({
      x: -860,
      y: 664,
      width: 860,
      height: 96,
    });
  });

  it('tileBounds stays wholly inside the work area from any position, on a second display or after one is gone', async () => {
    const { tileBounds } = await import('../../../src/main/windows/window-rules');
    expect(tileBounds({ x: -500, y: 12 }, WA)).toEqual({ x: 0, y: 12, width: 132, height: 44 });
    expect(tileBounds({ x: 1900, y: 12 }, WA)).toEqual({ x: 1788, y: 12, width: 132, height: 44 });
    expect(tileBounds({ x: 40, y: -90 }, WA)).toEqual({ x: 40, y: 0, width: 132, height: 44 });
    expect(tileBounds({ x: 40, y: 2000 }, WA)).toEqual({ x: 40, y: 996, width: 132, height: 44 });
    expect(tileBounds({ x: -1390, y: -150 }, LEFT)).toEqual({ x: -1280, y: -150, width: 132, height: 44 });
    // The display the bar was on is gone: the display that matches now is the primary one, and the tile lands wholly inside it.
    expect(tileBounds({ x: -1390, y: -150 }, WA)).toEqual({ x: 0, y: 0, width: 132, height: 44 });
  });

  it('a tile fits any work area at least as large as the tile, and is never wholly outside it', async () => {
    const { tileBounds } = await import('../../../src/main/windows/window-rules');
    for (const x of [-5000, -1, 0, 777, 5000]) {
      for (const y of [-5000, -1, 0, 333, 5000]) {
        const t = tileBounds({ x, y }, LEFT);
        expect(t.x).toBeGreaterThanOrEqual(LEFT.x);
        expect(t.y).toBeGreaterThanOrEqual(LEFT.y);
        expect(t.x + t.width).toBeLessThanOrEqual(LEFT.x + LEFT.width);
        expect(t.y + t.height).toBeLessThanOrEqual(LEFT.y + LEFT.height);
      }
    }
  });
});

describe('closePlan: closing the main window and the audio test', () => {
  it('always ends an audio test, and the app ends when the window really closes', () => {
    const none = closePlan({ overlayOnScreen: false, overlayOpening: false, quitting: false });
    expect(none).toEqual({ decision: 'close', endTest: true, appEnds: true });
  });

  it('a close that only hides the window (a bar is on screen) ends the test too, and the app goes on', () => {
    expect(closePlan({ overlayOnScreen: true, overlayOpening: false, quitting: false })).toEqual({
      decision: 'hide',
      endTest: true,
      appEnds: false,
    });
    expect(closePlan({ overlayOnScreen: false, overlayOpening: true, quitting: false })).toEqual({
      decision: 'hide',
      endTest: true,
      appEnds: false,
    });
  });

  it('while quitting the window closes whatever is on screen', () => {
    expect(closePlan({ overlayOnScreen: true, overlayOpening: false, quitting: true })).toMatchObject({
      decision: 'close',
      appEnds: true,
    });
  });
});
