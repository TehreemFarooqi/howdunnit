import { describe, expect, it, vi } from 'vitest';
import { type MeetingDeps } from '../../../../src/main/services/meeting/meeting';
import type { SttSession } from '../../../../src/main/services/stt/provider';
import { OVERLAY, NO_MIC, frame, setup, goneForGood } from '../../../helpers/meeting-service';
import { MSG_NOT_STARTED, MSG_SPEECH_DISCONNECTED } from '../../../../src/main/services/meeting/meeting-agreement';

describe('races between start, stop and close', () => {
  it('a step that throws is logged by its own name, and by nothing that came with the error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const s = setup({
      setPassive: () => {
        throw new Error('C:\\Users\\someone\\project');
      },
    });
    await s.svc.start(OVERLAY); // setPassive(true) fails the start; the end's setPassive(false) fails too
    const lines = warn.mock.calls.map((c) => c.map(String).join(' '));
    expect(lines).toContain('[meeting] set-passive failed');
    expect(lines.join('\n')).not.toMatch(/Users|project/);
    warn.mockRestore();
  });

  it('a close that arrives while the socket is still opening ends the start, closes the session and grants nothing', async () => {
    const late = { sendAudio: vi.fn(() => true), close: vi.fn() };
    const s = setup({}, async (h) => {
      h.onClose('error');
      return late;
    });
    const r = await s.svc.start(OVERLAY);
    expect(r).toMatchObject({ ok: false });
    expect(late.close).toHaveBeenCalledOnce();
    expect(s.svc.status().state).not.toBe('listening');
    expect(s.svc.isCaptureAllowed(OVERLAY)).toBe(false);
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(false);
  });

  it('a new meeting starts with an empty tail after Stop and after a close', async () => {
    const s = setup();
    await s.svc.start(OVERLAY);
    s.handlers().onTurn({ kind: 'end', turnIndex: 0, text: 'something said before' });
    s.svc.stop();
    await s.svc.start(OVERLAY);
    expect(s.svc.askInput()).toBeNull();
    s.handlers().onTurn({ kind: 'end', turnIndex: 0, text: 'something said again' });
    goneForGood(s.handlers());
    await s.svc.start(OVERLAY);
    expect(s.svc.askInput()).toBeNull();
  });

  it('while the speech service connects there is no audio and no capture grant', async () => {
    let finish!: (s: SttSession) => void;
    const s = setup({}, () => new Promise<SttSession>((r) => (finish = r)));
    const first = s.svc.start(OVERLAY);
    expect(s.svc.isCaptureAllowed(OVERLAY)).toBe(false);
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(false);
    finish(s.session);
    await first;
  });

  it('a first open that rejects late does not end the second meeting', async () => {
    let calls = 0;
    let failFirst!: (e: Error) => void;
    const s = setup({}, () => {
      if (++calls === 1) return new Promise<SttSession>((_, rej) => (failFirst = rej));
      const session2 = { sendAudio: vi.fn(() => true), close: vi.fn() };
      return Promise.resolve(session2);
    });
    const first = s.svc.start(OVERLAY);
    await vi.waitFor(() => expect(s.open).toHaveBeenCalledTimes(1));
    s.svc.stop();
    expect(await s.svc.start(OVERLAY)).toMatchObject({ ok: true });
    failFirst(new Error('late'));
    expect(await first).toEqual({ ok: false, message: 'The meeting was stopped before it started.' });
    expect(s.svc.status()).toEqual({
      state: 'listening',
      microphone: false,
      meetingId: expect.any(Number),
      projectId: expect.any(String),
      autoAnswer: false,
      ...NO_MIC,
    });
    expect(s.svc.isCaptureAllowed(OVERLAY)).toBe(true);
  });

  it('a hotkey press from before a meeting ended is not used by the next meeting', async () => {
    const s = setup();
    s.svc.noteHotkey();
    s.tick(100);
    await s.svc.start(OVERLAY);
    s.svc.stop();
    await s.svc.start(OVERLAY);
    const timing = s.svc.beginAsk();
    s.tick(500);
    timing.firstToken();
    expect(s.deps.recordLatency).toHaveBeenCalledExactlyOnceWith(500, 'manual');
  });

  it('if the overlay changes while the socket opens, the session is closed and nothing is granted', async () => {
    let id = OVERLAY;
    const late = { sendAudio: vi.fn(() => true), close: vi.fn() };
    const s = setup({ overlayId: () => id }, async () => ((id = OVERLAY + 1), late));
    expect(await s.svc.start(OVERLAY)).toMatchObject({ ok: false });
    expect(late.close).toHaveBeenCalledOnce();
    expect(s.svc.status().state).not.toBe('listening');
  });

  it('if the overlay is replaced mid-meeting, neither the old nor the new window gets audio or the grant', async () => {
    let id = OVERLAY;
    const s = setup({ overlayId: () => id });
    await s.svc.start(OVERLAY);
    id = OVERLAY + 1;
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(false);
    expect(s.svc.acceptAudio(OVERLAY + 1, frame(), 'others')).toBe(false);
    expect(s.svc.isCaptureAllowed(OVERLAY)).toBe(false);
    expect(s.svc.isCaptureAllowed(OVERLAY + 1)).toBe(false);
    expect(s.session.sendAudio).not.toHaveBeenCalled();
  });

  it('stop while connecting, then the open rejects: the stopped result, not the open-failed one', async () => {
    let fail!: (e: Error) => void;
    const s = setup({}, () => new Promise<SttSession>((_, rej) => (fail = rej)));
    const first = s.svc.start(OVERLAY);
    await vi.waitFor(() => expect(s.open).toHaveBeenCalled());
    s.svc.stop();
    fail(new Error('x'));
    expect(await first).toEqual({ ok: false, message: 'The meeting was stopped before it started.' });
  });

  it.each([
    ['a string', () => 'abcd'],
    ['1 MB', () => new ArrayBuffer(1_000_000)],
    ['3 bytes', () => new ArrayBuffer(3)],
    ['an odd length', () => new ArrayBuffer(2561)],
    ['empty', () => new ArrayBuffer(0)],
    ['a SharedArrayBuffer', () => new SharedArrayBuffer(2560)],
    ['a typed-array view', () => new Int16Array(1280)],
  ])('refuses %s as a frame before it reaches the session', async (_n, make) => {
    const s = setup();
    await s.svc.start(OVERLAY);
    expect(s.svc.acceptAudio(OVERLAY, make() as unknown as ArrayBuffer, 'others')).toBe(false);
    expect(s.session.sendAudio).not.toHaveBeenCalled();
  });

  it('teardown completes when a dependency throws', async () => {
    let boom = false;
    const s = setup({
      setPassive: (on) => {
        s.passive.push(on);
        if (boom) throw new Error('window gone');
      },
    });
    await s.svc.start(OVERLAY);
    boom = true;
    expect(() => s.svc.stop()).not.toThrow();
    boom = false;
    expect(s.svc.status()).toEqual({ state: 'idle' });
    expect(s.active.at(-1)).toBe(false);
    expect(s.session.close).toHaveBeenCalledOnce();
    expect(await s.svc.start(OVERLAY)).toMatchObject({ ok: true });
  });

  const CLOSED = MSG_SPEECH_DISCONNECTED;

  it('a close during starting reports the disconnect, not a stop, in the result and the emitted status', async () => {
    const late = { sendAudio: vi.fn(() => true), close: vi.fn() };
    const a = setup({}, async (h) => {
      h.onClose('error');
      return late;
    });
    const r = await a.svc.start(OVERLAY);
    expect(r).toEqual({ ok: false, message: CLOSED });
    expect(a.states).toContainEqual({ state: 'error', message: CLOSED });
    const b = setup({}, async (h) => {
      h.onClose('closed');
      throw new Error('x');
    });
    expect(await b.svc.start(OVERLAY)).toEqual({ ok: false, message: CLOSED });
    expect(b.states).toContainEqual({ state: 'error', message: CLOSED });
  });

  it.each(['setPassive', 'setMeetingActive', 'emitState'] as const)(
    'a throwing %s while starting ends in error with nothing left on',
    async (name) => {
      let boom = true;
      const s = setup({
        [name]: (...a: unknown[]) => {
          if (boom && a[0] !== false) throw new Error('window gone');
        },
      } as Partial<MeetingDeps>);
      const r = await s.svc.start(OVERLAY);
      expect(r).toMatchObject({ ok: false });
      expect(s.svc.status().state).toBe('error');
      expect(s.svc.isCaptureAllowed(OVERLAY)).toBe(false);
      expect(s.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(false);
      if (s.open.mock.calls.length > 0) expect(s.session.close).toHaveBeenCalledOnce();
      boom = false;
      expect(await s.svc.start(OVERLAY)).toMatchObject({ ok: true });
    },
  );
});

