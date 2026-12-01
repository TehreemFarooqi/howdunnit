import { describe, expect, it, vi } from 'vitest';
import type { MeetingDeps } from '../../../../src/main/services/meeting/meeting';
import type { SttProvider } from '../../../../src/main/services/stt/provider';
import { OVERLAY, note as agreement, setup as buildService } from '../../../helpers/meeting-service';

// The request that loads the answering provider's cache when a meeting starts, as the meeting service makes it.

function setup(
  over: Partial<MeetingDeps> = {},
  note: { destination: string; autoAnswer?: boolean } = { destination: 'anthropic' },
) {
  const warmCache = vi.fn<(projectId: string, signal: AbortSignal) => Promise<void>>(async () => undefined);
  const h = buildService({
    takeAgreement: () => agreement({ autoAnswer: note.autoAnswer ?? false, destination: note.destination }),
    answerDestination: () => 'anthropic',
    now: () => 0,
    warmCache,
    ...over,
  });
  return { svc: h.svc, warmCache, handlers: h.handlers };
}

describe('the cache request at meeting start', () => {
  it("is made once, for the meeting's project, after the meeting is listening, and carries no speech", async () => {
    const s = setup();
    expect(s.warmCache).not.toHaveBeenCalled();
    await s.svc.start(OVERLAY);
    expect(s.warmCache).toHaveBeenCalledOnce();
    expect(s.warmCache.mock.calls[0][0]).toBe('p1');
    expect(s.warmCache.mock.calls[0]).toHaveLength(2); // the project and a signal: nothing else, so nothing heard
    s.handlers().onTurn({ kind: 'end', turnIndex: 0, text: 'Where is the queue handled' });
    s.svc.setSource(OVERLAY, 'pc', false);
    s.svc.setSource(OVERLAY, 'pc', true);
    expect(s.warmCache).toHaveBeenCalledOnce();
  });

  it('is not made when the answer destination cannot be read: a destination that cannot be named is not the agreed one', async () => {
    const s = setup({
      answerDestination: () => {
        throw new Error('settings unreadable');
      },
    });
    expect((await s.svc.start(OVERLAY)).ok).toBe(true);
    expect(s.warmCache).not.toHaveBeenCalled();
  });

  it('is never made when the start is refused: no agreement, wrong project, no key, no speech connection', async () => {
    const none = setup({ takeAgreement: () => null });
    await none.svc.start(OVERLAY);
    const other = setup({ activeProject: () => 'p2' });
    await other.svc.start(OVERLAY);
    const nokey = setup({ hasKey: () => false });
    await nokey.svc.start(OVERLAY);
    const down = setup({
      sttProvider: () => ({ open: async () => Promise.reject(new Error('no')) }) as unknown as SttProvider,
    });
    await down.svc.start(OVERLAY);
    for (const x of [none, other, nokey, down]) expect(x.warmCache).not.toHaveBeenCalled();
  });

  it('is not made when the answer destination is no longer the one the agreement named', async () => {
    const s = setup({}, { destination: 'openai' });
    await s.svc.start(OVERLAY);
    expect(s.warmCache).not.toHaveBeenCalled();
  });

  it('is stopped when the meeting ends', async () => {
    const s = setup();
    await s.svc.start(OVERLAY);
    const signal = s.warmCache.mock.calls[0][1];
    expect(signal.aborted).toBe(false);
    s.svc.stop();
    expect(signal.aborted).toBe(true);
  });

  it('a failure, a rejection or a throw changes nothing: the meeting is listening', async () => {
    for (const warmCache of [
      vi.fn(async () => Promise.reject(new Error('boom'))),
      vi.fn(() => {
        throw new Error('boom');
      }),
    ]) {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const s = setup({ warmCache: warmCache as never });
      const r = await s.svc.start(OVERLAY);
      expect(r.ok).toBe(true);
      expect(s.svc.status().state).toBe('listening');
    }
  });

  it('is made whether or not automatic answers are on', async () => {
    const on = setup({}, { destination: 'anthropic', autoAnswer: true });
    await on.svc.start(OVERLAY);
    expect(on.warmCache).toHaveBeenCalledOnce();
  });
});
