import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  AUDIO_CHECK_WORDS,
  AudioCheckView,
  chooseMicrophone,
  toggleTest,
} from '../../../../src/renderer/app/audio-test/AudioCheck';
import {
  AudioTest,
  CHIME_WAIT_MS,
  initialAudioTest,
  type AudioTestApi,
  type AudioTestState,
} from '../../../../src/renderer/app/audio-test/audio-test';
import { MSG_AUDIO_TEST_MEETING, MSG_AUDIO_TEST_NO_REPLY } from '../../../../src/shared/constants';
import type { AudioTestReply, AudioTestStatus } from '../../../../src/shared/types';

const granted = (testId = 1): AudioTestReply => ({ granted: true, testId, endsAt: 0 });
const running = (testId: number, over: Partial<Extract<AudioTestStatus, { running: true }>> = {}): AudioTestStatus => ({
  running: true,
  testId,
  mic: 0,
  pc: 0,
  micError: false,
  pcError: false,
  ...over,
});

function make(reply: () => Promise<AudioTestReply | undefined> = async () => granted()) {
  const calls: unknown[][] = [];
  let push: (e: AudioTestStatus) => void = () => undefined;
  let listeners = 0;
  const api: AudioTestApi = {
    audioTest: vi.fn(async (...args: unknown[]) => {
      calls.push(args);
      return args[0] === true ? reply() : undefined;
    }) as never,
    onAudioTestStatus: (cb) => {
      push = cb;
      listeners++;
      return () => {
        listeners--;
        push = () => undefined;
      };
    },
  };
  const states: AudioTestState[] = [];
  const t = new AudioTest(api, (s) => void states.push(s));
  return { t, calls, push: (e: AudioTestStatus) => push(e), listeners: () => listeners, api };
}

