import { describe, expect, it, vi } from 'vitest';
import { HOTKEY_WINDOW_MS, RECENT_TURNS_SHOWN } from '../../../../src/main/services/meeting/meeting';
import type { SttSession } from '../../../../src/main/services/stt/provider';
import {
  createAgreementStore,
  MSG_NOT_STARTED,
  MSG_SPEECH_DISCONNECTED,
} from '../../../../src/main/services/meeting/meeting-agreement';
import { OVERLAY, NO_MIC, frame, note, setup, goneForGood } from '../../../helpers/meeting-service';
import { MSG_AGREE_RUNNING } from '../../../../src/shared/constants';

describe('start', () => {
  it('a speech provider that throws is a failed start with nothing left locked (MSG_OPEN_FAILED)', async () => {
    const s = setup({
      sttProvider: () => {
        throw new Error('no provider');
      },
    });
    const r = await s.svc.start(OVERLAY);
    expect(r).toEqual({
      ok: false,
      message: 'Could not reach the speech service. Check your Deepgram key and connection.',
    });
    expect(s.svc.status().state).toBe('error');
    expect(s.active).toEqual([true, false]);
    expect(s.passive).toEqual([false]);
  });

  it('takes the microphone from the note: the sessions and the result follow it, whatever the setting says later', async () => {
    const s = setup({ takeAgreement: () => note({ microphone: true }) });
    const r = await s.svc.start(OVERLAY);
    expect(s.open).toHaveBeenCalledTimes(2);
    expect(r).toEqual({ ok: true, source: 'loopback', microphone: true, meetingId: expect.any(Number) });
    s.svc.stop();
  });

  it('reports whether automatic answers are on now (the setting, a live switch) while starting and listening, not after', async () => {
    let on = true;
    const yes = setup({ takeAgreement: () => note({ autoAnswer: false, destination: 'a' }), autoAnswer: () => on });
    await yes.svc.start(OVERLAY);
    expect(yes.states.map((x) => [x.state, x.autoAnswer])).toEqual([
      ['starting', true],
      ['listening', true],
    ]);
    on = false;
    expect(yes.svc.status().autoAnswer).toBe(false);
    yes.svc.stop();
    expect(yes.svc.status()).toEqual({ state: 'idle' });
  });

  it('with no note the meeting ends at once with the not-started reason and nothing opens', async () => {
    const ends: unknown[] = [];
    const reason = MSG_NOT_STARTED;
    const s = setup({ takeAgreement: () => null, onEnd: (e) => ends.push(e) });
    expect(await s.svc.start(OVERLAY)).toEqual({ ok: false, message: reason });
    expect(s.svc.status()).toEqual({ state: 'error', message: reason });
    expect(s.open).not.toHaveBeenCalled();
    expect(s.active).toEqual([false]);
    expect(s.svc.isCaptureAllowed(OVERLAY)).toBe(false);
    expect(ends).toEqual([{ message: reason }]);
  });

  it("a start whose active project is not the note's project ends with the not-started reason and nothing opens", async () => {
    const ends: unknown[] = [];
    const reason = MSG_NOT_STARTED;
    const s = setup({ activeProject: () => 'p2', onEnd: (e) => ends.push(e) });
    expect(await s.svc.start(OVERLAY)).toEqual({ ok: false, message: reason });
    expect(s.svc.status()).toEqual({ state: 'error', message: reason });
    expect(s.open).not.toHaveBeenCalled();
    expect(ends).toEqual([{ message: reason }]);
    const none = setup({ activeProject: () => null });
    expect(await none.svc.start(OVERLAY)).toMatchObject({ ok: false });
    const same = setup({ activeProject: () => 'p1' });
    expect(await same.svc.start(OVERLAY)).toMatchObject({ ok: true });
  });

  it('a stale note is no note: the store gives none after 30 seconds and the start ends the same way', async () => {
    let t = 0;
    const store = createAgreementStore(() => t);
    store.grant(note());
    t = 30_001;
    const s = setup({ takeAgreement: () => store.take() });
    expect(await s.svc.start(OVERLAY)).toMatchObject({ ok: false });
    expect(s.open).not.toHaveBeenCalled();
  });

  it('one note starts one meeting: a second start after the first ends finds none', async () => {
    const store = createAgreementStore(() => 0);
    store.grant(note());
    const s = setup({ takeAgreement: () => store.take() });
    expect(await s.svc.start(OVERLAY)).toMatchObject({ ok: true });
    s.svc.stop();
    expect(await s.svc.start(OVERLAY)).toMatchObject({ ok: false });
    expect(s.open).toHaveBeenCalledOnce();
  });

  it('a start refused because a meeting is running does not use up the note', async () => {
    const store = createAgreementStore(() => 0);
    store.grant(note());
    const s = setup({ takeAgreement: () => store.take() });
    await s.svc.start(OVERLAY);
    store.grant(note());
    expect(await s.svc.start(OVERLAY)).toEqual({ ok: false, message: MSG_AGREE_RUNNING });
    expect(store.take()).not.toBeNull();
  });

  it('a note that throws counts as none', async () => {
    const s = setup({
      takeAgreement: () => {
        throw new Error('store failed');
      },
    });
    expect(await s.svc.start(OVERLAY)).toMatchObject({ ok: false });
    expect(s.svc.status().state).toBe('error');
    expect(s.open).not.toHaveBeenCalled();
  });

  it('goes starting then listening, makes the overlay passive and returns the capture source', async () => {
    const s = setup();
    const r = await s.svc.start(OVERLAY);
    expect(r).toEqual({ ok: true, source: 'loopback', microphone: false, meetingId: expect.any(Number) });
    expect(s.states.map((x) => x.state)).toEqual(['starting', 'listening']);
    expect(s.passive).toEqual([true]);
    expect(s.svc.status()).toEqual({
      state: 'listening',
      microphone: false,
      meetingId: expect.any(Number),
      projectId: expect.any(String),
      autoAnswer: false,
      ...NO_MIC,
    });
    expect(s.open).toHaveBeenCalledOnce();
  });

  it('tells the caller the meeting is listening once, before the bar is made passive', async () => {
    const log: string[] = [];
    const s = setup({
      onListening: () => log.push('listening'),
      setPassive: (on) => log.push(`passive:${on}`),
      emitState: (st) => log.push(`state:${st.state}`),
    });
    await s.svc.start(OVERLAY);
    expect(log).toEqual(['state:starting', 'listening', 'passive:true', 'state:listening']);
    s.svc.stop();
  });

  it('does not tell the caller the meeting is listening when the start fails or ends before it', async () => {
    const onListening = vi.fn();
    const noNote = setup({ onListening, takeAgreement: () => null });
    await noNote.svc.start(OVERLAY);
    const noSocket = setup({ onListening }, async () => {
      throw new Error('refused');
    });
    await noSocket.svc.start(OVERLAY);
    expect(onListening).not.toHaveBeenCalled();
  });

  it('a caller that throws when told the meeting is listening does not end the meeting', async () => {
    const s = setup({
      onListening: () => {
        throw new Error('hide failed');
      },
    });
    expect(await s.svc.start(OVERLAY)).toMatchObject({ ok: true });
    expect(s.svc.status().state).toBe('listening');
    expect(s.passive).toEqual([true]);
    s.svc.stop();
  });

  it('names each meeting: one id in every state event and the reply, a new one next, none when idle or after an error', async () => {
    const s = setup();
    expect(s.svc.status().meetingId).toBeUndefined();
    const r = await s.svc.start(OVERLAY);
    if (!r.ok) throw new Error('start failed');
    expect(s.states.map((x) => x.meetingId)).toEqual([r.meetingId, r.meetingId]);
    expect(s.svc.status().meetingId).toBe(r.meetingId);
    s.svc.stop();
    expect(s.svc.status()).toEqual({ state: 'idle' });
    expect(s.states.at(-1)).toEqual({ state: 'idle' });
    const r2 = await s.svc.start(OVERLAY);
    if (!r2.ok) throw new Error('start failed');
    expect(r2.meetingId).not.toBe(r.meetingId);
    expect(s.svc.status().meetingId).toBe(r2.meetingId);
    goneForGood(s.handlers());
    expect(s.svc.status()).toEqual({ state: 'error', message: MSG_SPEECH_DISCONNECTED });
  });

  it('locks the overlay (protected, not hideable) from the moment it starts until the meeting is over', async () => {
    let finish!: (s: SttSession) => void;
    const s = setup({}, () => new Promise<SttSession>((r) => (finish = r)));
    const first = s.svc.start(OVERLAY);
    expect(s.active).toEqual([true]); // already locked while the speech service connects
    finish(s.session);
    await first;
    expect(s.active).toEqual([true]);
    s.svc.stop();
    expect(s.active).toEqual([true, false]);
  });

  it('unlocks again when there is no note, when the socket cannot open and when the socket drops', async () => {
    const none = setup({ takeAgreement: () => null });
    await none.svc.start(OVERLAY);
    expect(none.active.at(-1)).toBe(false);
    const failed = setup({}, async () => {
      throw new Error('x');
    });
    await failed.svc.start(OVERLAY);
    expect(failed.active).toEqual([true, false]);
    const dropped = setup();
    await dropped.svc.start(OVERLAY);
    goneForGood(dropped.handlers(), 'closed');
    expect(dropped.active).toEqual([true, false]);
  });

  it('refuses a sender that is not the overlay, before anything opens', async () => {
    const s = setup();
    expect(await s.svc.start(OVERLAY + 1)).toMatchObject({ ok: false });
    expect(await setup({ overlayId: () => null }).svc.start(OVERLAY)).toMatchObject({ ok: false });
    expect(s.open).not.toHaveBeenCalled();
    expect(s.svc.status()).toEqual({ state: 'idle' });
  });

  it('refuses without a key with the sentence for it, opens nothing and opens no window', async () => {
    const ends: unknown[] = [];
    const s = setup({ hasKey: () => false, onEnd: (e) => ends.push(e) });
    expect(await s.svc.start(OVERLAY)).toEqual({ ok: false, message: 'Add a Deepgram key first.' });
    expect(s.svc.status()).toEqual({ state: 'error', message: 'Add a Deepgram key first.' });
    expect(s.open).not.toHaveBeenCalled();
    expect(ends).toEqual([{ message: 'Add a Deepgram key first.' }]);
  });

  it('does not open the socket without a note', async () => {
    const s = setup({ takeAgreement: () => null });
    expect(await s.svc.start(OVERLAY)).toMatchObject({ ok: false });
    expect(s.open).not.toHaveBeenCalled();
    expect(s.passive.at(-1)).toBe(false);
  });

  it('a second Start while one is running is refused and opens nothing more', async () => {
    const s = setup();
    await s.svc.start(OVERLAY);
    expect(await s.svc.start(OVERLAY)).toEqual({ ok: false, message: MSG_AGREE_RUNNING });
    expect(s.open).toHaveBeenCalledOnce();
  });

  it('a second Start while the first is connecting is refused too', async () => {
    let finish!: (s: SttSession) => void;
    const s = setup({}, () => new Promise<SttSession>((r) => (finish = r)));
    const first = s.svc.start(OVERLAY);
    expect(await s.svc.start(OVERLAY)).toEqual({ ok: false, message: MSG_AGREE_RUNNING });
    finish(s.session);
    expect(await first).toMatchObject({ ok: true });
    expect(s.open).toHaveBeenCalledOnce();
  });

  it('Stop while the socket is connecting closes the session that arrives late', async () => {
    let finish!: (s: SttSession) => void;
    const late = { sendAudio: vi.fn(() => true), close: vi.fn() };
    const s = setup({}, () => new Promise<SttSession>((r) => (finish = r)));
    const first = s.svc.start(OVERLAY);
    await vi.waitFor(() => expect(s.open).toHaveBeenCalled()); // the socket is connecting
    s.svc.stop();
    finish(late);
    expect(await first).toMatchObject({ ok: false });
    expect(late.close).toHaveBeenCalledOnce();
    expect(s.svc.status()).toEqual({ state: 'idle' });
  });

  it('a socket that cannot open ends in error with fixed wording, no cause', async () => {
    const s = setup({}, async () => {
      throw new Error('wss://api.deepgram.com token SECRET-KEY-VALUE');
    });
    const r = await s.svc.start(OVERLAY);
    expect(r).toMatchObject({ ok: false });
    expect(JSON.stringify([r, s.states])).not.toMatch(/SECRET|wss:/);
    expect(s.svc.status().state).toBe('error');
    expect(s.svc.isCaptureAllowed(OVERLAY)).toBe(false);
  });

  it('can start again after an error', async () => {
    const s = setup();
    await s.svc.start(OVERLAY);
    goneForGood(s.handlers());
    expect(s.svc.status().state).toBe('error');
    expect(await s.svc.start(OVERLAY)).toMatchObject({ ok: true });
  });
});

