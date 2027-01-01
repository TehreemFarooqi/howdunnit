// The bar while main has paused the meeting because nobody spoke: what the page stops, what it shows and what "Go on listening" does.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeetingStatus, Settings } from '../../../src/shared/types';

const capture = vi.hoisted(() => ({
  beginCapture: vi.fn(),
  endCapture: vi.fn(),
  startSource: vi.fn(),
  stopSource: vi.fn(),
}));
vi.mock('../../../src/renderer/overlay/audio/meeting-capture', () => capture);

import {
  goOnListening,
  initController,
  pressSource,
  startMeeting,
  stopMeeting,
} from '../../../src/renderer/overlay/controller';
import { useOverlayStore } from '../../../src/renderer/overlay/store';
import { barView, shouldExpandBar, type ExpandSignals } from '../../../src/renderer/overlay/bar-view';
import { pausedLine } from '../../../src/renderer/overlay/status';
import { Bar, PauseAnnouncer, type BarProps } from '../../../src/renderer/overlay/components/Bar';
import { Tile } from '../../../src/renderer/overlay/components/Tile';

let onState: (m: MeetingStatus) => void = () => undefined;
const off = () => () => undefined;
const api = {
  settingsGet: vi.fn(),
  onSettingsChanged: vi.fn(off),
  onMeetingState: vi.fn((cb: (m: MeetingStatus) => void) => {
    onState = cb;
    return () => undefined;
  }),
  onMeetingTranscript: vi.fn(off),
  onAutoPaused: vi.fn(off),
  onAnswerQuestion: vi.fn(off),
  meetingStatus: vi.fn(),
  meetingStart: vi.fn(),
  meetingStop: vi.fn(),
  meetingCaptureFailed: vi.fn(),
  meetingSetSource: vi.fn(),
};

const live: MeetingStatus = {
  state: 'listening',
  meetingId: 1,
  projectId: 'p1',
  microphone: true,
  pcOn: true,
  pcUnavailable: false,
  micOn: true,
  micUnavailable: false,
};
const paused: MeetingStatus = {
  ...live,
  microphone: false,
  pcOn: false,
  micOn: false,
  paused: { sources: ['pc', 'mic'], minutes: 15 },
};
const pcPaused: MeetingStatus = { ...live, micOn: false, pcOn: false, paused: { sources: ['pc'], minutes: 30 } };
const stopped = (): unknown[] => capture.stopSource.mock.calls.map((c) => c[0]);

beforeEach(async () => {
  vi.clearAllMocks();
  (globalThis as unknown as { window: unknown }).window = { howdunnit: api };
  api.settingsGet.mockResolvedValue({} as Settings);
  api.meetingStatus.mockResolvedValue({ state: 'idle' });
  api.meetingStart.mockResolvedValue({ source: 'synthetic', microphone: true, meetingId: 1 });
  api.meetingStop.mockResolvedValue(undefined);
  api.meetingCaptureFailed.mockResolvedValue(undefined);
  api.meetingSetSource.mockResolvedValue(undefined);
  capture.beginCapture.mockResolvedValue(undefined);
  capture.startSource.mockResolvedValue(true);
  await initController();
  await stopMeeting();
  onState({ state: 'idle' });
  onState(live);
  await startMeeting();
  capture.stopSource.mockClear();
});

describe('the page while the meeting is paused', () => {
  it('stops its own capture, once, and tells main nothing', () => {
    onState(paused);
    expect(stopped()).toEqual(['pc', 'mic']);
    onState({ ...paused, answerNotices: ['x'] });
    expect(stopped()).toEqual(['pc', 'mic']);
    expect(api.meetingSetSource).not.toHaveBeenCalled();
    expect(useOverlayStore.getState().level).toBe(0);
  });

  it('stops both captures, so the microphone is let go also when the pause does not name it', () => {
    onState({ ...pcPaused, micUnavailable: true });
    expect(stopped()).toEqual(['pc', 'mic']);
  });

  it('go on opens only what the pause names', async () => {
    onState(pcPaused);
    await goOnListening();
    expect(capture.startSource.mock.calls.map((c) => c[0])).toEqual(['pc']);
  });

  it('go on opens the same sources again and switches each on once it runs', async () => {
    onState(paused);
    await goOnListening();
    expect(capture.startSource.mock.calls.map((c) => c[0])).toEqual(['pc', 'mic']);
    expect(api.meetingSetSource.mock.calls).toEqual([
      ['pc', true],
      ['mic', true],
    ]);
  });

  it('a state that still says paused while going on stops nothing that was just opened', async () => {
    onState(paused);
    capture.stopSource.mockClear();
    const going = goOnListening();
    onState(paused);
    await going;
    expect(stopped()).toEqual([]);
  });

  it('a second pause stops the capture again', async () => {
    onState(paused);
    await goOnListening();
    onState(live);
    capture.stopSource.mockClear();
    onState(paused);
    expect(stopped()).toEqual(['pc', 'mic']);
  });

  it('a source that cannot be opened on going on is shown unavailable and not switched on', async () => {
    onState(pcPaused);
    capture.startSource.mockRejectedValue(new Error('denied'));
    await goOnListening();
    expect(useOverlayStore.getState().failed.pc).toBe(true);
    expect(api.meetingCaptureFailed).toHaveBeenCalledOnce();
    expect(api.meetingSetSource).not.toHaveBeenCalled();
  });

  it('does nothing when the meeting is not paused', async () => {
    await goOnListening();
    expect(capture.startSource).not.toHaveBeenCalled();
  });
});

