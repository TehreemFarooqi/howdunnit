import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MSG_SLEPT } from '../../../../src/main/services/meeting/meeting-silence';
import { MSG_SPEECH_DISCONNECTED } from '../../../../src/main/services/meeting/meeting-agreement';
import { RECONNECT_LIMIT_MS } from '../../../../src/main/services/meeting/meeting-audio';
import type { SttHandlers, SttSession } from '../../../../src/main/services/stt/provider';
import type { SourceName } from '../../../../src/shared/audio';
import { LISTEN_SENTENCES, ListenRefusal } from '../../../../src/shared/account-reasons';
import { OVERLAY, frame, note, setup } from '../../../helpers/meeting-service';

interface Stream {
  source: SourceName;
  h: SttHandlers;
  session: SttSession & { sendAudio: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
}

/** A meeting whose speech service can be taken down and brought back: while `down`, every open fails with it. */
async function rig(o: { mic?: boolean; passes?: boolean; keyRefused?: boolean } = {}) {
  const streams: Stream[] = [];
  const service = { down: null as Error | null, tries: [] as SourceName[] };
  const t = setup({ takeAgreement: () => note({ microphone: o.mic === true }) });
  const keyCheck = vi.fn(async () => o.keyRefused === true);
  Object.assign(t.deps.sttProvider(), { keyRefused: keyCheck, ...(o.passes ? { usesPasses: true } : {}) });
  t.open.mockImplementation((async (h: SttHandlers, source: SourceName) => {
    service.tries.push(source);
    if (service.down) throw service.down;
    const session = { sendAudio: vi.fn(() => true), close: vi.fn() };
    streams.push({ source, h, session });
    return session;
  }) as never);
  await t.svc.start(OVERLAY);
  const last = (source: SourceName): Stream => streams.filter((s) => s.source === source).at(-1)!;
  const lose = (source: SourceName, error: Error = new Error('open-failed')): void => {
    service.down = error;
    service.tries = [];
    last(source).h.onClose('error');
  };
  return { ...t, streams, service, last, lose, keyCheck };
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('a lost connection to the speech service', () => {
  it('keeps the meeting, says it is reconnecting, and listens again with the same meeting when the service is back', async () => {
    const t = await rig();
    const before = t.svc.status();
    t.last('pc').h.onTurn({ kind: 'end', turnIndex: 0, text: 'one' });
    t.lose('pc');
    await wait(0);
    expect(t.svc.status()).toEqual({ ...before, reconnecting: true });
    expect(t.states.at(-1)).toMatchObject({ reconnecting: true });
    expect(t.svc.isCaptureAllowed(OVERLAY)).toBe(true);
    expect(t.svc.acceptAudio(OVERLAY, frame(), 'others')).toBe(true);
    expect(t.service.tries).toEqual(['pc']); // at once
    await wait(6_000);
    t.service.down = null;
    await wait(10_000);
    expect(t.svc.status()).toEqual(before);
    expect(t.last('pc').session.sendAudio).not.toHaveBeenCalled(); // nothing of the gap is sent later
    t.svc.acceptAudio(OVERLAY, frame(), 'others');
    expect(t.last('pc').session.sendAudio).toHaveBeenCalledOnce();
    t.last('pc').h.onTurn({ kind: 'end', turnIndex: 0, text: 'two' });
    expect(t.transcripts.at(-1)!.turns.map((x) => x.text)).toEqual(['one', 'two']);
    await wait(RECONNECT_LIMIT_MS);
    expect(t.svc.status().state).toBe('listening');
  });

  it('ends the meeting with its sentence after a minute, having tried only a few times', async () => {
    const t = await rig();
    t.lose('pc');
    await wait(RECONNECT_LIMIT_MS - 1);
    expect(t.svc.status().state).toBe('listening');
    await wait(1);
    expect(t.svc.status()).toEqual({ state: 'error', message: MSG_SPEECH_DISCONNECTED });
    expect(t.service.tries.length).toBeLessThanOrEqual(7);
    await wait(RECONNECT_LIMIT_MS);
    expect(t.service.tries.length).toBeLessThanOrEqual(7);
  });

  it('counts a stream that takes no more sound as lost', async () => {
    const t = await rig();
    const first = t.last('pc');
    first.session.sendAudio.mockReturnValue(false);
    t.svc.acceptAudio(OVERLAY, frame(), 'others');
    expect(first.session.close).toHaveBeenCalled();
    await wait(0);
    expect(t.last('pc')).not.toBe(first);
    t.svc.acceptAudio(OVERLAY, frame(), 'others');
    expect(t.last('pc').session.sendAudio).toHaveBeenCalledOnce();
  });

  it('a refusal ends the tries with its own sentence', async () => {
    const t = await rig();
    t.lose('pc', new ListenRefusal('allowance_used'));
    await wait(0);
    expect(t.svc.status()).toEqual({ state: 'error', message: LISTEN_SENTENCES.allowance_used });
    expect(t.service.tries).toEqual(['pc']);
  });

  it.each([
    ['End', (t: Awaited<ReturnType<typeof rig>>) => t.svc.stop()],
    ['switching the PC audio off', (t: Awaited<ReturnType<typeof rig>>) => void t.svc.setSource(OVERLAY, 'pc', false)],
  ])('%s ends the tries', async (_name, act) => {
    const t = await rig();
    t.lose('pc');
    await wait(3_000);
    act(t);
    const tries = t.service.tries.length;
    await wait(RECONNECT_LIMIT_MS * 2);
    expect(t.service.tries.length).toBe(tries);
    expect(t.svc.status().reconnecting).toBeUndefined();
    expect(t.svc.status().state).not.toBe('error');
  });

  it('a stream that opens and is lost again at once is not reopened without pause', async () => {
    const t = await rig();
    for (let i = 0; i < 4; i++) {
      t.last('pc').h.onClose('error');
      await wait(1_000);
    }
    expect(t.service.tries.length).toBeLessThanOrEqual(3); // the start's and at most two more
  });

  it("opens the microphone's stream again, and shows it as unavailable until it is open or for good", async () => {
    const t = await rig({ mic: true });
    t.lose('mic');
    await wait(0);
    expect(t.svc.status()).toMatchObject({ state: 'listening', micReconnecting: true, micUnavailable: false });
    expect(t.svc.status().reconnecting).toBeUndefined();
    t.service.down = null;
    await wait(3_000);
    expect(t.svc.status()).toMatchObject({ microphone: true, micUnavailable: false });
    expect(t.svc.status().micReconnecting).toBeUndefined();
    t.lose('mic');
    await wait(RECONNECT_LIMIT_MS * 2);
    expect(t.svc.status()).toMatchObject({ state: 'listening', micUnavailable: true });
    expect(t.svc.status().micReconnecting).toBeUndefined();
  });
});

describe('a reopened stream that is lost before its open has resolved', () => {
  it('goes on within the same minute, and leaves no time limit behind once a stream holds', async () => {
    const t = await rig();
    const open = t.open.getMockImplementation() as unknown as (h: SttHandlers, s: SourceName) => Promise<SttSession>;
    t.open.mockImplementationOnce((async (h: SttHandlers, s: SourceName) => {
      const session = await open(h, s);
      h.onClose('error');
      return session;
    }) as never);
    t.last('pc').h.onClose('error');
    await wait(5_000);
    expect(t.svc.status().reconnecting).toBeUndefined();
    await wait(RECONNECT_LIMIT_MS * 2);
    expect(t.svc.status().state).toBe('listening');
  });
});

describe('a lost stream of the account, where each try uses a pass', () => {
  it('is tried at most four times in the minute, with growing pauses', async () => {
    const t = await rig({ passes: true });
    t.lose('pc');
    const at: number[] = [];
    for (let s = 0; s < 60; s++) {
      await wait(s === 0 ? 0 : 1_000);
      while (at.length < t.service.tries.length) at.push(s);
    }
    expect(at.length).toBeLessThanOrEqual(4);
    const pauses = at.slice(1).map((x, i) => x - at[i]!);
    expect(pauses).toEqual([...pauses].sort((a, b) => a - b));
  });

  it('that never reached the server is tried as often as with an own key', async () => {
    const own = await rig();
    const account = await rig({ passes: true });
    const unsent = (): Error => Object.assign(new Error('listen-unreachable'), { unsent: true });
    own.lose('pc');
    account.lose('pc', unsent());
    await wait(RECONNECT_LIMIT_MS - 1);
    expect(account.service.tries.length).toBe(own.service.tries.length);
  });

  it('is never given up for the number of earlier losses: the server keeps that limit', async () => {
    const t = await rig({ passes: true });
    for (let i = 0; i < 15; i++) {
      t.last('pc').h.onClose('error');
      for (let s = 0; s < 12; s++) {
        await wait(10_000);
        t.svc.acceptAudio(OVERLAY, frame(), 'others');
      }
      expect(t.svc.status()).toMatchObject({ state: 'listening' });
      expect(t.svc.status().reconnecting).toBeUndefined();
    }
  });
});

describe('a press while the speech service is away', () => {
  it.each(['pc', 'mic'] as const)('%s off and on starts the minute again instead of ending', async (source) => {
    const t = await rig({ mic: true });
    t.lose(source);
    await wait(5_000);
    t.svc.setSource(OVERLAY, source, false);
    t.svc.setSource(OVERLAY, source, true);
    await wait(3_000);
    expect(t.svc.status().state).toBe('listening');
    expect(t.svc.status()[source === 'pc' ? 'reconnecting' : 'micReconnecting']).toBe(true);
    t.service.down = null;
    await wait(20_000);
    expect(t.svc.status()).toMatchObject({ state: 'listening', microphone: true, micUnavailable: false });
    expect(t.svc.status().reconnecting).toBeUndefined();
  });
});

describe('a computer that slept', () => {
  const HOUR = 3_600_000;
  const slept = () => vi.setSystemTime(Date.now() + HOUR);
  const ended = { state: 'error', message: MSG_SLEPT };

  it('does not go on listening when the loss is noticed after it', async () => {
    const t = await rig({ mic: true });
    slept();
    t.lose('pc');
    await wait(0);
    expect(t.svc.status()).toEqual(ended);
    expect(t.service.tries).toEqual([]);
  });

  it('also when sound arrives before the loss is noticed', async () => {
    const t = await rig();
    slept();
    t.svc.acceptAudio(OVERLAY, frame(), 'others');
    await wait(2_000);
    t.lose('pc');
    await wait(0);
    expect(t.svc.status()).toEqual(ended);
  });

  it('also while it was already reconnecting', async () => {
    const t = await rig();
    t.lose('pc');
    await wait(500);
    slept();
    t.service.down = null;
    t.service.tries = [];
    await wait(20_000);
    expect(t.svc.status()).toEqual(ended);
    expect(t.service.tries).toEqual([]);
  });

  it('is not taken for one that was paused for a long time', async () => {
    const t = await rig();
    t.svc.setSource(OVERLAY, 'pc', false);
    slept();
    t.svc.setSource(OVERLAY, 'pc', true);
    await wait(0);
    t.lose('pc');
    await wait(0);
    expect(t.svc.status().reconnecting).toBe(true);
  });
});

describe('a source switched on after sound has arrived, as the page does it', () => {
  it('is not taken for a computer that slept', async () => {
    const t = await rig();
    t.svc.setSource(OVERLAY, 'pc', false);
    await wait(600_000);
    t.svc.acceptAudio(OVERLAY, frame(), 'others');
    t.svc.setSource(OVERLAY, 'pc', true);
    await wait(1_000);
    t.lose('pc');
    await wait(0);
    expect(t.svc.status()).toMatchObject({ state: 'listening', reconnecting: true });
  });
});

describe('the own key refused while a lost stream is opened again', () => {
  it('ends the meeting with the sentence for the key when two checks in a row say so', async () => {
    const t = await rig({ keyRefused: true });
    t.lose('pc');
    await wait(3_000);
    expect(t.svc.status().state).toBe('error');
    expect(t.svc.status().message).toMatch(/refused the key.*Settings/);
    expect(t.keyCheck).toHaveBeenCalledTimes(2);
  });

  it('one refusal that passes does not end it', async () => {
    const t = await rig();
    t.keyCheck.mockResolvedValueOnce(true);
    t.lose('pc');
    await wait(20_000);
    expect(t.svc.status()).toMatchObject({ state: 'listening', reconnecting: true });
  });

  it('a key that works lets the tries go on', async () => {
    const t = await rig();
    t.lose('pc');
    await wait(20_000);
    expect(t.svc.status()).toMatchObject({ state: 'listening', reconnecting: true });
  });
});