describe('audio and the capture grant (T11, T6)', () => {
  it('refuses audio when no meeting is active, from the wrong window, and after Stop', async () => {
    const s = setup();
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(false); // idle
    await s.svc.start(OVERLAY);
    expect(s.svc.acceptAudio(OVERLAY + 1, frame(), 'others')).toBe(false); // another window
    expect(s.session.sendAudio).not.toHaveBeenCalled();
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(true);
    expect(s.session.sendAudio).toHaveBeenCalledOnce();
    s.svc.stop();
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(false); // late frame after Stop
    expect(s.session.sendAudio).toHaveBeenCalledOnce();
  });

  it('drops microphone frames (tagged you) when the microphone is off, and still forwards PC audio', async () => {
    const s = setup();
    await s.svc.start(OVERLAY);
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'you')).toBe(true);
    expect(s.session.sendAudio).not.toHaveBeenCalled();
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(true);
    expect(s.session.sendAudio).toHaveBeenCalledOnce();
  });

  it('allows display capture for the overlay only, only while listening', async () => {
    const s = setup();
    expect(s.svc.isCaptureAllowed(OVERLAY)).toBe(false);
    await s.svc.start(OVERLAY);
    expect(s.svc.isCaptureAllowed(OVERLAY)).toBe(true);
    expect(s.svc.isCaptureAllowed(OVERLAY + 1)).toBe(false);
    expect(s.svc.isCaptureAllowed(null)).toBe(false);
    s.svc.stop();
    expect(s.svc.isCaptureAllowed(OVERLAY)).toBe(false);
  });

  it('refuses everything once the overlay window is gone', async () => {
    let id: number | null = OVERLAY;
    const s = setup({ overlayId: () => id });
    await s.svc.start(OVERLAY);
    id = null;
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(false);
    expect(s.svc.isCaptureAllowed(OVERLAY)).toBe(false);
  });
});