describe('the page when main has given the microphone’s stream up', () => {
  it('lets the microphone go, once, and a press opens it again', async () => {
    onState({ ...live, micUnavailable: true });
    expect(stopped()).toEqual(['mic']);
    onState({ ...live, micUnavailable: true, answerNotices: ['x'] });
    expect(stopped()).toEqual(['mic']);
    expect(api.meetingSetSource).not.toHaveBeenCalled();
    await pressSource('mic');
    expect(capture.startSource.mock.calls.map((c) => c[0])).toEqual(['mic']);
    expect(api.meetingSetSource.mock.calls).toEqual([['mic', true]]);
  });
});

const view = (meeting: MeetingStatus) =>
  barView({
    meeting,
    ownMeetingSeen: true,
    notices: [],
    failed: { pc: false, mic: false },
    turns: [],
    settings: null,
    level: 0,
    autoPaused: false,
    expanded: false,
    answering: false,
  });

const noop = (): void => undefined;
const bar = (meeting: MeetingStatus): string =>
  renderToStaticMarkup(
    React.createElement(Bar, {
      view: view(meeting),
      elapsed: '16:00',
      accelerator: '',
      collapseKey: '',
      expanded: false,
      menuOpen: false,
      typing: false,
      question: '',
      answering: false,
      devicePanel: null,
      onToggleExpanded: noop,
      onMenu: noop,
      onCollapse: noop,
      onAnswer: noop,
      onAskToggle: noop,
      onQuestion: noop,
      onSubmit: noop,
      onCloseInput: noop,
      onEnd: noop,
      onSource: noop,
      onDevicePanel: noop,
      onGoOn: noop,
    } satisfies BarProps),
  );

describe('what the bar shows of the pause', () => {
  it('has the button only while paused, and keeps the typed question', () => {
    expect(bar(live)).not.toContain('Go on listening');
    expect(bar(paused)).toContain('>Go on listening</button>');
    expect(view(paused)).toMatchObject({ capturing: false, askEnabled: true });
    expect(view(paused).pausedLine).toContain('15');
    expect(view(pcPaused).pausedLine).toContain('30');
    expect(view(live).pausedLine).toBeNull();
  });

  it('announces the sentence in a status of its own, empty until the pause', () => {
    const announced = (line: string | null): string =>
      renderToStaticMarkup(React.createElement(PauseAnnouncer, { line }));
    expect(announced(null)).toMatch(/role="status"[^>]*><\//);
    expect(announced(pausedLine(15))).toContain(`>${pausedLine(15)}</`);
  });

  it('brings a collapsed bar back at each pause, once', () => {
    const signals = (): ExpandSignals => {
      const s = useOverlayStore.getState();
      return {
        answering: false,
        answerFailed: false,
        autoPaused: false,
        notice: s.meeting.paused ? pausedLine(s.meeting.paused.minutes) : null,
        noticeSeq: s.noticeSeq,
        answerPressed: 0,
      };
    };
    for (let i = 0; i < 2; i++) {
      const before = signals();
      onState(paused);
      const first = signals();
      expect(shouldExpandBar(before, first)).toBe(true);
      onState({ ...paused, answerNotices: [] });
      expect(shouldExpandBar(first, signals())).toBe(false);
      onState(live);
    }
  });

  it('the tile says that nothing is listened to', () => {
    const tile = (p: boolean): string =>
      renderToStaticMarkup(React.createElement(Tile, { level: 0, capturing: false, paused: p, onExpand: noop }));
    expect(tile(true)).toContain('aria-label="Show the meeting bar. Not listening."');
    expect(tile(false)).toContain('aria-label="Show the meeting bar"');
  });
});
