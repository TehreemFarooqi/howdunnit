// What the bar page shows and hides in each of its states, found by test id, state attribute and accessible name.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Collapse from '../../../src/renderer/overlay/hooks/useCollapse';
import type * as Store from '../../../src/renderer/overlay/store';
import type { MeetingStatus } from '../../../src/shared/types';

const shape = vi.hoisted(() => ({ collapsed: false }));
vi.mock('../../../src/renderer/overlay/hooks/useCollapse', async (importOriginal) => {
  const real = await importOriginal<typeof Collapse>();
  return {
    useCollapse: (signals: Parameters<typeof real.useCollapse>[0]) => {
      const out = real.useCollapse(signals);
      return shape.collapsed ? { ...out, shape: { ...out.shape, collapsed: true } } : out;
    },
  };
});
vi.mock('../../../src/renderer/overlay/audio/meeting-capture', () => ({
  beginCapture: vi.fn(),
  endCapture: vi.fn(),
  startSource: vi.fn(),
  stopSource: vi.fn(),
}));
// Server rendering reads a store's initial state; these tests want the state each one set, so the page reads the live one.
vi.mock('../../../src/renderer/overlay/store', async (importOriginal) => {
  const real = await importOriginal<typeof Store>();
  const hook = Object.assign(
    (select: (s: ReturnType<typeof real.useOverlayStore.getState>) => unknown) =>
      select(real.useOverlayStore.getState()),
    real.useOverlayStore,
  );
  return { ...real, useOverlayStore: hook };
});
import { App } from '../../../src/renderer/overlay/App';
import { alphas } from '../../../src/renderer/overlay/bar-view';
import { useOverlayStore } from '../../../src/renderer/overlay/store';
import { barSettingsView } from '../../../src/shared/bar-settings';
import { MIC_UNAVAILABLE_NOTICE } from '../../../src/shared/audio';
import { DEFAULT_SETTINGS } from '../../../src/shared/constants';
import { AUTO_PAUSED_LINE, pausedLine } from '../../../src/renderer/overlay/status';

const T0 = Date.UTC(2026, 0, 1);
const initial = useOverlayStore.getState();
const settings = barSettingsView({ ...DEFAULT_SETTINGS, activeProjectId: 'p1' });
const listening = { state: 'listening', meetingId: 1, projectId: 'p1', autoAnswer: true } as MeetingStatus;
const html = (): string => renderToStaticMarkup(React.createElement(App));
/** The opening tag of the element with this test id. */
const tag = (page: string, id: string): string =>
  new RegExp(`<[a-z]+[^>]*data-testid="${id}"[^>]*>`).exec(page)?.[0] ?? '';