describe('ending a meeting', () => {
  it('Stop closes the session, drops the transcript, makes the overlay focusable and tells it', async () => {
    const s = setup();
    await s.svc.start(OVERLAY);
    s.handlers().onTurn({ kind: 'end', turnIndex: 0, text: 'something said' });
    expect(s.svc.askInput()).not.toBeNull();
    s.svc.stop();
    expect(s.session.close).toHaveBeenCalledOnce();
    expect(s.svc.askInput()).toBeNull();
    expect(s.passive.at(-1)).toBe(false);
    expect(s.states.at(-1)).toEqual({ state: 'idle' });
    expect(s.transcripts.at(-1)).toEqual({ turns: [], topic: [] });
  });

  it('Stop when idle does nothing', () => {
    const s = setup();
    s.svc.stop();
    expect(s.states).toEqual([]);
  });

  it('a socket that closes under us ends the meeting with a short message and revokes everything', async () => {
    const s = setup();
    await s.svc.start(OVERLAY);
    s.handlers().onTurn({ kind: 'end', turnIndex: 0, text: 'something said' });
    goneForGood(s.handlers(), 'closed');
    expect(s.svc.status()).toEqual({ state: 'error', message: MSG_SPEECH_DISCONNECTED });
    expect(s.svc.askInput()).toBeNull();
    expect(s.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(false);
    expect(s.svc.isCaptureAllowed(OVERLAY)).toBe(false);
    expect(s.session.close).toHaveBeenCalledOnce();
  });

  it('events from a finished meeting do not touch the next one', async () => {
    const s = setup();
    await s.svc.start(OVERLAY);
    const old = s.handlers();
    s.svc.stop();
    await s.svc.start(OVERLAY);
    old.onTurn({ kind: 'end', turnIndex: 0, text: 'ghost of the last meeting' });
    old.onClose('error');
    expect(s.svc.status()).toEqual({
      state: 'listening',
      microphone: false,
      meetingId: expect.any(Number),
      projectId: expect.any(String),
      autoAnswer: false,
      ...NO_MIC,
    });
    expect(s.svc.askInput()).toBeNull();
  });
});

describe('what was heard', () => {
  it('shows the overlay the most recent turns and keeps the tail for Ask', async () => {
    const s = setup();
    await s.svc.start(OVERLAY);
    for (let i = 0; i < RECENT_TURNS_SHOWN + 3; i++)
      s.handlers().onTurn({ kind: 'end', turnIndex: i, text: `turn number ${i} about the billing worker queue` });
    expect(s.transcripts.at(-1)!.turns).toHaveLength(RECENT_TURNS_SHOWN);
    const latest = `turn number ${RECENT_TURNS_SHOWN + 2} about the billing worker queue`; // long enough that the lookup uses it alone
    expect(s.transcripts.at(-1)!.turns.at(-1)!.text).toBe(latest);
    expect(s.svc.askInput()!.query).toBe(latest);
  });

  it('has nothing to ask about before anything is heard, and not while idle', async () => {
    const s = setup();
    expect(s.svc.askInput()).toBeNull();
    await s.svc.start(OVERLAY);
    expect(s.svc.askInput()).toBeNull();
  });
});

// The Answer key is noted only while a meeting listens (shortcuts.ts), so each press here is made during one.
describe('latency from the hotkey to the first token', () => {
  it('measures from the hotkey press when it was just pressed, once', async () => {
    const s = setup();
    await s.svc.start(OVERLAY);
    s.svc.noteHotkey();
    s.tick(40);
    const timing = s.svc.beginAsk();
    s.tick(900);
    timing.firstToken();
    timing.firstToken();
    expect(s.deps.recordLatency).toHaveBeenCalledExactlyOnceWith(940, 'manual');
  });

  it('measures from the request when the hotkey press is old or there was none (the button)', async () => {
    const s = setup();
    await s.svc.start(OVERLAY);
    s.svc.noteHotkey();
    s.tick(HOTKEY_WINDOW_MS + 1);
    const timing = s.svc.beginAsk();
    s.tick(500);
    timing.firstToken();
    expect(s.deps.recordLatency).toHaveBeenCalledExactlyOnceWith(500, 'manual');
  });
});
