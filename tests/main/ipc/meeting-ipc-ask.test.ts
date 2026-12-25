import { describe, expect, it, vi } from 'vitest';
import { fakeMeetingApi } from '../../helpers/meeting-fakes';
import { MSG_CHOOSE_PROJECT } from '../../../src/main/services/meeting/meeting-ask';
import { MSG_NOTHING_HEARD } from '../../../src/main/services/meeting/meeting-types';

const h = vi.hoisted(() => ({
  on: new Map<string, (e: unknown, ...a: unknown[]) => void>(),
  handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  ipcMain: {
    on: (c: string, f: (e: unknown, ...a: unknown[]) => void) => void h.on.set(c, f),
    handle: (c: string, f: (e: unknown, ...a: unknown[]) => Promise<unknown>) => void h.handle.set(c, f),
  },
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

describe('meetingAsk', () => {
  const wc = { id: 1, isDestroyed: () => false, send: vi.fn() };
  async function load() {
    vi.resetModules();
    return import('../../../src/main/services/meeting/meeting-ask');
  }
  const base = () => {
    const firstToken = vi.fn();
    return {
      firstToken,
      meeting: {
        ...fakeMeetingApi(),
        status: vi.fn(() => ({ state: 'listening' as const })),
        askInput: vi.fn(() => ({ query: 'where is claimJobs', heard: ['we need the queue', 'where is claimJobs'] })),
        beginAsk: vi.fn(() => ({ firstToken })),
        takeAutoInput: vi.fn(
          () =>
            ({ query: 'how does claimJobs retry', heard: ['we need the queue', 'how does claimJobs retry'] }) as {
              query: string;
              heard: string[];
            } | null,
        ),
      },
      activeProject: vi.fn(() => 'abc123'),
      stream: vi.fn(async (_wc: unknown, _o: unknown, _d: unknown) => ({ kind: 'superseded' as const })),
      ask: vi.fn(async (_a: unknown) => undefined),
    };
  };

  it('says so when nothing was heard, when still connecting, when not listening, and when no project is active', async () => {
    const { meetingAsk } = await load();
    const d = base();
    d.meeting.askInput.mockReturnValueOnce(null as never);
    await expect(meetingAsk(wc as never, 1, d as never)).resolves.toEqual({
      kind: 'error',
      message: MSG_NOTHING_HEARD,
      reason: 'nothing-heard',
    });
    d.meeting.askInput.mockReturnValueOnce(null as never);
    d.meeting.status.mockReturnValueOnce({ state: 'starting' } as never);
    await expect(meetingAsk(wc as never, 1, d as never)).rejects.toThrow('Still connecting. Ask again in a moment.');
    d.meeting.askInput.mockReturnValueOnce(null as never);
    d.meeting.status.mockReturnValueOnce({ state: 'idle' } as never);
    await expect(meetingAsk(wc as never, 1, d as never)).rejects.toThrow('No meeting is running.');
    d.activeProject.mockReturnValueOnce(null as never);
    await expect(meetingAsk(wc as never, 1, d as never)).rejects.toThrow(MSG_CHOOSE_PROJECT);
    expect(d.stream).not.toHaveBeenCalled();
  });

  it('a refused Ask stops the answer this window already had running, so it is not left spending unseen (A3)', async () => {
    const { meetingAsk } = await load();
    const d = { ...base(), cancelRunning: vi.fn() };
    d.meeting.askInput.mockReturnValue(null as never);
    await expect(meetingAsk(wc as never, 2, d as never)).resolves.toEqual({
      kind: 'error',
      message: MSG_NOTHING_HEARD,
      reason: 'nothing-heard',
    });
    expect(d.cancelRunning).toHaveBeenCalledTimes(1);
    d.meeting.askInput.mockReturnValue({ query: 'q', heard: ['x'] } as never);
    d.activeProject.mockReturnValueOnce(null as never);
    await expect(meetingAsk(wc as never, 3, d as never)).rejects.toThrow(MSG_CHOOSE_PROJECT);
    expect(d.cancelRunning).toHaveBeenCalledTimes(2);
  });

  it('an accepted Ask does not cancel through the refusal path', async () => {
    const { meetingAsk } = await load();
    const d = { ...base(), cancelRunning: vi.fn() };
    await meetingAsk(wc as never, 4, d as never);
    expect(d.cancelRunning).not.toHaveBeenCalled();
  });

  it('streams the answer for the active project with the heard turns, and times the first token', async () => {
    const { meetingAsk } = await load();
    const d = base();
    await meetingAsk(wc as never, 41, d as never);
    const [target, o, deps] = d.stream.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
      { ask: (a: unknown) => Promise<void> },
    ];
    expect(target).toBe(wc);
    expect(o).toEqual({
      projectId: 'abc123',
      question: 'we need the queue where is claimJobs',
      shown: 'where is claimJobs',
      heard: ['we need the queue', 'where is claimJobs'],
      requestId: 41,
    });
    const sink = { delta: vi.fn(), reference: vi.fn(), done: vi.fn(), error: vi.fn() };
    await deps.ask({ projectId: 'abc123', question: 'q', sink });
    const wrapped = (d.ask.mock.calls[0][0] as { sink: typeof sink }).sink;
    wrapped.delta('first');
    wrapped.delta('second');
    expect(sink.delta).toHaveBeenNthCalledWith(1, 'first');
    expect(sink.delta).toHaveBeenNthCalledWith(2, 'second');
    expect(d.firstToken).toHaveBeenCalledTimes(2); // the service ignores the second call
  });

  it('an automatic answer goes through the same stream and ask as the hotkey, with the detected turn as the query', async () => {
    const { meetingAsk } = await load();
    const d = base();
    await meetingAsk(wc as never, 51, d as never, true);
    expect(d.meeting.takeAutoInput).toHaveBeenCalledOnce();
    expect(d.meeting.askInput).not.toHaveBeenCalled();
    const [target, o, deps] = d.stream.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
      { ask: (a: unknown) => Promise<void>; tracker: unknown },
    ];
    expect(target).toBe(wc);
    expect(o).toEqual({
      projectId: 'abc123',
      question: 'how does claimJobs retry',
      shown: 'how does claimJobs retry',
      heard: ['we need the queue', 'how does claimJobs retry'],
      written: true,
      requestId: 51,
    });
    expect(d.meeting.beginAsk).toHaveBeenCalledOnce();
    const sink = { delta: vi.fn(), reference: vi.fn(), done: vi.fn(), error: vi.fn() };
    await deps.ask({ projectId: 'abc123', question: 'q', sink });
    (d.ask.mock.calls[0][0] as { sink: typeof sink }).sink.delta('first');
    expect(d.firstToken).toHaveBeenCalledOnce();
  });

  it('an automatic answer started at the early signal is attached instead of asked again, with its held words', async () => {
    const { meetingAsk } = await load();
    const d = base();
    const attach = vi.fn(async () => true);
    d.meeting.takeAutoInput.mockReturnValueOnce({
      query: 'how does claimJobs retry',
      heard: ['we need the queue'],
      early: { attach, cancel: vi.fn() },
    } as never);
    await meetingAsk(wc as never, 53, d as never, true);
    const [, , deps] = d.stream.mock.calls[0] as [unknown, unknown, { ask: (a: unknown) => Promise<void> }];
    const sink = { delta: vi.fn(), reference: vi.fn(), done: vi.fn(), error: vi.fn() };
    await deps.ask({ projectId: 'abc123', question: 'q', sink });
    expect(attach).toHaveBeenCalledOnce();
    expect(d.ask).not.toHaveBeenCalled();
    // the first word is still timed, and the answer is still counted, through the same wrapping sink
    (attach.mock.calls[0] as unknown as [{ sink: typeof sink }])[0].sink.delta('first');
    expect(d.firstToken).toHaveBeenCalledOnce();
  });

  it('an early answer that said nothing (another answer replaced it) is asked afresh', async () => {
    const { meetingAsk } = await load();
    const d = base();
    d.meeting.takeAutoInput.mockReturnValueOnce({
      query: 'how does claimJobs retry',
      heard: ['we need the queue'],
      early: { attach: vi.fn(async () => false), cancel: vi.fn() },
    } as never);
    await meetingAsk(wc as never, 54, d as never, true);
    const [, , deps] = d.stream.mock.calls[0] as [unknown, unknown, { ask: (a: unknown) => Promise<void> }];
    await deps.ask({
      projectId: 'abc123',
      question: 'q',
      sink: { delta: vi.fn(), reference: vi.fn(), done: vi.fn(), error: vi.fn() },
    });
    expect(d.ask).toHaveBeenCalledOnce();
  });

  it('an early answer whose destination no longer holds is cancelled and never shown', async () => {
    const { meetingAsk } = await load();
    const d = { ...base(), cancelRunning: vi.fn() };
    const cancel = vi.fn();
    (d.meeting as Record<string, unknown>).autoDestinationHolds = vi.fn(() => false);
    d.meeting.takeAutoInput.mockReturnValueOnce({
      query: 'q',
      heard: ['x'],
      early: { attach: vi.fn(), cancel },
    } as never);
    await expect(meetingAsk(wc as never, 55, d as never, true)).resolves.toEqual({ kind: 'superseded' });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('an automatic answer whose question was taken meanwhile is dropped quietly and stops what this window had running', async () => {
    const { meetingAsk } = await load();
    const d = { ...base(), cancelRunning: vi.fn() };
    d.meeting.takeAutoInput.mockReturnValueOnce(null);
    await expect(meetingAsk(wc as never, 52, d as never, true)).resolves.toEqual({ kind: 'superseded' });
    expect(d.stream).not.toHaveBeenCalled();
    expect(d.cancelRunning).toHaveBeenCalledOnce();
  });

  it('passes the active topic as the working context, for manual and automatic answers', async () => {
    const { meetingAsk } = await load();
    for (const auto of [false, true]) {
      const d = base();
      (d.meeting as Record<string, unknown>).activeTopic = vi.fn(() => ({
        ids: ['claiming', 'billing'],
        titles: ['Claiming jobs', 'Billing'],
      }));
      await meetingAsk(wc as never, 60, d as never, auto);
      expect((d.stream.mock.calls[0][1] as { workingContext?: string[] }).workingContext).toEqual([
        'claiming',
        'billing',
      ]);
    }
  });

  it('passes no working context when there is no topic', async () => {
    const { meetingAsk } = await load();
    const d = base();
    await meetingAsk(wc as never, 61, d as never);
    expect((d.stream.mock.calls[0][1] as Record<string, unknown>).workingContext).toBeUndefined();
    const e = base();
    (e.meeting as Record<string, unknown>).activeTopic = vi.fn(() => ({ ids: [], titles: [] }));
    await meetingAsk(wc as never, 62, e as never);
    expect((e.stream.mock.calls[0][1] as Record<string, unknown>).workingContext).toBeUndefined();
  });

  it('passes no referents with a meeting question, manual or automatic: the question is written out', async () => {
    const { meetingAsk } = await load();
    for (const auto of [false, true]) {
      const d = base();
      (d.meeting as Record<string, unknown>).referents = vi.fn(() => ['lease', 'timeout']);
      await meetingAsk(wc as never, 63, d as never, auto);
      expect(d.stream.mock.calls[0][1]).not.toHaveProperty('referents');
    }
  });

  describe('gaps', () => {
    async function run(
      finish: (
        sink: { delta(t: string): void; reference(r: unknown): void; done(d: unknown): void; error(m: string): void },
        prepared: (p: unknown) => void,
      ) => void,
    ) {
      const { meetingAsk } = await load();
      const d = base();
      const noteAnswer = vi.fn();
      // The count goes through the handle beginAsk gave, which belongs to the meeting that began the ask.
      d.meeting.beginAsk = vi.fn(() => ({ firstToken: d.firstToken, noteAnswer })) as never;
      await meetingAsk(wc as never, 70, d as never);
      const deps = d.stream.mock.calls[0][2] as { ask: (a: unknown) => Promise<void> };
      const sink = { delta: vi.fn(), reference: vi.fn(), done: vi.fn(), error: vi.fn() };
      await deps.ask({ projectId: 'abc123', question: 'q', sink });
      const args = d.ask.mock.calls[0][0] as { sink: typeof sink; onPrepared: (p: unknown) => void };
      finish(args.sink, args.onPrepared);
      return { noteAnswer, sink };
    }

    it('reports the coverage, the chosen topics and the text of a finished answer, and still passes done on', async () => {
      const { noteAnswer, sink } = await run((s, prepared) => {
        prepared({ coverage: 'thin', topicIds: ['a', 'b'] });
        s.done({ usage: null, text: 'Workers claim jobs.', notFound: null, references: [] });
      });
      expect(noteAnswer).toHaveBeenCalledTimes(1);
      expect(noteAnswer).toHaveBeenCalledWith({
        coverage: 'thin',
        topicIds: ['a', 'b'],
        text: 'Workers claim jobs.',
        notFound: false,
      });
      expect(sink.done).toHaveBeenCalledOnce();
    });

    it('a NOT_FOUND answer is reported as not found', async () => {
      const { noteAnswer } = await run((s, prepared) => {
        prepared({ coverage: 'covered', topicIds: ['a'] });
        s.done({ usage: null, text: '', notFound: 'where is it', references: [] });
      });
      expect(noteAnswer).toHaveBeenCalledWith({ coverage: 'covered', topicIds: ['a'], text: '', notFound: true });
    });

    it('a failed answer and a cancelled answer record nothing', async () => {
      const failed = await run((s, prepared) => {
        prepared({ coverage: 'thin', topicIds: ['a'] });
        s.error('The model returned no answer.');
      });
      expect(failed.noteAnswer).not.toHaveBeenCalled();
      const cancelled = await run((_s, prepared) => prepared({ coverage: 'thin', topicIds: ['a'] }));
      expect(cancelled.noteAnswer).not.toHaveBeenCalled();
    });
  });

  it('an automatic answer whose destination changed between hand-out and dispatch is never dispatched', async () => {
    const { meetingAsk } = await load();
    const d = { ...base(), cancelRunning: vi.fn() };
    (d.meeting as Record<string, unknown>).autoDestinationHolds = vi.fn(() => false);
    await expect(meetingAsk(wc as never, 54, d as never, true)).resolves.toEqual({ kind: 'superseded' });
    expect(d.stream).not.toHaveBeenCalled();
    expect(d.ask).not.toHaveBeenCalled();
    expect(d.cancelRunning).toHaveBeenCalledOnce();
  });

  it('an automatic answer whose destination still holds is dispatched', async () => {
    const { meetingAsk } = await load();
    const d = base();
    (d.meeting as Record<string, unknown>).autoDestinationHolds = vi.fn(() => true);
    await meetingAsk(wc as never, 55, d as never, true);
    expect(d.stream).toHaveBeenCalledOnce();
  });

  it('the manual path never consults the auto pin', async () => {
    const { meetingAsk } = await load();
    const d = base();
    const holds = vi.fn(() => false);
    (d.meeting as Record<string, unknown>).autoDestinationHolds = holds;
    await meetingAsk(wc as never, 56, d as never);
    expect(holds).not.toHaveBeenCalled();
    expect(d.stream).toHaveBeenCalledOnce();
  });

  it('an automatic answer with no active project is dropped quietly', async () => {
    const { meetingAsk } = await load();
    const d = { ...base(), cancelRunning: vi.fn() };
    d.activeProject.mockReturnValueOnce(null as never);
    await expect(meetingAsk(wc as never, 53, d as never, true)).resolves.toEqual({ kind: 'superseded' });
    expect(d.stream).not.toHaveBeenCalled();
  });

  it('shares the ask tracker with typed asks, so cancel and supersede cover meeting answers', async () => {
    const { meetingAsk } = await load();
    const { askTracker } = await import('../../../src/main/services/ask/ask-tracker');
    const d = base();
    await meetingAsk(wc as never, 1, d as never);
    expect((d.stream.mock.calls[0][2] as { tracker: unknown }).tracker).toBe(askTracker);
  });

  it('typed asks and meeting asks share the one tracker of the main process', async () => {
    const { meetingAsk } = await load(); // load() resets the modules, so the others are read after it
    const { askTracker } = await import('../../../src/main/services/ask/ask-tracker');
    const { streamAsk } = await import('../../../src/main/services/ask/ask-stream');
    const d = base();
    await meetingAsk(wc as never, 1, d as never);
    expect((d.stream.mock.calls[0][2] as { tracker: unknown }).tracker).toBe(askTracker);
    expect(streamAsk.length).toBe(2); // the tracker is a default, not something each caller must remember to pass
  });
});

describe('ending a meeting ends the meeting answer (A1)', () => {
  const wc = { id: 1, isDestroyed: () => false, send: vi.fn(), once: vi.fn(), removeListener: vi.fn() };

  /** The one answers provider: it blocks before its first token until released, then answers. What it says after a Stop must reach no window. */
  function gatedProvider() {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const caps = { nativeCitations: true, promptCaching: false, streaming: true };
    const provider = {
      displayName: 'x',
      needsApiKey: false,
      capabilities: caps,
      listModels: async () => [],
      verify: async () => ({ ok: true as const }),
      id: 'only',
      async *stream() {
        await gate;
        yield { type: 'delta' as const, text: 'late' };
        yield { type: 'done' as const };
      },
    };
    return { provider, release };
  }

  async function run(kind: 'meeting' | 'typed') {
    vi.resetModules();
    const { meetingAsk, endMeetingAnswer } = await import('../../../src/main/services/meeting/meeting-ask');
    const { streamAsk } = await import('../../../src/main/services/ask/ask-stream');
    const { askTracker } = await import('../../../src/main/services/ask/ask-tracker');
    const { runAnswer } = await import('../../../src/main/services/ask/answer-runner');
    const p = gatedProvider();
    const events: string[] = [];
    const target = { ...wc, send: vi.fn((channel: string) => void events.push(channel)) };
    const ask = async (o: { sink: { delta(t: string): void; done(d: null): void; error(m: string): void } }) => {
      await runAnswer(
        { delta: o.sink.delta, citation: () => undefined, done: () => o.sink.done(null), error: o.sink.error },
        { system: [], documents: [], messages: [{ role: 'user', content: 'q' }], model: 'm', maxTokens: 10 },
        {
          providerId: 'only',
          getProvider: () => p.provider as never,
          contextFor: () => ({ apiKey: null }),
          stallMs: 15_000,
          stallCheckMs: 3_000,
        },
      );
    };
    const meeting = {
      ...fakeMeetingApi(),
      status: () => ({ state: 'listening' as const }),
      askInput: () => ({ query: 'q', heard: ['hello there'] }),
      beginAsk: () => ({ firstToken: () => undefined, noteAnswer: () => undefined }),
    };
    const outcome =
      kind === 'meeting'
        ? meetingAsk(target as never, 5, { meeting, activeProject: () => 'p', stream: streamAsk, ask: ask as never })
        : streamAsk(
            target as never,
            { projectId: 'p', question: 'typed', requestId: 5 },
            { tracker: askTracker, ask: ask as never },
          );
    await new Promise((r) => setTimeout(r, 0));
    return { p, events, outcome, endMeetingAnswer };
  }

  it('Stop while a meeting answer waits on its provider: nothing the provider says afterwards reaches the overlay', async () => {
    const r = await run('meeting');
    r.endMeetingAnswer();
    r.p.release();
    await r.outcome;
    // Only the heard question, sent before the answer started; no answer event follows the Stop.
    expect(r.events).toEqual(['answer:question']);
  });

  it('without the Stop the same provider does answer (the test above would otherwise prove nothing)', async () => {
    const r = await run('meeting');
    r.p.release();
    await r.outcome;
    expect(r.events).toContain('answer:delta');
  });

  it('a typed answer is not cancelled by a meeting ending', async () => {
    const r = await run('typed');
    r.endMeetingAnswer();
    r.p.release();
    await r.outcome;
    expect(r.events).toContain('answer:delta');
  });

  it('does nothing when no meeting answer is running', async () => {
    vi.resetModules();
    const { endMeetingAnswer } = await import('../../../src/main/services/meeting/meeting-ask');
    const cancel = vi.fn();
    endMeetingAnswer({ tracker: { isCurrentRequest: () => true } as never, cancel });
    expect(cancel).not.toHaveBeenCalled();
  });
});
