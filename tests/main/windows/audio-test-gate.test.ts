import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioTestGate, MIN_REPORT_GAP_MS, type AudioTestDeps } from '../../../src/main/windows/audio-test';
import { AUDIO_TEST_MS, MSG_AUDIO_TEST_MEETING } from '../../../src/shared/constants';
import type { AudioTestReport, AudioTestStatus } from '../../../src/shared/types';

const MAIN = 10;
const BAR = 20;
const TEST_WINDOW = 30;

function make() {
  const notes: AudioTestStatus[] = [];
  const calls: string[] = [];
  const state = {
    busy: false,
    mainId: MAIN as number | null,
    now: 1_000_000,
    openFails: false,
    nextWindow: TEST_WINDOW,
  };
  const deps: AudioTestDeps = {
    mainId: () => state.mainId,
    meetingBusy: () => state.busy,
    now: () => state.now,
    open: (o) => {
      if (state.openFails) throw new Error('no window');
      calls.push(`open:${o.microphone}:${o.micDeviceId}`);
      return state.nextWindow++;
    },
    destroy: () => void calls.push('destroy'),
    notify: (s) => void notes.push(s),
  };
  return { gate: new AudioTestGate(deps), notes, calls, state };
}

const report = (over: Partial<AudioTestReport> = {}): AudioTestReport => ({
  mic: 1,
  pc: 0,
  micError: false,
  pcError: false,
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('the audio test gate: starting', () => {
  it('allows nobody to capture until a test starts', () => {
    const { gate } = make();
    for (const id of [MAIN, BAR, TEST_WINDOW, null]) expect(gate.allowed(id)).toBe(false);
  });

  it('opens one hidden window for the main window, says when the test ends, and allows only that window', () => {
    const { gate, calls, state } = make();
    expect(gate.start(MAIN, { microphone: true, micDeviceId: 'abc' })).toEqual({
      granted: true,
      testId: 1,
      endsAt: state.now + AUDIO_TEST_MS,
    });
    expect(calls).toEqual(['open:true:abc']);
    expect(gate.allowed(TEST_WINDOW)).toBe(true);
    expect(gate.windowId()).toBe(TEST_WINDOW);
  });

  it('never allows the main window, the bar or any other window to capture, even while a test runs', () => {
    const { gate } = make();
    gate.start(MAIN, { microphone: true, micDeviceId: null });
    for (const id of [MAIN, BAR, TEST_WINDOW + 1, null]) expect(gate.allowed(id), String(id)).toBe(false);
  });

  it('refuses a start from any window but the main window, and opens nothing', () => {
    const { gate, calls } = make();
    expect(gate.start(BAR, { microphone: false, micDeviceId: null })).toMatchObject({
      granted: false,
      reason: 'window',
    });
    expect(calls).toEqual([]);
  });

  it('refuses a start when there is no main window', () => {
    const { gate, state } = make();
    state.mainId = null;
    expect(gate.start(MAIN, { microphone: false, micDeviceId: null }).granted).toBe(false);
  });

  it('refuses a start while a meeting is starting or running, with a code and a sentence', () => {
    const { gate, state, calls } = make();
    state.busy = true;
    expect(gate.start(MAIN, { microphone: false, micDeviceId: null })).toEqual({
      granted: false,
      reason: 'meeting',
      message: MSG_AUDIO_TEST_MEETING,
    });
    expect(calls).toEqual([]);
  });

  it('a refused start also ends a test that was running', () => {
    const { gate, state, calls } = make();
    gate.start(MAIN, { microphone: false, micDeviceId: null });
    state.busy = true;
    expect(gate.start(MAIN, { microphone: false, micDeviceId: null }).granted).toBe(false);
    expect(gate.allowed(TEST_WINDOW)).toBe(false);
    expect(calls).toEqual(['open:false:null', 'destroy']);
  });

  it('a window that cannot be made is a refusal, and nothing is left allowed', () => {
    const { gate, state } = make();
    state.openFails = true;
    expect(gate.start(MAIN, { microphone: false, micDeviceId: null })).toMatchObject({
      granted: false,
      reason: 'failed',
    });
    expect(gate.windowId()).toBeNull();
  });

  it('a second start destroys the first window, opens a new one, restarts the 30 seconds, and says nothing about the first', () => {
    const { gate, notes, calls } = make();
    gate.start(MAIN, { microphone: true, micDeviceId: null });
    vi.advanceTimersByTime(20_000);
    expect(gate.start(MAIN, { microphone: true, micDeviceId: 'x' })).toMatchObject({ granted: true, testId: 2 });
    expect(calls).toEqual(['open:true:null', 'destroy', 'open:true:x']);
    expect(gate.allowed(TEST_WINDOW)).toBe(false); // the old window
    expect(gate.allowed(TEST_WINDOW + 1)).toBe(true);
    vi.advanceTimersByTime(20_000);
    expect(gate.windowId()).toBe(TEST_WINDOW + 1);
    vi.advanceTimersByTime(10_000);
    expect(gate.windowId()).toBeNull();
    expect(notes).toEqual([{ running: false, testId: 2, reason: 'timeout' }]);
  });
});

describe('the audio test gate: ending', () => {
  it('on request destroys the window and says nothing', () => {
    const { gate, notes, calls } = make();
    gate.start(MAIN, { microphone: false, micDeviceId: null });
    gate.stop();
    expect(calls).toEqual(['open:false:null', 'destroy']);
    expect(gate.allowed(TEST_WINDOW)).toBe(false);
    vi.advanceTimersByTime(AUDIO_TEST_MS * 2);
    expect(notes).toEqual([]);
  });

  it('after 30 seconds, by a timer in main, destroys the window and says so', () => {
    const { gate, notes, calls } = make();
    gate.start(MAIN, { microphone: false, micDeviceId: null });
    vi.advanceTimersByTime(AUDIO_TEST_MS - 1);
    expect(gate.allowed(TEST_WINDOW)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(gate.allowed(TEST_WINDOW)).toBe(false);
    expect(calls).toEqual(['open:false:null', 'destroy']);
    expect(notes).toEqual([{ running: false, testId: 1, reason: 'timeout' }]);
  });

  it.each(['meeting', 'navigation', 'crashed', 'closed'] as const)(
    'when main says %s it destroys the window, tells the page once, and the timer goes with it',
    (reason) => {
      const { gate, notes, calls } = make();
      gate.start(MAIN, { microphone: false, micDeviceId: null });
      gate.end(reason);
      gate.end(reason);
      expect(calls).toEqual(['open:false:null', 'destroy']);
      expect(notes).toEqual([{ running: false, testId: 1, reason }]);
      vi.advanceTimersByTime(AUDIO_TEST_MS * 2);
      expect(notes).toHaveLength(1);
    },
  );

  it('ending with no test running does nothing and tells nobody', () => {
    const { gate, notes, calls } = make();
    gate.end('navigation');
    gate.stop();
    expect(notes).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('the audio test gate: reports', () => {
  it("passes on the test window's report to the main window, tagged with the test", () => {
    const { gate, notes } = make();
    gate.start(MAIN, { microphone: true, micDeviceId: null });
    expect(gate.report(TEST_WINDOW, report())).toBe(true);
    expect(notes).toEqual([{ running: true, testId: 1, ...report() }]);
  });

  it('drops a report from any other sender, and any report when no test runs', () => {
    const { gate, notes } = make();
    expect(gate.report(TEST_WINDOW, report())).toBe(false);
    gate.start(MAIN, { microphone: true, micDeviceId: null });
    for (const id of [MAIN, BAR, TEST_WINDOW + 1]) expect(gate.report(id, report())).toBe(false);
    expect(notes).toEqual([]);
  });

  it('drops reports that come faster than about ten a second, and lets one through after the gap', () => {
    const { gate, notes, state } = make();
    gate.start(MAIN, { microphone: true, micDeviceId: null });
    expect(gate.report(TEST_WINDOW, report({ mic: 1 }))).toBe(true);
    state.now += MIN_REPORT_GAP_MS - 1;
    expect(gate.report(TEST_WINDOW, report({ mic: 2 }))).toBe(false);
    state.now += 1;
    expect(gate.report(TEST_WINDOW, report({ mic: 3 }))).toBe(true);
    expect(notes.map((n) => (n.running ? n.mic : 'end'))).toEqual([1, 3]);
  });

  it('holds every report to the floor, whatever it carries: a flood of flag flips passes at most about eleven a second', () => {
    const { gate, state, notes } = make();
    gate.start(MAIN, { microphone: true, micDeviceId: null });
    for (let i = 0; i < 3000; i++) {
      gate.report(TEST_WINDOW, report({ micError: i % 2 === 0, pcError: i % 3 === 0 }));
      state.now += 1;
      vi.advanceTimersByTime(1);
    }
    const seconds = 3;
    expect(notes.length).toBeLessThanOrEqual(Math.ceil(seconds * (1000 / MIN_REPORT_GAP_MS)) + 1);
    expect(notes.length).toBeGreaterThan(1);
  });

  it('does not lose an error flag sent inside the floor: the latest dropped report is passed on when the floor allows', () => {
    const { gate, state, notes } = make();
    gate.start(MAIN, { microphone: true, micDeviceId: null });
    gate.report(TEST_WINDOW, report());
    state.now += 10;
    vi.advanceTimersByTime(10);
    expect(gate.report(TEST_WINDOW, report({ micError: true, mic: null }))).toBe(false);
    expect(notes).toHaveLength(1);
    state.now += MIN_REPORT_GAP_MS;
    vi.advanceTimersByTime(MIN_REPORT_GAP_MS);
    expect(notes).toHaveLength(2);
    expect(notes[1]).toMatchObject({ running: true, micError: true, mic: null });
  });

  it('does not lose a level sent inside the floor: a held report with the same flags but a new level is passed on', () => {
    const { gate, state, notes } = make();
    gate.start(MAIN, { microphone: true, micDeviceId: null });
    gate.report(TEST_WINDOW, report({ mic: 3, pc: 0 }));
    state.now += 10;
    vi.advanceTimersByTime(10);
    expect(gate.report(TEST_WINDOW, report({ mic: 0, pc: 0 }))).toBe(false);
    state.now += MIN_REPORT_GAP_MS;
    vi.advanceTimersByTime(MIN_REPORT_GAP_MS);
    expect(notes).toHaveLength(2);
    expect(notes[1]).toMatchObject({ running: true, mic: 0, pc: 0 });
  });

  it('passes nothing on after the test ended, not even a held report', () => {
    const { gate, state, notes } = make();
    gate.start(MAIN, { microphone: true, micDeviceId: null });
    gate.report(TEST_WINDOW, report());
    gate.report(TEST_WINDOW, report({ pcError: true, pc: null }));
    gate.stop();
    state.now += 1000;
    vi.advanceTimersByTime(1000);
    expect(notes).toHaveLength(1);
  });
  it('forgets the pace of one test when the next starts', () => {
    const { gate, state } = make();
    gate.start(MAIN, { microphone: true, micDeviceId: null });
    gate.report(TEST_WINDOW, report());
    gate.start(MAIN, { microphone: true, micDeviceId: null });
    state.now += 1;
    expect(gate.report(TEST_WINDOW + 1, report())).toBe(true);
  });
});
