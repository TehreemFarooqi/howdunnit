import { describe, expect, it, vi } from 'vitest';
import { ListenRefusal, type ListenReason } from '../../../../src/shared/account-reasons';
import { accountListening, type Passes, type Timers } from '../../../../src/main/services/stt/account-listening';
import type { SttGrant, SttHandlers, SttProvider } from '../../../../src/main/services/stt/provider';

const MEETING = '0b6f8a7e-3c1d-4f5a-9e2b-7d4c1a2b3c4d';
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function rig(minuteReply: () => Promise<'continue' | ListenReason> = async () => 'continue') {
  const ticks: Array<() => void> = [];
  const stopped = vi.fn();
  const timers: Timers = {
    every: (_ms, fn) => {
      ticks.push(fn);
      return stopped;
    },
  };
  const grants: SttGrant[] = [];
  const innerHandlers: SttHandlers[] = [];
  const session = { sendAudio: vi.fn(() => true), close: vi.fn() };
  const inner = {
    id: 'deepgram',
    name: 'Deepgram',
    displayName: 'Deepgram (Flux)',
    needsApiKey: true,
    verify: vi.fn(),
    open: vi.fn(),
    openWithGrant: vi.fn(async (g: SttGrant, h: SttHandlers) => {
      grants.push(g);
      innerHandlers.push(h);
      return session;
    }),
  } as unknown as SttProvider;
  let n = 0;
  const passes: Passes = {
    token: vi.fn(async () => ({ token: `pass-${++n}`, tag: 'tag_1', sessionId: `session-${n}` })),
    minute: vi.fn(minuteReply),
  };
  const handlers = { onTurn: vi.fn(), onClose: vi.fn(), onRefused: vi.fn() };
  const provider = accountListening(inner, passes, { meetingId: MEETING, timers });
  const tick = async () => {
    for (const t of ticks) t();
    await flush();
  };
  return { provider, inner, passes, grants, innerHandlers, session, handlers, tick, stopped };
}

describe('listening through the account', () => {
  it('asks a pass for the stream of this meeting and opens with it, never with a key', async () => {
    const r = rig();
    expect(r.provider.needsApiKey).toBe(false);
    await r.provider.open(r.handlers, 'mic');
    expect(r.passes.token).toHaveBeenCalledWith(MEETING, 'mic');
    expect(r.grants).toEqual([{ token: 'pass-1', tag: 'tag_1' }]);
    expect(r.inner.open).not.toHaveBeenCalled();
  });

  it('a stream with no name is the PC audio', async () => {
    const r = rig();
    await r.provider.open(r.handlers);
    expect(r.passes.token).toHaveBeenCalledWith(MEETING, 'pc');
  });

  it('a refused pass rejects the open with that refusal, and nothing is opened', async () => {
    const r = rig();
    vi.mocked(r.passes.token).mockRejectedValueOnce(new ListenRefusal('listening_paused'));
    await expect(r.provider.open(r.handlers, 'pc')).rejects.toMatchObject({ reason: 'listening_paused' });
    expect(r.inner.openWithGrant).not.toHaveBeenCalled();
  });

  it('reports a minute for its own session on each tick while open', async () => {
    const r = rig();
    await r.provider.open(r.handlers, 'pc');
    await r.tick();
    await r.tick();
    expect(vi.mocked(r.passes.minute).mock.calls).toEqual([['session-1'], ['session-1']]);
    expect(r.handlers.onRefused).not.toHaveBeenCalled();
  });

  it('a refused report closes the stream, tells the meeting once, and stops reporting', async () => {
    const r = rig(async () => 'allowance_used');
    await r.provider.open(r.handlers, 'pc');
    await r.tick();
    expect(r.session.close).toHaveBeenCalledOnce();
    expect(r.handlers.onRefused).toHaveBeenCalledExactlyOnceWith('allowance_used');
    expect(r.stopped).toHaveBeenCalled();
    await r.tick();
    expect(r.passes.minute).toHaveBeenCalledOnce();
    r.innerHandlers[0]!.onClose('closed'); // the socket's own close after ours says nothing more
    expect(r.handlers.onClose).not.toHaveBeenCalled();
  });

  it('a meeting handler that throws on a refused report leaves no unhandled rejection, and the stream stays ended', async () => {
    const r = rig(async () => 'allowance_used');
    r.handlers.onRefused.mockImplementation(() => {
      throw new Error('handler failed');
    });
    const unhandled: unknown[] = [];
    const seen = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', seen);
    try {
      await r.provider.open(r.handlers, 'pc');
      await r.tick();
      await flush();
      expect(unhandled).toEqual([]);
      expect(r.session.close).toHaveBeenCalledOnce();
      await r.tick();
      expect(r.passes.minute).toHaveBeenCalledOnce();
    } finally {
      process.off('unhandledRejection', seen);
    }
  });

  it('one report at a time: a tick while a report is still on its way sends nothing', async () => {
    let release!: (v: 'continue') => void;
    const r = rig(() => new Promise((res) => (release = res)));
    await r.provider.open(r.handlers, 'pc');
    await r.tick();
    await r.tick();
    expect(r.passes.minute).toHaveBeenCalledOnce();
    release('continue');
    await flush();
    await r.tick();
    expect(r.passes.minute).toHaveBeenCalledTimes(2);
  });

  it('a report that fails outright keeps listening', async () => {
    const r = rig(() => Promise.reject(new Error('boom')));
    await r.provider.open(r.handlers, 'pc');
    await r.tick();
    expect(r.handlers.onRefused).not.toHaveBeenCalled();
    expect(r.session.close).not.toHaveBeenCalled();
  });

  it('our own close, or the service closing, stops the reports', async () => {
    const r = rig();
    const s = await r.provider.open(r.handlers, 'pc');
    s.close();
    expect(r.stopped).toHaveBeenCalledOnce();
    expect(r.session.close).toHaveBeenCalledOnce();
    const r2 = rig();
    await r2.provider.open(r2.handlers, 'pc');
    r2.innerHandlers[0]!.onClose('error');
    expect(r2.stopped).toHaveBeenCalledOnce();
    expect(r2.handlers.onClose).toHaveBeenCalledExactlyOnceWith('error');
  });

  it('a session that closes before the first tick starts no timer', async () => {
    const r = rig();
    let every = 0;
    const timers: Timers = {
      every: () => {
        every += 1;
        return () => undefined;
      },
    };
    vi.mocked(r.inner.openWithGrant!).mockImplementationOnce(async (_g, h) => {
      h.onClose('closed'); // the service closed the socket while it was opening
      return r.session;
    });
    await accountListening(r.inner, r.passes, { meetingId: MEETING, timers }).open(r.handlers, 'pc');
    expect(every).toBe(0);
    expect(r.handlers.onClose).toHaveBeenCalledExactlyOnceWith('closed');
  });

  it('no console line carries the pass', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const r = rig(async () => 'allowance_used');
    await r.provider.open(r.handlers, 'pc');
    await r.tick();
    expect(lines.join('\n')).not.toContain('pass-1');
    vi.restoreAllMocks();
  });

  it('a provider that cannot open with a pass fails the open without asking for one', async () => {
    const r = rig();
    const plain = { ...r.inner, openWithGrant: undefined } as SttProvider;
    await expect(accountListening(plain, r.passes, { meetingId: MEETING }).open(r.handlers)).rejects.toThrow();
    expect(r.passes.token).not.toHaveBeenCalled();
  });
});

