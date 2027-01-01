import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PAUSE_END_MS,
  SILENCE_PAUSE_MS,
  SILENCE_PAUSE_NO_MIC_MS,
  MSG_PAUSED_TOO_LONG,
  MSG_SLEPT,
} from '../../../../src/main/services/meeting/meeting-silence';
import { accountListening, REPORT_EVERY_MS } from '../../../../src/main/services/stt/account-listening';
import type { MeetingDeps } from '../../../../src/main/services/meeting/meeting';
import type { SttHandlers, SttProvider, SttSession } from '../../../../src/main/services/stt/provider';
import type { SourceName } from '../../../../src/shared/audio';
import { LISTEN_SENTENCES, ListenRefusal } from '../../../../src/shared/account-reasons';
import { OVERLAY, frame, note, setup } from '../../../helpers/meeting-service';

interface Stream {
  source: SourceName;
  h: SttHandlers;
  session: SttSession & { sendAudio: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
}

type Rig = Awaited<ReturnType<typeof rig>>;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const MINUTE = 60_000;

/** A listening meeting whose streams are kept apart. While `down`, every open fails with it. */
async function rig(o: { mic?: boolean; deps?: Partial<MeetingDeps> } = {}) {
  const streams: Stream[] = [];
  const service = { down: null as Error | null, tries: [] as SourceName[] };
  const onEnd = vi.fn();
  const onEnded = vi.fn();
  const t = setup({ takeAgreement: () => note({ microphone: o.mic !== false }), onEnd, onEnded, ...o.deps });
  t.open.mockImplementation((async (h: SttHandlers, source: SourceName) => {
    service.tries.push(source);
    if (service.down) throw service.down;
    const session = { sendAudio: vi.fn(() => true), close: vi.fn() };
    streams.push({ source, h, session });
    return session;
  }) as never);
  await t.svc.start(OVERLAY);
  const last = (source: SourceName): Stream => streams.filter((s) => s.source === source).at(-1)!;
  const turn = (
    source: SourceName,
    kind: 'start' | 'update' | 'eager' | 'resumed' | 'end' = 'end',
    index = 0,
    text = 'hello there',
  ) => last(source).h.onTurn({ kind, turnIndex: index, text });
  /** What the bar's "Go on listening" does: each source the status names is switched on again. */
  const goOn = async (): Promise<void> => {
    for (const source of t.svc.status().paused?.sources ?? []) t.svc.setSource(OVERLAY, source, true);
    await wait(0);
  };
  return { ...t, onEnd, onEnded, streams, service, last, turn, goOn };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('a meeting nobody speaks in', () => {
  it('is not paused a second before the limit, and at the limit switches off both sources and closes their streams', async () => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS - 1_000);
    expect(t.svc.status()).toMatchObject({ pcOn: true, micOn: true });
    expect(t.svc.status().paused).toBeUndefined();
    await wait(1_000);
    expect(t.svc.status()).toMatchObject({
      state: 'listening',
      paused: { sources: ['pc', 'mic'], minutes: 15 },
      pcOn: false,
      micOn: false,
    });
    expect(t.states.at(-1)).toMatchObject({ paused: { sources: ['pc', 'mic'] } });
    expect(t.last('pc').session.close).toHaveBeenCalled();
    expect(t.last('mic').session.close).toHaveBeenCalled();
    t.svc.acceptAudio(OVERLAY, frame(), 'others');
    expect(t.last('pc').session.sendAudio).not.toHaveBeenCalled();
    expect(t.service.tries).toEqual(['pc', 'mic']); // nothing new was opened
    expect(t.onEnded).not.toHaveBeenCalled(); // an answer being written goes on
    expect(t.svc.projectId()).toBe('p1'); // typed questions still have their meeting
  });

  it('without the microphone is not paused before the longer limit, and says the minutes it waited', async () => {
    const t = await rig({ mic: false });
    await wait(SILENCE_PAUSE_NO_MIC_MS - 1_000);
    expect(t.svc.status().paused).toBeUndefined();
    await wait(1_000);
    expect(t.svc.status().paused).toEqual({ sources: ['pc'], minutes: 30 });
    await t.goOn();
    expect(t.svc.status()).toMatchObject({ pcOn: true, micOn: false });
    expect(t.service.tries).toEqual(['pc', 'pc']);
  });

  it('a microphone switched off gives the longer limit, counted from the press', async () => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS - MINUTE);
    t.svc.setSource(OVERLAY, 'mic', false);
    await wait(SILENCE_PAUSE_NO_MIC_MS - 1_000);
    expect(t.svc.status().paused).toBeUndefined();
    await wait(1_000);
    expect(t.svc.status().paused).toEqual({ sources: ['pc'], minutes: 30 });
  });

  it('a microphone switched on gives the shorter limit, counted from the press', async () => {
    const t = await rig({ mic: false });
    await wait(SILENCE_PAUSE_NO_MIC_MS - MINUTE);
    t.svc.setSource(OVERLAY, 'mic', true);
    await wait(SILENCE_PAUSE_MS - 1_000);
    expect(t.svc.status().paused).toBeUndefined();
    await wait(1_000);
    expect(t.svc.status().paused).toEqual({ sources: ['pc', 'mic'], minutes: 15 });
  });

  it.each(['pc', 'mic'] as const)(
    'a finished turn of the %s a second before the limit starts the time anew',
    async (s) => {
      const t = await rig();
      await wait(SILENCE_PAUSE_MS - 1_000);
      t.turn(s);
      await wait(SILENCE_PAUSE_MS - 1_000);
      expect(t.svc.status().paused).toBeUndefined();
      await wait(1_000);
      expect(t.svc.status().paused?.sources).toEqual(['pc', 'mic']);
    },
  );

  it.each(['start', 'update', 'eager', 'resumed'] as const)(
    'words of a turn that is not finished count (%s), also the same words again',
    async (kind) => {
      const t = await rig();
      for (let i = 0; i < 2; i++) {
        await wait(SILENCE_PAUSE_MS - 1_000);
        t.turn('pc', kind);
      }
      await wait(SILENCE_PAUSE_MS - 1_000);
      expect(t.svc.status().paused).toBeUndefined();
    },
  );

  it.each(['update', 'end'] as const)('a turn with no words is no speech (%s)', async (kind) => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS - 1_000);
    t.turn('pc', kind, 0, ' ');
    await wait(1_000);
    expect(t.svc.status().paused?.sources).toEqual(['pc', 'mic']);
  });

  it.each([
    ['a press of Answer', (t: Rig) => void t.svc.askInput()],
    ['the Answer shortcut', (t: Rig) => t.svc.noteHotkey()],
    ['a typed question from the bar', (t: Rig) => t.svc.typedQuestion(OVERLAY)],
  ])('%s starts the quiet anew', async (_name, act) => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS - 1_000);
    act(t);
    await wait(SILENCE_PAUSE_MS - 1_000);
    expect(t.svc.status().paused).toBeUndefined();
    await wait(1_000);
    expect(t.svc.status().paused?.sources).toEqual(['pc', 'mic']);
  });

  it.each([
    ['a press of Answer', (t: Rig) => void t.svc.askInput()],
    ['the Answer shortcut', (t: Rig) => t.svc.noteHotkey()],
    ['a typed question from the bar', (t: Rig) => t.svc.typedQuestion(OVERLAY)],
    ['a source switched off', (t: Rig) => void t.svc.setSource(OVERLAY, 'mic', false)],
  ])('%s in the pause starts the hour anew and leaves the pause', async (_name, act) => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS + PAUSE_END_MS - MINUTE);
    act(t);
    expect(t.svc.status().paused?.sources).toEqual(['pc', 'mic']);
    await wait(PAUSE_END_MS - 1_000);
    expect(t.svc.status().state).toBe('listening');
    await wait(1_000);
    expect(t.svc.status()).toEqual({ state: 'error', message: MSG_PAUSED_TOO_LONG });
  });

  it("a question typed in another window is not the bar's activity", async () => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS - 1_000);
    t.svc.typedQuestion(OVERLAY + 1);
    await wait(1_000);
    expect(t.svc.status().paused?.sources).toEqual(['pc', 'mic']);
  });

  it('the hour does not end a meeting while an answer is being written', async () => {
    let writing = false;
    const t = await rig({ deps: { answering: () => writing } });
    await wait(SILENCE_PAUSE_MS + MINUTE);
    writing = true;
    await wait(PAUSE_END_MS);
    expect(t.svc.status().state).toBe('listening');
    writing = false;
    await wait(1_000);
    expect(t.svc.status()).toEqual({ state: 'error', message: MSG_PAUSED_TOO_LONG });
  });

  it('does not open again a microphone that had failed', async () => {
    const t = await rig();
    t.service.down = new Error('open-failed');
    t.last('mic').h.onClose('error');
    await wait(2 * MINUTE);
    expect(t.svc.status()).toMatchObject({ micUnavailable: true });
    t.service.down = null;
    await wait(SILENCE_PAUSE_NO_MIC_MS);
    expect(t.svc.status().paused?.sources).toEqual(['pc']);
    const tries = t.service.tries.length;
    await t.goOn();
    expect(t.service.tries.slice(tries)).toEqual(['pc']);
  });

  it('a source switched on again starts the time anew', async () => {
    const t = await rig();
    t.svc.setSource(OVERLAY, 'mic', false);
    await wait(SILENCE_PAUSE_MS - 1_000);
    t.svc.setSource(OVERLAY, 'mic', true);
    await wait(SILENCE_PAUSE_MS - 1_000);
    expect(t.svc.status().paused).toBeUndefined();
    await wait(1_000);
    expect(t.svc.status().paused?.sources).toEqual(['pc', 'mic']);
  });

  it('leaves off a source that had failed before the pause', async () => {
    const t = await rig();
    t.svc.captureFailed(OVERLAY);
    await wait(SILENCE_PAUSE_MS);
    expect(t.svc.status()).toMatchObject({ paused: { sources: ['mic'] }, pcUnavailable: true });
    await t.goOn();
    expect(t.svc.status()).toMatchObject({ micOn: true, microphone: true, pcUnavailable: true });
    expect(t.service.tries).toEqual(['pc', 'mic', 'mic']);
  });

  it('leaves off a source the person had switched off before the pause', async () => {
    const t = await rig();
    t.svc.setSource(OVERLAY, 'mic', false);
    await wait(SILENCE_PAUSE_NO_MIC_MS);
    expect(t.svc.status().paused?.sources).toEqual(['pc']);
    await t.goOn();
    expect(t.svc.status()).toMatchObject({ pcOn: true, micOn: false });
  });

  it('with nothing switched on there is nothing to pause and the meeting stays', async () => {
    const t = await rig();
    t.svc.setSource(OVERLAY, 'pc', false);
    t.svc.setSource(OVERLAY, 'mic', false);
    await wait(SILENCE_PAUSE_MS + PAUSE_END_MS);
    expect(t.svc.status().state).toBe('listening');
    expect(t.svc.status().paused).toBeUndefined();
  });

  it('a source the person switches on during the pause ends it, and only that one listens', async () => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS);
    t.svc.setSource(OVERLAY, 'mic', true);
    await wait(0);
    expect(t.svc.status()).toMatchObject({ pcOn: false, micOn: true });
    expect(t.svc.status().paused).toBeUndefined();
    await wait(PAUSE_END_MS - MINUTE);
    expect(t.svc.status().state).toBe('listening');
  });

  it('switching off during the pause leaves the meeting paused', async () => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS);
    t.svc.setSource(OVERLAY, 'mic', false);
    expect(t.svc.status().paused?.sources).toEqual(['pc', 'mic']);
  });

  it('goes on, and pauses again after the same time', async () => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS);
    await wait(10 * MINUTE);
    await t.goOn();
    expect(t.svc.status()).toMatchObject({ pcOn: true, micOn: true, microphone: true });
    expect(t.svc.status().paused).toBeUndefined();
    t.svc.acceptAudio(OVERLAY, frame(), 'others');
    expect(t.last('pc').session.sendAudio).toHaveBeenCalledOnce();
    await wait(SILENCE_PAUSE_MS - 1_000);
    expect(t.svc.status().paused).toBeUndefined();
    await wait(1_000);
    expect(t.svc.status().paused?.sources).toEqual(['pc', 'mic']);
    await wait(PAUSE_END_MS - 1_000); // the second pause has its own hour
    expect(t.svc.status().state).toBe('listening');
  });

  it('a refused pass on going on ends the meeting with the usual sentence', async () => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS);
    t.service.down = new ListenRefusal('allowance_used');
    await t.goOn();
    expect(t.svc.status()).toEqual({ state: 'error', message: LISTEN_SENTENCES.allowance_used });
  });

  it('a stream that was being reopened is no longer tried during the pause', async () => {
    const t = await rig({ mic: false });
    // Sound keeps coming up to the loss, so it is not taken for a sleep's.
    for (let at = 0; at < SILENCE_PAUSE_NO_MIC_MS - 1_000; at += 1_000) {
      t.svc.acceptAudio(OVERLAY, frame(), 'others');
      await wait(1_000);
    }
    t.service.down = new Error('open-failed');
    t.last('pc').h.onClose('error');
    await wait(1_000);
    const tries = t.service.tries.length;
    await wait(5 * MINUTE);
    expect(t.service.tries.length).toBe(tries);
    expect(t.svc.status()).toMatchObject({ state: 'listening', paused: { sources: ['pc'] } });
    expect(t.svc.status().reconnecting).toBeUndefined();
  });

  it('ends after an hour of pause, with its reason', async () => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS + PAUSE_END_MS - 1_000);
    expect(t.svc.status().state).toBe('listening');
    await wait(1_000);
    expect(t.svc.status()).toEqual({ state: 'error', message: MSG_PAUSED_TOO_LONG });
    expect(t.onEnd).toHaveBeenCalledExactlyOnceWith({ message: MSG_PAUSED_TOO_LONG });
    expect(t.onEnded).toHaveBeenCalledOnce(); // waiting project work goes on from here
  });

  it('the end after the hour is reported as done', async () => {
    const end = vi.fn();
    const account = { tag: { kind: 'meeting', id: 'm', project: 'p' }, refused: () => {}, end };
    const t = await rig({ deps: { startRun: () => account as never } });
    await wait(SILENCE_PAUSE_MS + PAUSE_END_MS);
    expect(end).toHaveBeenCalledOnce();
    expect(end.mock.calls[0][0]).toMatchObject({ outcome: 'done' });
    expect(t.svc.status().state).toBe('error');
  });

  it('End during the pause ends the meeting and nothing more comes of the pause', async () => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS);
    t.svc.stop();
    await wait(PAUSE_END_MS * 2);
    expect(t.svc.status()).toEqual({ state: 'idle' });
    expect(t.onEnd).toHaveBeenCalledExactlyOnceWith({ message: null });
    expect(vi.getTimerCount()).toBe(0);
  });

  const sleep = async (ms: number): Promise<void> => {
    vi.setSystemTime(Date.now() + ms);
    await wait(1_000);
  };
  const slept = { state: 'error', message: MSG_SLEPT };

  it('a computer that slept during the pause ends the meeting', async () => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS);
    await sleep(6 * MINUTE);
    expect(t.svc.status()).toEqual(slept);
  });

  it.each([6 * MINUTE, SILENCE_PAUSE_MS])(
    'a computer that slept %i ms while a source listened is not paused: its meeting ends',
    async (ms) => {
      const t = await rig();
      await sleep(ms);
      expect(t.svc.status()).toEqual(slept);
    },
  );

  it('a computer that slept with every source off does not end the meeting', async () => {
    const t = await rig();
    t.svc.setSource(OVERLAY, 'pc', false);
    t.svc.setSource(OVERLAY, 'mic', false);
    await sleep(3 * 60 * MINUTE);
    expect(t.svc.status().state).toBe('listening');
    expect(t.svc.status().paused).toBeUndefined();
  });

  it('a clock moved on by less than a sleep is no quiet time', async () => {
    const t = await rig();
    await wait(MINUTE);
    await sleep(4 * MINUTE);
    await wait(SILENCE_PAUSE_MS - MINUTE - 2_000);
    expect(t.svc.status().paused).toBeUndefined();
  });

  it('a source switched on right after a sleep, while another listened, ends the meeting and opens nothing', async () => {
    const t = await rig();
    t.svc.setSource(OVERLAY, 'mic', false);
    vi.setSystemTime(Date.now() + 6 * MINUTE);
    t.svc.setSource(OVERLAY, 'mic', true);
    await wait(0);
    expect(t.svc.status()).toEqual(slept);
    expect(t.service.tries).toEqual(['pc', 'mic']);
  });

  it('going on right after a sleep ends the meeting and opens nothing', async () => {
    const t = await rig();
    await wait(SILENCE_PAUSE_MS);
    vi.setSystemTime(Date.now() + 6 * MINUTE);
    t.svc.setSource(OVERLAY, 'pc', true);
    await wait(0);
    expect(t.svc.status()).toEqual(slept);
    expect(t.service.tries).toEqual(['pc', 'mic']);
  });
});

