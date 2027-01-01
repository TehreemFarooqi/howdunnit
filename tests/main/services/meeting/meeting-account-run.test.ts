import { describe, expect, it, vi } from 'vitest';
import { PlanRefusedError } from '../../../../src/main/ipc/user-facing-error';
import type { AccountRun } from '../../../../src/main/services/account/run-log';
import type { askQuestion } from '../../../../src/main/services/ask/ask';
import { meetingAsk } from '../../../../src/main/services/meeting/meeting-ask';
import { MSG_NOTHING_HEARD } from '../../../../src/main/services/meeting/meeting-types';
import type { MeetingDeps } from '../../../../src/main/services/meeting/meeting';
import { LISTEN_SENTENCES, ListenRefusal } from '../../../../src/shared/account-reasons';
import { OVERLAY, setup } from '../../../helpers/meeting-service';

// One account run for a meeting: its number opens the listening and goes with every call made for it, and its report
// counts what the meeting counted.

function rig(over: Partial<MeetingDeps> = {}, open?: Parameters<typeof setup>[1]) {
  const runs: Array<AccountRun & { refused: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }> = [];
  const startRun = vi.fn((projectId: string) => {
    const run = {
      tag: { kind: 'meeting' as const, id: `run-${runs.length}`, project: projectId },
      refused: vi.fn(),
      end: vi.fn(),
    };
    runs.push(run);
    return run;
  });
  const sttProvider = vi.fn();
  const warmCache = vi.fn();
  const questionCall = vi.fn(async () => ({ ok: false as const, reason: 'failed' as const }));
  const t = setup({ startRun, warmCache, questionCall, autoAnswer: () => true, ...over }, open);
  const provider = t.deps.sttProvider();
  sttProvider.mockReturnValue(provider);
  t.deps.sttProvider = sttProvider;
  return { ...t, runs, startRun, sttProvider, warmCache, questionCall };
}

describe('the account run of a meeting', () => {
  it('is made once at the start, and its number opens the listening, the warm-up and the question check', async () => {
    const t = rig();
    await t.svc.start(OVERLAY);
    expect(t.startRun).toHaveBeenCalledExactlyOnceWith('p1');
    expect(t.sttProvider).toHaveBeenCalledExactlyOnceWith('run-0');
    expect(t.warmCache).toHaveBeenCalledExactlyOnceWith('p1', expect.anything(), t.runs[0]);
    expect(t.svc.accountRun()).toBe(t.runs[0]);
    t.handlers().onTurn({ kind: 'end', turnIndex: 0, text: 'where are the jobs claimed in the queue?' });
    await vi.waitFor(() => expect(t.questionCall).toHaveBeenCalled());
    expect(t.questionCall).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), t.runs[0]);
  });

  it('that cannot be made starts no meeting, and the person is told why', async () => {
    const t = rig();
    t.startRun.mockImplementation(() => {
      throw new PlanRefusedError('not saved');
    });
    expect(await t.svc.start(OVERLAY)).toEqual({ ok: false, message: 'not saved' });
    expect(t.sttProvider).not.toHaveBeenCalled();
    expect(t.svc.status()).toMatchObject({ state: 'error', message: 'not saved' });
  });

  it('is reported once at the end with its counts, and the next meeting has another', async () => {
    const t = rig();
    await t.svc.start(OVERLAY);
    t.handlers().onTurn({ kind: 'end', turnIndex: 0, text: 'we should look at the queue' });
    t.svc.beginAsk('manual').noteAnswer({ coverage: null, topicIds: [], text: 'a', notFound: false });
    t.svc.beginAsk('auto').noteAnswer({ coverage: null, topicIds: [], text: 'a', notFound: false });
    t.svc.stop();
    t.svc.stop();
    expect(t.runs[0].end).toHaveBeenCalledExactlyOnceWith({
      outcome: 'done',
      sizes: { turns: 1, answersAuto: 1, answersAsked: 1, answersDropped: 0 },
    });
    expect(t.svc.accountRun()).toBeNull();
    await t.svc.start(OVERLAY);
    expect(t.runs[1].tag.id).not.toBe(t.runs[0].tag.id);
  });

  it('that was refused listening is told the code and ends as failed', async () => {
    const t = rig({}, async () => {
      throw new ListenRefusal('allowance_used');
    });
    await t.svc.start(OVERLAY);
    expect(t.runs[0].refused).toHaveBeenCalledWith('account:allowance_used');
    expect(t.runs[0].end).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'failed' }));
    expect(t.svc.status().message).not.toBe(MSG_NOTHING_HEARD);
  });

  it('that was refused listening in the middle is told the code', async () => {
    const t = rig();
    await t.svc.start(OVERLAY);
    t.handlers().onRefused!('allowance_used');
    expect(t.runs[0].refused).toHaveBeenCalledWith('account:allowance_used');
    expect(t.runs[0].end).toHaveBeenCalledTimes(1);
  });

  it.each(['at the start', 'in the middle'] as const)(
    'that another meeting took over %s ends as done, with the code and the sentence for it',
    async (when) => {
      const t = rig(
        {},
        when === 'at the start'
          ? async () => {
              throw new ListenRefusal('meeting_elsewhere');
            }
          : undefined,
      );
      await t.svc.start(OVERLAY);
      if (when === 'in the middle') t.handlers().onRefused!('meeting_elsewhere');
      expect(t.runs[0].refused).toHaveBeenCalledWith('account:meeting_elsewhere');
      expect(t.runs[0].end).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'done' }));
      expect(t.svc.status()).toMatchObject({ state: 'error', message: LISTEN_SENTENCES.meeting_elsewhere });
    },
  );

  it('gives an early answer the run, and counts one that is dropped', async () => {
    const cancel = vi.fn();
    const startEarlyAnswer = vi.fn(() => ({ attach: vi.fn(async () => true), cancel }));
    const t = rig({
      startEarlyAnswer,
      questionCall: async () => ({ ok: true, result: { kind: 'question' as const, text: 'Where are jobs claimed?' } }),
    });
    await t.svc.start(OVERLAY);
    t.handlers().onTurn({ kind: 'eager', turnIndex: 0, text: 'where are the jobs claimed in the queue' });
    await vi.waitFor(() => expect(startEarlyAnswer).toHaveBeenCalled());
    expect(startEarlyAnswer).toHaveBeenCalledWith(expect.objectContaining({ account: t.runs[0] }));
    t.handlers().onTurn({ kind: 'resumed', turnIndex: 0, text: 'where are the jobs claimed in the queue and' });
    expect(cancel).toHaveBeenCalled();
    t.svc.stop();
    expect(t.runs[0].end.mock.calls[0][0].sizes).toMatchObject({ answersDropped: 1 });
  });

  it('goes with the answer to what was heard', async () => {
    const t = rig({ autoAnswer: () => false });
    await t.svc.start(OVERLAY);
    t.handlers().onTurn({ kind: 'end', turnIndex: 0, text: 'where are the jobs claimed' });
    const ask = vi.fn(async (_args: Parameters<typeof askQuestion>[0]) => undefined);
    await meetingAsk({ isDestroyed: () => false, send: vi.fn() } as never, 1, {
      meeting: t.svc,
      activeProject: () => 'p1',
      stream: (async (_wc: unknown, _q: unknown, d: { ask: typeof ask }) => {
        await d.ask({ projectId: 'p1', question: 'q', heard: ['q'], sink: {} as never });
        return { kind: 'superseded' };
      }) as never,
      ask: ask as never,
      cancelRunning: () => undefined,
    });
    expect(ask.mock.calls[0][0].account).toBe(t.runs[0]);
  });
});