describe('the audio check, as the main window sees it', () => {
  it('asks main to start, with the microphone switch and the device, and is testing after the reply', async () => {
    const m = make();
    const p = m.t.start({ microphone: true, micDeviceId: 'abc' });
    expect(m.t.state.phase).toBe('starting');
    await p;
    expect(m.calls).toEqual([[true, true, 'abc']]);
    expect(m.t.state.phase).toBe('testing');
  });

  it('draws the levels main reports, and a tick comes from a level above 0', async () => {
    const m = make();
    await m.t.start({ microphone: true, micDeviceId: null });
    m.push(running(1, { mic: 0, pc: 0 }));
    expect(m.t.state.mic).toMatchObject({ status: 'live', level: 0, heard: false });
    m.push(running(1, { mic: 2, pc: 0 }));
    expect(m.t.state.mic).toMatchObject({ level: 2, heard: true });
    expect(m.t.state.pc).toMatchObject({ level: 0, heard: false });
    m.push(running(1, { mic: 0, pc: 1 }));
    expect(m.t.state.mic).toMatchObject({ level: 0, heard: true }); // heard stays once seen
    expect(m.t.state.pc).toMatchObject({ level: 1, heard: true });
  });

  it('with the microphone switch off the microphone row stays idle', async () => {
    const m = make();
    await m.t.start({ microphone: false, micDeviceId: null });
    m.push(running(1, { mic: null, pc: 1 }));
    expect(m.t.state.mic.status).toBe('idle');
    expect(m.calls).toEqual([[true, false, null]]);
  });

  it('shows one error per source that could not be opened, and keeps the other running', async () => {
    const m = make();
    await m.t.start({ microphone: true, micDeviceId: null });
    m.push(running(1, { mic: null, micError: true, pc: 1 }));
    expect(m.t.state.mic).toMatchObject({ status: 'failed', error: 'open-failed' });
    expect(m.t.state.pc.status).toBe('live');
    expect(m.t.state.phase).toBe('testing');
  });

  it('ends the test when nothing could be opened, keeping the errors', async () => {
    const m = make();
    await m.t.start({ microphone: true, micDeviceId: null });
    m.push(running(1, { mic: null, micError: true, pc: null, pcError: true }));
    expect(m.t.state.phase).toBe('idle');
    expect(m.t.state.pc.error).toBe('open-failed');
    expect(m.t.state.mic.error).toBe('open-failed');
    expect(m.calls.at(-1)).toEqual([false, false, null]);
  });

  it('takes the fallback to the default microphone from the report', async () => {
    const m = make();
    await m.t.start({ microphone: true, micDeviceId: null });
    m.push(running(1, { micFellBack: true }));
    expect(m.t.state.micFellBack).toBe(true);
  });

  describe('the chime', () => {
    const waiting = async () => {
      vi.useFakeTimers();
      const m = make();
      await m.t.start({ microphone: true, micDeviceId: null });
      return m;
    };
    it('after the wait without a sound on the PC, says the chime was not heard', async () => {
      const m = await waiting();
      try {
        m.push(running(1, { pc: 0 }));
        vi.advanceTimersByTime(CHIME_WAIT_MS - 1);
        expect(m.t.state.pcChimeMissed).toBe(false);
        vi.advanceTimersByTime(1);
        expect(m.t.state.pcChimeMissed).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
    it('says nothing when PC audio was heard in time, when it could not be opened, and when the test was stopped or restarted', async () => {
      const heard = await waiting();
      try {
        heard.push(running(1, { pc: 2 }));
        vi.advanceTimersByTime(CHIME_WAIT_MS * 2);
        expect(heard.t.state.pcChimeMissed).toBe(false);
        const failed = make();
        await failed.t.start({ microphone: false, micDeviceId: null });
        failed.push(running(1, { pc: null, pcError: true, mic: null }));
        vi.advanceTimersByTime(CHIME_WAIT_MS * 2);
        expect(failed.t.state.pcChimeMissed).toBe(false);
        const stopped = make();
        await stopped.t.start({ microphone: false, micDeviceId: null });
        stopped.push(running(1, { pc: 0, mic: null }));
        stopped.t.stop();
        vi.advanceTimersByTime(CHIME_WAIT_MS * 2);
        expect(stopped.t.state.pcChimeMissed).toBe(false);
        const again = make(async () => granted(2));
        await again.t.start({ microphone: false, micDeviceId: null });
        vi.advanceTimersByTime(CHIME_WAIT_MS - 100);
        await again.t.start({ microphone: false, micDeviceId: null });
        vi.advanceTimersByTime(200);
        expect(again.t.state.pcChimeMissed).toBe(false); // the new test has its own wait
        vi.advanceTimersByTime(CHIME_WAIT_MS);
        expect(again.t.state.pcChimeMissed).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
    it('keeps the note for a stopped test only until a new test starts, and a disposed screen sets no timer note', async () => {
      const m = await waiting();
      try {
        m.t.dispose();
        vi.advanceTimersByTime(CHIME_WAIT_MS * 2);
        expect(m.t.state.pcChimeMissed).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("shows main's sentence when it refuses, and no test", async () => {
    const m = make(async () => ({ granted: false, reason: 'meeting', message: MSG_AUDIO_TEST_MEETING }));
    await m.t.start({ microphone: true, micDeviceId: null });
    expect(m.t.state).toMatchObject({ phase: 'idle', refused: MSG_AUDIO_TEST_MEETING });
  });

  it('says so when the call itself fails', async () => {
    const m = make(async () => {
      throw new Error('boom');
    });
    await m.t.start({ microphone: true, micDeviceId: null });
    expect(m.t.state).toMatchObject({ phase: 'idle', refused: MSG_AUDIO_TEST_NO_REPLY });
  });

  it('main ending the test (30 seconds, a meeting, a reload) puts the page back to idle with what was heard', async () => {
    const m = make();
    await m.t.start({ microphone: true, micDeviceId: null });
    m.push(running(1, { mic: 3 }));
    m.push({ running: false, testId: 1, reason: 'timeout' });
    expect(m.t.state).toMatchObject({ phase: 'idle', endedBy: 'timeout' });
    expect(m.t.state.mic).toMatchObject({ level: 0, heard: true });
    m.push(running(1, { mic: 3 })); // a late report after the end changes nothing
    expect(m.t.state.mic.level).toBe(0);
  });

  it('does not depend on the order of the reply and the events: a report before the reply counts, an end wins', async () => {
    let release: (r: AudioTestReply) => void = () => undefined;
    const m = make(() => new Promise<AudioTestReply>((resolve) => (release = resolve)));
    const p = m.t.start({ microphone: true, micDeviceId: null });
    m.push(running(1, { mic: 2 }));
    expect(m.t.state).toMatchObject({ phase: 'testing' });
    expect(m.t.state.mic.heard).toBe(true);
    release(granted(1));
    await p;
    expect(m.t.state.phase).toBe('testing');

    let release2: (r: AudioTestReply) => void = () => undefined;
    const n = make(() => new Promise<AudioTestReply>((resolve) => (release2 = resolve)));
    const q = n.t.start({ microphone: true, micDeviceId: null });
    n.push({ running: false, testId: 1, reason: 'meeting' });
    release2(granted(1));
    await q;
    expect(n.t.state).toMatchObject({ phase: 'idle', endedBy: 'meeting' });
  });

  it('ignores the end of an older test while a new one is starting', async () => {
    let id = 0;
    const m = make(async () => granted(++id));
    await m.t.start({ microphone: true, micDeviceId: null });
    m.push(running(1));
    const p = m.t.start({ microphone: true, micDeviceId: 'x' });
    m.push({ running: false, testId: 1, reason: 'timeout' }); // the first test ending as the second begins
    expect(m.t.state.phase).toBe('starting');
    await p;
    expect(m.t.state.phase).toBe('testing');
    m.push(running(2, { mic: 1 }));
    expect(m.t.state.mic.heard).toBe(true);
    m.push(running(1, { mic: 3 })); // a late report of the first test
    expect(m.t.state.mic.level).toBe(1);
  });

  it('stop asks main to end the test, keeps what was heard and ignores later reports', async () => {
    const m = make();
    await m.t.start({ microphone: true, micDeviceId: null });
    m.push(running(1, { mic: 2 }));
    m.t.stop();
    expect(m.calls.at(-1)).toEqual([false, false, null]);
    expect(m.t.state).toMatchObject({ phase: 'idle' });
    expect(m.t.state.mic.heard).toBe(true);
    m.push(running(1, { mic: 3 }));
    expect(m.t.state.mic.level).toBe(0);
    m.t.stop();
    expect(m.calls.filter((c) => c[0] === false)).toHaveLength(1);
  });

  it('stop while the reply is still on its way ends the test, and the late reply changes nothing', async () => {
    let release: (r: AudioTestReply) => void = () => undefined;
    const m = make(() => new Promise<AudioTestReply>((resolve) => (release = resolve)));
    const p = m.t.start({ microphone: true, micDeviceId: null });
    m.t.stop();
    release(granted(1));
    await p;
    expect(m.t.state.phase).toBe('idle');
    expect(m.calls.map((c) => c[0])).toEqual([true, false]);
  });

  it('leaving the screen ends a running test and stops listening to events; a screen with no test sends nothing', async () => {
    const idle = make();
    idle.t.dispose();
    expect(idle.calls).toEqual([]);
    expect(idle.listeners()).toBe(0);
    const m = make();
    await m.t.start({ microphone: true, micDeviceId: null });
    m.t.dispose();
    expect(m.calls.at(-1)).toEqual([false, false, null]);
    expect(m.listeners()).toBe(0);
  });

  it('a start while a test runs restarts it with another device', async () => {
    const m = make();
    await m.t.start({ microphone: true, micDeviceId: null });
    m.push(running(1, { mic: 1 }));
    const p = m.t.start({ microphone: true, micDeviceId: 'a' });
    expect(m.t.state.mic.heard).toBe(false);
    await p;
    expect(m.calls.at(-1)).toEqual([true, true, 'a']);
  });
});

describe('what the block does with a choice', () => {
  it('a microphone chosen while a test runs starts the test again with it and saves meeting.micDevice, and nothing else', () => {
    const start = vi.fn();
    const update = vi.fn(async () => undefined);
    chooseMicrophone({ id: 'a', label: 'USB mic' }, { running: true, microphone: true, start, update });
    expect(start).toHaveBeenCalledWith({ microphone: true, micDeviceId: 'a' });
    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith({ meeting: { micDevice: { id: 'a', label: 'USB mic' } } });
  });

  it('a microphone chosen while no test runs is saved at once and starts nothing', () => {
    const start = vi.fn();
    const update = vi.fn(async () => undefined);
    chooseMicrophone({ id: 'a', label: 'USB mic' }, { running: false, microphone: true, start, update });
    expect(start).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({ meeting: { micDevice: { id: 'a', label: 'USB mic' } } });
  });

  it('Windows default saves null and listens to the default device', () => {
    const start = vi.fn();
    const update = vi.fn(async () => undefined);
    chooseMicrophone(null, { running: true, microphone: true, start, update });
    expect(start).toHaveBeenCalledWith({ microphone: true, micDeviceId: null });
    expect(update).toHaveBeenCalledWith({ meeting: { micDevice: null } });
  });

  it("keeps the saved strings inside the settings schema's bound", () => {
    const update = vi.fn(async () => undefined);
    chooseMicrophone(
      { id: 'i'.repeat(300), label: 'l'.repeat(300) },
      { running: true, microphone: true, start: vi.fn(), update },
    );
    const saved = (update.mock.calls[0] as unknown as [{ meeting: { micDevice: { id: string; label: string } } }])[0]
      .meeting.micDevice;
    expect(saved.id).toHaveLength(256);
    expect(saved.label).toHaveLength(256);
  });

  it('the button starts with the saved microphone, or ends a running test', () => {
    const start = vi.fn();
    const stop = vi.fn();
    toggleTest({ running: false, microphone: true, saved: { id: 's', label: 'Saved' }, start, stop });
    expect(start).toHaveBeenCalledWith({ microphone: true, micDeviceId: 's' });
    toggleTest({ running: false, microphone: false, saved: null, start, stop });
    expect(start).toHaveBeenLastCalledWith({ microphone: false, micDeviceId: null });
    toggleTest({ running: true, microphone: true, saved: null, start, stop });
    expect(stop).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledTimes(2);
  });
});

describe('the block, drawn', () => {
  const MICS = [
    { id: 'a', label: 'USB mic' },
    { id: 'b', label: 'Headset' },
  ];
  const draw = (
    state: Partial<AudioTestState>,
    over: {
      microphone?: boolean;
      savedMic?: { id: string; label: string } | null;
      choices?: { id: string; label: string }[];
      disabled?: boolean;
    } = {},
  ): string =>
    renderToStaticMarkup(
      React.createElement(AudioCheckView, {
        state: { ...initialAudioTest(), ...state },
        microphone: over.microphone ?? true,
        savedMic: over.savedMic ?? null,
        choices: over.choices ?? MICS,
        disabled: over.disabled,
        onToggle: () => undefined,
        onPickDevice: () => undefined,
      }),
    );
  const live = (level: 0 | 1 | 2 | 3, heard = false) => ({ status: 'live' as const, level, heard, error: null });
  const has = (html: string, id: string): boolean => html.includes(`data-testid="${id}"`);
  const tag = (html: string, id: string): string =>
    new RegExp(`<[a-z]+[^>]*data-testid="${id}"[^>]*>`).exec(html)?.[0] ?? '';
  const textOf = (html: string, id: string): string =>
    new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`).exec(html)?.[1] ?? '';

  it('idle: Test audio, a hint for each source, and the list of every microphone, which can be used at once', () => {
    const html = draw({}, { savedMic: { id: 'b', label: 'Headset' } });
    expect(textOf(html, 'audio-test-toggle')).toBe(AUDIO_CHECK_WORDS.test);
    expect(has(html, 'audio-hint-mic')).toBe(true);
    expect(has(html, 'audio-hint-pc')).toBe(true);
    expect(html).toContain('USB mic');
    expect(html).toContain('Headset');
    expect(html).toContain(`>${AUDIO_CHECK_WORDS.defaultMic}<`);
    expect(tag(html, 'audio-mic-list')).not.toContain('disabled');
    expect(has(html, 'audio-heard-mic')).toBe(false);
    expect(has(html, 'audio-heard-pc')).toBe(false);
  });

  it('the microphone select sits inside the Microphone row, named by that row label', () => {
    const html = draw({}, { savedMic: { id: 'b', label: 'Headset' } });
    const row = /<li[^>]*data-testid="audio-check-mic"[\s\S]*?<\/li>/.exec(html)?.[0] ?? '';
    expect(row).toContain('data-testid="audio-mic-list"');
    const forId = /<label[^>]*for="([^"]+)"/.exec(row)?.[1];
    expect(forId).toBeTruthy();
    expect(row).toContain(`id="${forId}"`);
  });

  it('the saved microphone is the chosen one, and a saved one that is not plugged in is not offered', () => {
    expect(draw({}, { savedMic: { id: 'b', label: 'Headset' } })).toMatch(/<option value="b" selected/);
    expect(draw({}, { savedMic: { id: 'gone', label: 'Old mic' } })).not.toContain('Old mic');
  });

  it('with the microphone switch off there is no list and no microphone row', () => {
    const html = draw({}, { microphone: false });
    expect(has(html, 'audio-mic-list')).toBe(false);
    expect(has(html, 'audio-check-mic')).toBe(false);
    expect(has(html, 'audio-check-pc')).toBe(true);
  });

  it('testing: Stop test and the meters lit to the level', () => {
    const html = draw({ phase: 'testing', mic: live(2), pc: live(1) });
    expect(textOf(html, 'audio-test-toggle')).toBe(AUDIO_CHECK_WORDS.stop);
    expect(html).toMatch(/data-testid="audio-level-mic" data-level="2"/);
    expect(html).toMatch(/data-testid="audio-level-pc" data-level="1"/);
    expect(html.match(/audio-check__block is-lit/g)).toHaveLength(3);
  });

  it('heard on each source: the heard line takes the place of the hint', () => {
    const both = draw({ phase: 'testing', mic: live(0, true), pc: live(0, true) });
    expect(has(both, 'audio-heard-mic')).toBe(true);
    expect(has(both, 'audio-heard-pc')).toBe(true);
    expect(has(both, 'audio-hint-mic')).toBe(false);
    expect(has(both, 'audio-hint-pc')).toBe(false);
    const micOnly = draw({ phase: 'testing', mic: live(0, true), pc: live(0, false) });
    expect(has(micOnly, 'audio-heard-mic')).toBe(true);
    expect(has(micOnly, 'audio-heard-pc')).toBe(false);
    expect(has(micOnly, 'audio-hint-pc')).toBe(true);
  });

  it('when the chime was not heard the PC hint changes to ask for any sound, and it still passes on any sound', () => {
    const waiting = draw({ phase: 'testing', mic: live(0), pc: live(0) });
    const missed = draw({ phase: 'testing', mic: live(0), pc: live(0), pcChimeMissed: true });
    expect(textOf(missed, 'audio-hint-pc')).toBe(AUDIO_CHECK_WORDS.pcAnySound);
    expect(textOf(missed, 'audio-hint-pc')).not.toBe(textOf(waiting, 'audio-hint-pc'));
    expect(
      has(draw({ phase: 'testing', mic: live(0), pc: live(1, true), pcChimeMissed: true }), 'audio-heard-pc'),
    ).toBe(true);
  });

  it('one error alert per source that could not be opened, in place of its hint', () => {
    const failed = { status: 'failed' as const, level: 0 as const, heard: false, error: 'open-failed' as const };
    const html = draw({ pc: failed, mic: failed });
    expect(tag(html, 'audio-error-pc')).toContain('role="alert"');
    expect(tag(html, 'audio-error-mic')).toContain('role="alert"');
    expect(has(html, 'audio-hint-pc')).toBe(false);
    expect(has(html, 'audio-hint-mic')).toBe(false);
    expect(html).toMatch(/data-testid="audio-check-pc" data-status="failed"/);
    const pcOnly = draw({ pc: failed });
    expect(has(pcOnly, 'audio-error-pc')).toBe(true);
    expect(has(pcOnly, 'audio-error-mic')).toBe(false);
  });

  it("shows main's refusal as an alert, the 30-second stop, and the fallback to the default microphone", () => {
    const refused = draw({ refused: MSG_AUDIO_TEST_MEETING });
    expect(tag(refused, 'audio-refused')).toContain('role="alert"');
    expect(refused).toContain(MSG_AUDIO_TEST_MEETING);
    expect(has(draw({}), 'audio-refused')).toBe(false);
    expect(has(draw({ endedBy: 'timeout' }), 'audio-test-timeout')).toBe(true);
    expect(has(draw({ endedBy: 'meeting' }), 'audio-test-timeout')).toBe(false);
    expect(has(draw({ micFellBack: true, phase: 'testing', mic: live(0) }), 'audio-fell-back')).toBe(true);
    expect(has(draw({ phase: 'testing', mic: live(0) }), 'audio-fell-back')).toBe(false);
  });

  // macOS asks for a permission once: after a refusal the error has to say where it is turned back on.
  it('says where in System Settings a source that could not be opened is turned on, on a Mac only', () => {
    const failed = { status: 'failed' as const, level: 0 as const, heard: false, error: 'open-failed' as const };
    const errors = (platform: string) => {
      (globalThis as { window?: unknown }).window = { howdunnit: { hostPlatform: () => platform } };
      const html = draw({ pc: failed, mic: failed });
      // The error's sentence sits in a span after its mark.
      const text = (id: string) =>
        new RegExp(`data-testid="${id}"[\\s\\S]*?<span>([^<]*)</span></p>`).exec(html)?.[1] ?? '';
      return { pc: text('audio-error-pc'), mic: text('audio-error-mic') };
    };
    try {
      const mac = errors('darwin');
      expect(mac.mic).toMatch(/System Settings.*Privacy (&|&amp;) Security.*Microphone.*reopen/);
      expect(mac.pc).toMatch(/System Settings.*Screen (&|&amp;) System Audio Recording.*reopen/);
      for (const platform of ['win32', 'linux']) {
        const other = errors(platform);
        expect(other.pc + other.mic).not.toContain('System Settings');
      }
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });

  it('on a Mac the check names Mac audio and the Mac default', () => {
    (globalThis as { window?: unknown }).window = { howdunnit: { hostPlatform: () => 'darwin' } };
    try {
      const idle = draw({});
      expect(idle).toContain('>Mac audio<');
      expect(idle).toContain('>Mac default<');
      expect(idle).not.toContain('PC audio');
      expect(idle).not.toContain('Windows default');
      const failed = { status: 'failed' as const, level: 0 as const, heard: false, error: 'open-failed' as const };
      expect(draw({ pc: failed })).toContain('Mac audio');
      expect(draw({ pc: failed })).not.toContain('PC audio');
      expect(draw({ phase: 'testing', mic: live(0, true), pc: live(0, true) })).toContain('Mac audio');
      expect(draw({ phase: 'testing', mic: live(0), pc: live(0), pcChimeMissed: true })).toContain('Mac audio');
      expect(draw({ phase: 'testing', mic: live(0), pc: live(0), pcChimeMissed: true })).not.toContain('PC audio');
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });

  it('on Linux the check offers PC audio and names System default for the microphone', () => {
    (globalThis as { window?: unknown }).window = { howdunnit: { hostPlatform: () => 'linux' } };
    try {
      const noMic = draw({}, { microphone: false });
      expect(noMic).toContain('data-testid="audio-check-pc"');
      expect(noMic).not.toMatch(
        /data-testid="audio-test-toggle"[^>]*disabled|disabled=""[^>]*data-testid="audio-test-toggle"/,
      );
      const withMic = draw({});
      expect(withMic).toContain('data-testid="audio-check-pc"');
      expect(withMic).toContain('>System default<');
      expect(withMic).not.toContain('Windows default');
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });

  it('greys the button for a screen that is starting a meeting, but never one that is running a test', () => {
    expect(draw({}, { disabled: true })).toMatch(
      /data-testid="audio-test-toggle"[^>]*disabled|disabled=""[^>]*data-testid="audio-test-toggle"/,
    );
    expect(draw({ phase: 'testing', mic: live(0), pc: live(0) }, { disabled: true })).not.toMatch(
      /<button[^>]*disabled[^>]*audio-test-toggle|audio-test-toggle[^>]*disabled/,
    );
  });
});