describe('onEnded (an answer in flight must not outlive the meeting)', () => {
  it('runs once for every way a meeting ends, after the session is closed', async () => {
    const order: string[] = [];
    const s = setup({ onEnded: () => order.push('ended') });
    s.session.close.mockImplementation(() => void order.push('closed'));
    await s.svc.start(OVERLAY);
    s.svc.stop();
    expect(order).toEqual(['closed', 'ended']);
    await s.svc.start(OVERLAY);
    goneForGood(s.handlers(), 'closed');
    expect(order).toEqual(['closed', 'ended', 'closed', 'ended']);
  });

  it('a hook that throws does not stop the rest of the teardown', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const s = setup({
      onEnded: () => {
        throw new Error('boom');
      },
    });
    await s.svc.start(OVERLAY);
    s.svc.stop();
    expect(s.active).toEqual([true, false]);
    expect(s.states.at(-1)).toEqual({ state: 'idle' });
  });
});

describe('an ended meeting is not ended twice', () => {
  const NO_KEY = 'Add a Deepgram key first.';

  it('after an end with a reason, stop calls no hook and the status keeps its message', async () => {
    const ends: unknown[] = [];
    const ended = vi.fn();
    let key = false;
    const s = setup({ hasKey: () => key, onEnd: (e) => ends.push(e), onEnded: ended });
    await s.svc.start(OVERLAY);
    expect(ends).toEqual([{ message: NO_KEY }]);
    const statesBefore = s.states.length;
    s.svc.stop(); // what the bar going away does after the end asked the bar to close
    expect(ends).toHaveLength(1);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(s.states).toHaveLength(statesBefore);
    expect(s.svc.status()).toEqual({ state: 'error', message: NO_KEY });
    // A new start from the error state still works.
    key = true;
    expect(await s.svc.start(OVERLAY)).toMatchObject({ ok: true });
    expect(s.svc.status().state).toBe('listening');
    s.svc.stop();
    expect(ends).toEqual([{ message: NO_KEY }, { message: null }]);
  });

  it('a start abandoned because the bar changed under it ends with the not-started reason, not as a plain end', async () => {
    const ends: unknown[] = [];
    let bar = OVERLAY;
    const s = setup({ overlayId: () => bar, onEnd: (e) => ends.push(e) }, async () => {
      bar = 99; // the bar was replaced while the speech sessions opened
      return { sendAudio: vi.fn(() => true), close: vi.fn() };
    });
    const r = await s.svc.start(OVERLAY);
    expect(r.ok).toBe(false);
    expect(ends).toEqual([{ message: MSG_NOT_STARTED }]);
    expect(s.svc.status()).toEqual({ state: 'error', message: MSG_NOT_STARTED });
  });

  it('a stop pressed by the user in the middle of a start stays a plain end with no reason', async () => {
    const ends: unknown[] = [];
    const s = setup({ onEnd: (e) => ends.push(e) }, async () => {
      s.svc.stop();
      return { sendAudio: vi.fn(() => true), close: vi.fn() };
    });
    await s.svc.start(OVERLAY);
    expect(ends).toEqual([{ message: null }]);
  });
});
