import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeMeetingApi } from '../../../helpers/meeting-fakes';
import { setup } from '../../../helpers/meeting-service';
import { MSG_CHOOSE_PROJECT } from '../../../../src/main/services/meeting/meeting-ask';
import { MSG_NOTHING_HEARD } from '../../../../src/main/services/meeting/meeting-types';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return [];
    }
  },
  dialog: {},
  shell: {},
  clipboard: {},
  safeStorage: {},
}));

async function load() {
  return import('../../../../src/main/services/meeting/meeting-ask');
}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const wc = () => ({ id: 1, isDestroyed: () => false, send: vi.fn() });

function base(over: Record<string, unknown> = {}) {
  const firstToken = vi.fn();
  return {
    firstToken,
    meeting: {
      ...fakeMeetingApi(),
      status: vi.fn(() => ({ state: 'listening' as const })),
      askInput: vi.fn(() => ({ query: 'where is claimJobs', heard: ['Others: where is claimJobs'] })),
      beginAsk: vi.fn((_trigger?: string, _startedAt?: number) => ({ firstToken, noteAnswer: vi.fn() })),
      topicSettled: vi.fn(() => Promise.resolve()),
      ...over,
    },
    activeProject: vi.fn(() => 'abc123'),
    stream: vi.fn(async (_wc: unknown, _o: unknown, _d: unknown) => ({ kind: 'superseded' as const })),
    ask: vi.fn(async (_a: unknown) => undefined),
  };
}

afterEach(() => vi.useRealTimers());

describe('meetingAsk waits for the topic tracker', () => {
  it('takes the heard input only after the tracker has settled', async () => {
    const { meetingAsk } = await load();
    let settle!: () => void;
    const d = base({ topicSettled: vi.fn(() => new Promise<void>((r) => (settle = r))) });
    const asked = meetingAsk(wc() as never, 1, d as never);
    await flush();
    expect(d.meeting.askInput).not.toHaveBeenCalled();
    settle();
    await asked;
    expect(d.meeting.askInput).toHaveBeenCalledOnce();
    expect(d.stream).toHaveBeenCalledOnce();
  });

  it('goes on after its wait when the tracker does not settle', async () => {
    vi.useFakeTimers();
    const { meetingAsk, TOPIC_WAIT_MS } = await load();
    const d = base({ topicSettled: vi.fn(() => new Promise<void>(() => undefined)) });
    const asked = meetingAsk(wc() as never, 1, d as never);
    await vi.advanceTimersByTimeAsync(TOPIC_WAIT_MS - 1);
    expect(d.meeting.askInput).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    await asked;
    expect(d.meeting.askInput).toHaveBeenCalledOnce();
  });

  it('goes on when the tracker fails to settle by rejecting, and when the tracker throws', async () => {
    const { meetingAsk } = await load();
    const rejecting = base({ topicSettled: vi.fn(() => Promise.reject(new Error('x'))) });
    await meetingAsk(wc() as never, 1, rejecting as never);
    expect(rejecting.stream).toHaveBeenCalledOnce();
    const none = base({
      topicSettled: vi.fn(() => {
        throw new Error('x');
      }),
    });
    await meetingAsk(wc() as never, 1, none as never);
    expect(none.stream).toHaveBeenCalledOnce();
    expect(none.meeting.beginAsk).toHaveBeenCalledWith('manual'); // exactly as before
  });

  it('does not wait at all, not even one turn of the event loop, when the tracker throws', async () => {
    const { meetingAsk } = await load();
    const none = base({
      topicSettled: vi.fn(() => {
        throw new Error('x');
      }),
    });
    const asked = meetingAsk(wc() as never, 1, none as never);
    expect(none.meeting.askInput).toHaveBeenCalledOnce(); // taken in the same turn the call was made
    await asked;
  });

  it('every check still happens after the wait: no heard text, no project', async () => {
    const { meetingAsk } = await load();
    const d = base();
    d.meeting.askInput.mockReturnValueOnce(null as never);
    await expect(meetingAsk(wc() as never, 1, d as never)).resolves.toEqual({
      kind: 'error',
      message: MSG_NOTHING_HEARD,
      reason: 'nothing-heard',
    });
    d.activeProject.mockReturnValueOnce(null as never);
    await expect(meetingAsk(wc() as never, 1, d as never)).rejects.toThrow(MSG_CHOOSE_PROJECT);
  });

  it('starts the latency clock before the wait', async () => {
    const { meetingAsk } = await load();
    const clock = { t: 1000 };
    let settle!: () => void;
    const d = base({ topicSettled: vi.fn(() => new Promise<void>((r) => (settle = r))) });
    const asked = meetingAsk(wc() as never, 1, { ...d, now: () => clock.t } as never);
    clock.t = 1120;
    settle();
    await asked;
    expect(d.meeting.beginAsk).toHaveBeenCalledWith('manual', 1000);
  });

  it('the service counts from the earlier time, so the logged latency includes the wait', async () => {
    const clock = { t: 5000 };
    const recordLatency = vi.fn();
    const { svc, handlers } = setup({ now: () => clock.t, recordLatency });
    await svc.start(7);
    handlers().onTurn({ kind: 'end', turnIndex: 0, text: 'where is claimJobs' });
    const startedAt = clock.t;
    clock.t += 120; // the wait
    const timing = svc.beginAsk('auto', startedAt);
    clock.t += 300; // lookup and first token
    timing.firstToken();
    expect(recordLatency).toHaveBeenCalledWith(420, 'auto');
  });

  it("a second Ask during the first one's wait wins; the first leaves no answer running or shown", async () => {
    const { meetingAsk } = await load();
    const { streamAsk } = await import('../../../../src/main/services/ask/ask-stream');
    const { askTracker } = await import('../../../../src/main/services/ask/ask-tracker');
    let settle!: () => void;
    const gate = new Promise<void>((r) => (settle = r));
    const d = base({ topicSettled: vi.fn(() => gate) });
    const target = wc();
    const started: number[] = [];
    let releaseFirst!: () => void;
    const firstHold = new Promise<void>((r) => (releaseFirst = r));
    const ask = vi.fn(async (a: { question: string; sink: { delta(t: string): void; done(x: unknown): void } }) => {
      started.push(started.length + 1);
      if (started.length === 1) await firstHold; // the first answer is slow
      a.sink.delta(`text ${started.length}`);
      a.sink.done({ usage: null, text: `text ${started.length}`, notFound: null, references: [] });
    });
    const deps = (): never => ({ ...d, stream: streamAsk, ask }) as never;
    const first = meetingAsk(target as never, 1, deps());
    const second = meetingAsk(target as never, 2, deps());
    await flush();
    expect(ask).not.toHaveBeenCalled(); // both are still waiting
    settle();
    await flush();
    expect(ask).toHaveBeenCalledTimes(2); // as with two quick Asks today: both begin, the later replaces the earlier
    releaseFirst();
    const [o1, o2] = await Promise.all([first, second]);
    expect(o1).toEqual({ kind: 'superseded' });
    expect(o2.kind).toBe('done');
    // The heard question is sent to the window before each answer starts, with its own request id; no answer event of the first reached it.
    const answerEvents = target.send.mock.calls.filter((c) => c[0] !== 'answer:question');
    expect(new Set(answerEvents.map((c) => (c[1] as { requestId: number }).requestId))).toEqual(new Set([2])); // nothing of the first reached the window
    expect(askTracker.hasRequestFrom(target as never)).toBe(false);
  });
});