describe('the pass is kept nowhere it could leak', () => {
  const PASS = 'pass-1';
  const spyConsole = (lines: string[]) => {
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
  };

  it('a provider that fails to open rejects with a message that does not carry the pass, and starts no timer', async () => {
    const r = rig();
    vi.mocked(r.inner.openWithGrant!).mockRejectedValueOnce(new Error('open-failed'));
    const err = await r.provider.open(r.handlers, 'pc').then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err).toBeInstanceOf(Error);
    expect(String(err?.message) + String(err?.stack)).not.toContain(PASS);
    await r.tick();
    expect(r.passes.minute).not.toHaveBeenCalled();
  });

  it('an unreachable account server rejects the open and opens nothing', async () => {
    const r = rig();
    vi.mocked(r.passes.token).mockRejectedValueOnce(new Error('listen-unreachable'));
    await expect(r.provider.open(r.handlers, 'pc')).rejects.toThrow('listen-unreachable');
    expect(r.inner.openWithGrant).not.toHaveBeenCalled();
  });

  it('a refused report hands the meeting only the code: no pass in what it is told, no console line', async () => {
    const lines: string[] = [];
    spyConsole(lines);
    const r = rig(async () => 'allowance_used');
    await r.provider.open(r.handlers, 'pc');
    await r.tick();
    vi.restoreAllMocks();
    expect(JSON.stringify(vi.mocked(r.handlers.onRefused).mock.calls)).not.toContain(PASS);
    expect(JSON.stringify(vi.mocked(r.handlers.onClose).mock.calls)).not.toContain(PASS);
    expect(lines.join('\n')).not.toContain(PASS);
  });

  it('a failed report writes no console line with the pass either', async () => {
    const lines: string[] = [];
    spyConsole(lines);
    const r = rig(() => Promise.reject(new Error('boom')));
    await r.provider.open(r.handlers, 'pc');
    await r.tick();
    vi.restoreAllMocks();
    expect(lines.join('\n')).not.toContain(PASS);
  });

  it('with no onRefused handler a refused report ends the stream as an error, once', async () => {
    const r = rig(async () => 'listening_paused');
    const handlers = { onTurn: vi.fn(), onClose: vi.fn() };
    await r.provider.open(handlers, 'pc');
    await r.tick();
    expect(handlers.onClose).toHaveBeenCalledExactlyOnceWith('error');
    expect(r.session.close).toHaveBeenCalledOnce();
  });

  it('every open asks for a new pass', async () => {
    const r = rig();
    await r.provider.open(r.handlers, 'pc');
    await r.provider.open(r.handlers, 'mic');
    expect(r.grants.map((g) => g.token)).toEqual(['pass-1', 'pass-2']);
  });
});
