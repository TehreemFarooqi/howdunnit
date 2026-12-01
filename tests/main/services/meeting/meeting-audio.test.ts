import { describe, expect, it, vi } from 'vitest';
import { AudioSources, type AudioHost } from '../../../../src/main/services/meeting/meeting-audio';
import type { SttHandlers, SttProvider } from '../../../../src/main/services/stt/provider';
import { setup } from '../../../helpers/meeting-service';

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function rig(wantMic = false) {
  const heard: Array<[number, string, string]> = [];
  const host: AudioHost = {
    current: () => true,
    listening: () => true,
    heard: (t, speaker) => void heard.push([t.turnIndex, speaker, t.text]),
    cut: vi.fn(),
    changed: vi.fn(),
    disconnected: vi.fn(),
    unreachable: vi.fn(),
  };
  const opened: SttHandlers[] = [];
  const sessions: Array<{ sendAudio: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> = [];
  const provider = {
    id: 'p',
    displayName: 'p',
    needsApiKey: false,
    verify: vi.fn(),
    open: vi.fn(async (h: SttHandlers) => {
      opened.push(h);
      const s = { sendAudio: vi.fn(() => true), close: vi.fn() };
      sessions.push(s);
      return s;
    }),
  } as unknown as SttProvider;
  const audio = new AudioSources(host, wantMic);
  return { audio, host, heard, opened, sessions, provider };
}

describe("a meeting's speech streams", () => {
  it('a stream closed on purpose is stale: late turns and its close are ignored, the next stream numbers on', async () => {
    const r = rig();
    const { pc } = await r.audio.openAtStart(r.provider);
    r.audio.keep(pc!, null);
    r.opened[0].onTurn({ kind: 'end', turnIndex: 0, text: 'one' });
    r.opened[0].onTurn({ kind: 'end', turnIndex: 1, text: 'two' });
    expect(r.audio.setOn('pc', false)).toBe(true);
    expect(r.host.cut).toHaveBeenCalledWith('others');
    r.opened[0].onTurn({ kind: 'end', turnIndex: 2, text: 'late' });
    r.opened[0].onClose('error');
    expect(r.host.disconnected).not.toHaveBeenCalled();
    r.audio.setOn('pc', true);
    await flush();
    r.opened[1].onTurn({ kind: 'end', turnIndex: 0, text: 'three' });
    expect(r.heard).toEqual([
      [0, 'others', 'one'],
      [1, 'others', 'two'],
      [2, 'others', 'three'],
    ]);
    r.opened[1].onClose('error');
    expect(r.host.disconnected).toHaveBeenCalledOnce();
  });

  it('a microphone that was off at the start opens its stream when switched on, and frames of a source that is off are dropped', async () => {
    const r = rig(false);
    const { pc } = await r.audio.openAtStart(r.provider);
    r.audio.keep(pc!, null);
    expect(r.audio.facts(false)).toMatchObject({ micOn: false, micUnavailable: false });
    expect(r.audio.send(new ArrayBuffer(2), 'you')).toBe(true); // off: taken and dropped
    expect(r.opened).toHaveLength(1);
    expect(r.audio.setOn('mic', true)).toBe(true);
    expect(r.opened).toHaveLength(2); // a stream for the microphone is asked for at once
    expect(r.audio.facts(false).micOn).toBe(true);
    r.audio.setOn('pc', false);
    expect(r.audio.send(new ArrayBuffer(2), 'others')).toBe(true);
    expect(r.sessions[0].sendAudio).not.toHaveBeenCalled();
  });
});

describe('a microphone stream that closes while the meeting is starting', () => {
  it('is kept as unavailable, with its frames dropped, and pressing it on opens a new stream', async () => {
    const r = rig(true);
    let listening = false; // the start has not finished
    r.host.listening = () => listening;
    const { pc, mic } = await r.audio.openAtStart(r.provider);
    r.opened[1].onClose('error'); // the microphone's speech stream drops before keep()
    r.audio.keep(pc!, mic);
    expect(r.audio.facts(false).microphone).toBe(false);
    expect(r.audio.facts(false).micUnavailable).toBe(true);
    expect(r.audio.noticeCodes()).toContain('mic-unavailable');
    expect(r.audio.send(new ArrayBuffer(2), 'you')).toBe(true);
    expect(r.sessions[1].sendAudio).not.toHaveBeenCalled();
    listening = true;
    r.audio.setOn('mic', true);
    await flush();
    expect(r.opened).toHaveLength(3);
    expect(r.audio.facts(false).microphone).toBe(true);
  });

  it('does not mark a microphone that was fine at the start', async () => {
    const r = rig(true);
    r.host.listening = () => false;
    const { pc, mic } = await r.audio.openAtStart(r.provider);
    r.audio.keep(pc!, mic);
    expect(r.audio.facts(false).microphone).toBe(true);
    expect(r.audio.noticeCodes()).toEqual([]);
  });
});

describe('a start that finds the overlay changed', () => {
  it('ends the meeting once, even when a stream reports its own close as it is closed', async () => {
    let overlay = 7;
    const handlers: SttHandlers[] = [];
    const open = vi.fn(async (h: SttHandlers) => {
      handlers.push(h);
      overlay = 8; // the bar was replaced while the streams opened
      return { sendAudio: vi.fn(() => true), close: () => h.onClose('closed') };
    });
    const provider = { id: 'p', displayName: 'p', needsApiKey: true, verify: vi.fn(), open } as unknown as SttProvider;
    const onEnd = vi.fn();
    const { svc } = setup({ overlayId: () => overlay, sttProvider: () => provider, now: () => 0, onEnd });
    expect(await svc.start(7)).toMatchObject({ ok: false });
    expect(onEnd).toHaveBeenCalledOnce();
  });
});
