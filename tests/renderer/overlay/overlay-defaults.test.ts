import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as Constants from '../../../src/shared/constants';

// Other defaults than the shipped ones: a value the page retypes would show the shipped one.
vi.mock('../../../src/shared/constants', async (importOriginal) => {
  const real = await importOriginal<typeof Constants>();
  return {
    ...real,
    DEFAULT_SETTINGS: {
      ...real.DEFAULT_SETTINGS,
      overlay: { opacity: 0.9, fontSize: 17 },
      hotkeys: { askNow: 'Alt+F9', toggleVisibility: 'Alt+F10' },
    },
  };
});
vi.mock('../../../src/renderer/overlay/audio/meeting-capture', () => ({
  beginCapture: vi.fn(),
  endCapture: vi.fn(),
  startSource: vi.fn(),
  stopSource: vi.fn(),
}));

beforeAll(() => {
  (globalThis as unknown as { window: unknown }).window = {
    howdunnit: {},
    screen: { availHeight: 1000 },
    innerWidth: 600,
  };
});

describe('before its settings arrive, the bar draws what DEFAULT_SETTINGS holds', () => {
  it('the alpha of the bar', async () => {
    const { barView } = await import('../../../src/renderer/overlay/bar-view');
    const v = barView({
      meeting: { state: 'idle' },
      ownMeetingSeen: false,
      notices: [],
      failed: { pc: false, mic: false },
      turns: [],
      settings: null,
      level: 0,
      autoPaused: false,
      expanded: false,
      answering: false,
    });
    expect(v.alpha.bar).toBe(0.9);
  });
  it('the answer text size and both shortcuts', async () => {
    const { App } = await import('../../../src/renderer/overlay/App');
    const html = renderToStaticMarkup(React.createElement(App));
    expect(html).toMatch(/--answer-font-size:\s*17\.5px/);
    expect(html).toContain('Alt+F9');
    expect(html).toContain('Alt+F10');
  });
});