describe('a paused meeting through the account', () => {
  it('asks for no pass and reports no minute until it goes on', async () => {
    const passes = {
      token: vi.fn(async () => ({ token: 't', tag: 'x', sessionId: 's' })),
      minute: vi.fn(async () => 'continue' as const),
    };
    const inner = {
      id: 'p',
      name: 'p',
      openWithGrant: async () => ({ sendAudio: () => true, close: () => {} }),
    } as unknown as SttProvider;
    const provider = accountListening(inner, passes, { meetingId: 'm' });
    const t = setup({ sttProvider: () => provider, takeAgreement: () => note({ microphone: true }) });
    await t.svc.start(OVERLAY);
    await wait(SILENCE_PAUSE_MS);
    expect(t.svc.status().paused?.sources).toEqual(['pc', 'mic']);
    passes.token.mockClear();
    passes.minute.mockClear();
    await wait(10 * REPORT_EVERY_MS);
    expect(passes.token).not.toHaveBeenCalled();
    expect(passes.minute).not.toHaveBeenCalled();
    t.svc.setSource(OVERLAY, 'pc', true);
    await wait(REPORT_EVERY_MS);
    expect(passes.token).toHaveBeenCalledOnce();
    expect(passes.minute).toHaveBeenCalled();
    t.svc.stop();
  });
});
