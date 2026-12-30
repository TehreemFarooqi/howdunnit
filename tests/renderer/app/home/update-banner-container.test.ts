import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateRestartResult, UpdateStatus } from '../../../../src/shared/types';

// There is no DOM here, so the two hooks run outside React: `render` calls the component, runs the effects whose
// dependencies changed, and the test calls it again to see what those effects led to.
const h = vi.hoisted(() => {
  const slots: unknown[] = [];
  let at = 0;
  let pending: (() => void)[] = [];
  return {
    store: true,
    useState<T>(init: T) {
      const i = at++;
      if (!(i in slots)) slots[i] = init;
      return [slots[i] as T, (value: T) => void (slots[i] = value)] as const;
    },
    useEffect(fn: () => unknown, deps?: unknown[]) {
      const i = at++;
      const before = slots[i] as { deps?: unknown[]; off?: unknown } | undefined;
      if (before?.deps && deps && deps.every((d, n) => Object.is(d, before.deps![n]))) return;
      pending.push(() => {
        if (typeof before?.off === 'function') before.off();
        slots[i] = { deps, off: fn() };
      });
    },
    render<T>(component: () => T): T {
      at = 0;
      const out = component();
      for (const run of pending.splice(0)) run();
      return out;
    },
    reset() {
      for (const slot of slots) {
        const off = (slot as { off?: unknown } | undefined)?.off;
        if (typeof off === 'function') off();
      }
      slots.length = 0;
      pending = [];
    },
  };
});
vi.mock('react', async (actual) => {
  const react = await actual<object>();
  return { ...react, default: react, useState: h.useState, useEffect: h.useEffect };
});
vi.mock('../../../../src/shared/flavour', () => ({ FLAVOUR: 'store', accountAvailable: () => h.store }));

import { UpdateBanner } from '../../../../src/renderer/app/home/UpdateBanner';
import { AboutSection } from '../../../../src/renderer/app/settings/sections/AboutSection';

const ready: UpdateStatus = { state: 'ready', version: '2.0.0', lastCheckAt: null };
const listeners = new Map<string, () => void>();
let meeting = 'idle';
let answer: UpdateRestartResult = { ok: true };
const api = {
  updateStatus: vi.fn(async () => ready),
  onUpdateChanged: vi.fn(() => () => undefined),
  updateRestart: vi.fn(async () => answer),
  meetingStatus: vi.fn(async () => ({ state: meeting })),
  appInfo: vi.fn(async () => ({ version: '1.0.0' })),
};
const settle = (): Promise<unknown> => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  h.store = true;
  meeting = 'idle';
  answer = { ok: true };
  listeners.clear();
  vi.clearAllMocks();
  vi.stubGlobal('window', {
    howdunnit: api,
    addEventListener: (type: string, fn: () => void) => void listeners.set(type, fn),
    removeEventListener: (type: string) => void listeners.delete(type),
  });
  vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
afterEach(() => {
  h.reset();
  vi.unstubAllGlobals();
});

/** The banner once main's answers are in. */
async function shown(preparing = false) {
  const draw = () => h.render(() => UpdateBanner({ preparing }))!;
  // The first call asks for the update state; the next one, seeing it ready, asks about a meeting.
  draw();
  await settle();
  draw();
  await settle();
  return {
    html: () => renderToStaticMarkup(draw()),
    press: async () => {
      (draw() as React.ReactElement<{ onRestart(): void }>).props.onRestart();
      await settle();
    },
  };
}

describe('the banner on Home, with what it reads itself', () => {
  it('offers Restart, and a press reaches main', async () => {
    const banner = await shown();
    expect(banner.html()).toMatch(/<button[^>]*>Restart<\/button>/);
    expect(banner.html()).not.toContain('aria-disabled');
    await banner.press();
    expect(api.updateRestart).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['while a project is being prepared', true, 'idle', 'prepared'],
    ['during a meeting', false, 'listening', 'meeting'],
  ])('%s is greyed, says why, and a press asks main for nothing', async (_name, preparing, state, why) => {
    meeting = state;
    const banner = await shown(preparing);
    expect(banner.html()).toContain('aria-disabled="true"');
    expect(banner.html()).toContain(why);
    await banner.press();
    expect(api.updateRestart).not.toHaveBeenCalled();
  });

  it("says why main refused, until the window is come back to: the bar's closing is not told to it", async () => {
    answer = { ok: false, reason: 'meeting' };
    const banner = await shown();
    await banner.press();
    expect(banner.html()).toContain('while a meeting runs');
    listeners.get('focus')!();
    expect(banner.html()).not.toContain('while a meeting runs');
  });
});

describe('the free build', () => {
  it('asks main nothing about updates and says nothing of them in About', async () => {
    h.store = false;
    h.render(() => AboutSection());
    await settle();
    const html = renderToStaticMarkup(h.render(() => AboutSection()));
    expect(api.appInfo).toHaveBeenCalled();
    expect(api.updateStatus).not.toHaveBeenCalled();
    expect(html).not.toContain('about-update');
  });
});