const has = (page: string, id: string): boolean => tag(page, id) !== '';
const disabled = (page: string, id: string): boolean => /\sdisabled(=|\s|>)/.test(tag(page, id));
const text = (page: string, id: string): string =>
  new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`).exec(page)?.[1] ?? '';
const state = (page: string, id: string): string => /data-state="([^"]*)"/.exec(tag(page, id))?.[1] ?? '';

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  (globalThis as unknown as { window: unknown }).window = {
    howdunnit: {},
    screen: { availHeight: 1000 },
    innerWidth: 600,
  };
});
afterAll(() => vi.useRealTimers());
beforeEach(() => {
  shape.collapsed = false;
  useOverlayStore.setState(initial, true);
});

describe('the bar page in its states', () => {
  it('listening with a project, a heard line and a level: live, answerable, and shows what was heard', () => {
    const s = useOverlayStore.getState();
    s.setSettings(settings);
    s.setMeeting(listening, T0);
    s.setTurns([
      { index: 1, speaker: 'them', endedAt: null, text: 'How does the cache expire?', final: true },
    ] as never);
    s.setLevel(2);
    const page = html();
    expect(text(page, 'meeting-status')).toBe('Listening');
    expect(has(page, 'bar-live')).toBe(true);
    expect(state(page, 'pc-control')).toBe('on');
    expect(state(page, 'mic-control')).toBe('on');
    expect(/data-level="(\d)"/.exec(tag(page, 'bar-level'))?.[1]).toBe('2');
    expect(disabled(page, 'ask-heard')).toBe(false);
    expect(disabled(page, 'ask-open')).toBe(false);
    expect(has(page, 'meeting-stop')).toBe(true);
    expect(page).toContain('How does the cache expire?');
    expect(has(page, 'meeting-notice')).toBe(false);
    expect(tag(page, 'bar-menu')).toContain('aria-expanded="false"');
  });

  it('the bar applies the default opacity before anything is changed', () => {
    const s = useOverlayStore.getState();
    s.setSettings(settings);
    s.setMeeting(listening, T0);
    const page = html();
    expect(page).toContain(`--bar-alpha:${alphas(DEFAULT_SETTINGS.overlay.opacity).bar}`);
    expect(page).toContain(`--answer-font-size:${DEFAULT_SETTINGS.overlay.fontSize + 0.5}px`);
  });

  it('listening with the microphone unavailable and auto answers paused shows both reasons, microphone retryable', () => {
    const s = useOverlayStore.getState();
    s.setSettings({ ...settings, meeting: { ...settings.meeting, autoAnswer: true } }); // a pause is shown only while automatic answers are on
    s.setMeeting(listening, T0);
    s.setFailed('mic', true);
    s.setAutoPaused(true);
    const page = html();
    expect(state(page, 'mic-control')).toBe('unavailable');
    expect(disabled(page, 'mic-control')).toBe(false);
    expect(state(page, 'pc-control')).toBe('on');
    expect(has(page, 'bar-live')).toBe(true); // the PC audio is still captured
    expect(text(page, 'auto-state')).toBe(AUTO_PAUSED_LINE);
    expect(text(page, 'meeting-notice')).toBe(MIC_UNAVAILABLE_NOTICE);
  });

  it('listening with no project chosen: nothing to answer from, so Answer and Ask are off and End is there', () => {
    const s = useOverlayStore.getState();
    s.setSettings(barSettingsView(DEFAULT_SETTINGS));
    s.setMeeting({ state: 'listening', meetingId: 1, autoAnswer: true } as MeetingStatus, T0);
    const page = html();
    expect(text(page, 'meeting-status')).toBe('Listening');
    expect(disabled(page, 'ask-heard')).toBe(true);
    expect(disabled(page, 'ask-open')).toBe(true);
    expect(has(page, 'meeting-stop')).toBe(true);
  });

  it('starting: not live, every audio control and Answer and Ask off, End available', () => {
    const s = useOverlayStore.getState();
    s.setSettings(settings);
    s.setMeeting({ state: 'starting', meetingId: 1 } as MeetingStatus, T0);
    const page = html();
    expect(text(page, 'meeting-status')).not.toBe('Listening');
    expect(has(page, 'bar-live')).toBe(false);
    expect(state(page, 'pc-control')).toBe('starting');
    expect(state(page, 'mic-control')).toBe('starting');
    for (const id of ['pc-control', 'mic-control', 'pc-menu-button', 'mic-menu-button', 'ask-heard', 'ask-open'])
      expect(disabled(page, id)).toBe(true);
    expect(has(page, 'meeting-stop')).toBe(true);
  });
});

describe('the page as the tile while the meeting is paused', () => {
  it('announces the pause in a status of its own', () => {
    shape.collapsed = true;
    useOverlayStore.getState().setMeeting({ ...listening, paused: { sources: ['pc'], minutes: 30 } }, T0);
    const page = html();
    expect(has(page, 'bar-tile')).toBe(true);
    expect(page).toMatch(new RegExp(`role="status"[^>]*>${pausedLine(30)}<`));
  });
});
