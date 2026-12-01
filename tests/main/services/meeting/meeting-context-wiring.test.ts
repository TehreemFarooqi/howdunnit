import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MeetingService, MeetingDeps } from '../../../../src/main/services/meeting/meeting';
import type { SttHandlers, SttSession } from '../../../../src/main/services/stt/provider';
import { OVERLAY, note, setup as buildService } from '../../../helpers/meeting-service';

async function setup(over: Partial<MeetingDeps> = {}) {
  const handlers: SttHandlers[] = [];
  const session = (): SttSession => ({ sendAudio: vi.fn(() => true), close: vi.fn() });
  const { svc, deps } = buildService(
    {
      takeAgreement: () => note({ microphone: true }),
      topicSearch: vi.fn(() => []),
      ...over,
    },
    async (h: SttHandlers) => (handlers.push(h), session()),
  );
  await svc.start(OVERLAY);
  const others = (i: number, text: string, kind: 'start' | 'update' | 'end' = 'end') =>
    handlers[0].onTurn({ kind, turnIndex: i, text });
  const you = (i: number, text: string, kind: 'start' | 'update' | 'end' = 'end') =>
    handlers[1].onTurn({ kind, turnIndex: i, text });
  return { svc, deps, others, you, handlers };
}

afterEach(() => vi.restoreAllMocks());

describe('every turn that ends reaches the working context', () => {
  it('a final turn of the other side reaches the topic search for the meeting project', async () => {
    const s = await setup();
    s.others(0, 'the queue holds pending jobs');
    expect(s.deps.topicSearch).toHaveBeenCalledWith('the queue holds pending jobs', 'p1');
  });

  it('a turn still being spoken does not reach it', async () => {
    const s = await setup();
    s.others(0, 'how do workers claim jobs', 'update');
    expect(s.deps.topicSearch).not.toHaveBeenCalled();
  });

  it('a microphone turn dropped as the speakers echo never reaches it', async () => {
    const search = vi.fn(() => []);
    const s = await setup({ topicSearch: search });
    s.others(0, 'we should check the lease timeout and the backoff first');
    expect(search).toHaveBeenCalledTimes(1);
    s.you(0, 'we should check the lease timeout and the backoff first');
    expect(search).toHaveBeenCalledTimes(1); // dropped as an echo
    s.you(1, 'I would rather read the retry code before deciding anything');
    expect(search).toHaveBeenCalledTimes(2); // a real reply does reach it
  });

  it('a failing topic search never breaks the meeting', async () => {
    const s = await setup({
      topicSearch: () => {
        throw new Error('index gone');
      },
    });
    expect(() => s.others(0, 'how do workers claim jobs')).not.toThrow();
    expect(s.svc.status().state).toBe('listening');
  });
});

describe('gaps', () => {
  const answer = (o: Partial<Parameters<MeetingService['noteAnswer']>[0]> = {}) => ({
    coverage: 'covered' as const,
    topicIds: ['alpha', 'beta'],
    text: 'Workers claim jobs.',
    notFound: false,
    ...o,
  });

  it('a thin or empty-coverage answer records one gap with its topics; a covered one records none', async () => {
    const s = await setup();
    s.svc.noteAnswer(answer());
    expect(s.svc.gaps()).toEqual({ total: 0, answers: 1, byTopic: {} });
    s.svc.noteAnswer(answer({ coverage: 'thin' }));
    expect(s.svc.gaps()).toEqual({ total: 1, answers: 2, byTopic: { alpha: 1, beta: 1 } });
    s.svc.noteAnswer(answer({ coverage: 'none', topicIds: ['gamma'] }));
    expect(s.svc.gaps()).toEqual({ total: 2, answers: 3, byTopic: { alpha: 1, beta: 1, gamma: 1 } });
  });

  it('a NOT_FOUND answer is a gap of its own, and what the text says never makes one', async () => {
    const s = await setup();
    s.svc.noteAnswer(answer({ text: '', notFound: true }));
    s.svc.noteAnswer(answer({ text: "The excerpts I have don't show how the timeout is chosen." }));
    s.svc.noteAnswer(answer({ text: "We retry failed jobs. I couldn't find how long it waits between tries." }));
    expect(s.svc.gaps().total).toBe(1);
    expect(s.svc.gaps().answers).toBe(3);
  });

  it('a no-notes answer is not a gap', async () => {
    const s = await setup();
    s.svc.noteAnswer(answer({ coverage: 'no-notes' }));
    s.svc.noteAnswer(answer({ coverage: null }));
    expect(s.svc.gaps().total).toBe(0);
    expect(s.svc.gaps().answers).toBe(2);
  });

  it('thin coverage counts once even when the answer is also NOT_FOUND', async () => {
    const s = await setup();
    s.svc.noteAnswer(answer({ coverage: 'thin', notFound: true }));
    expect(s.svc.gaps().total).toBe(1);
  });

  it('records nothing once the meeting is over', async () => {
    const s = await setup();
    s.svc.stop();
    s.svc.noteAnswer(answer({ coverage: 'thin' }));
    expect(s.svc.gaps()).toEqual({ total: 0, answers: 0, byTopic: {} });
  });
});

describe('an answer is counted by the meeting that began the ask', () => {
  const report = { coverage: 'thin' as const, topicIds: ['alpha'], text: 'x', notFound: false };

  it('counts an answer that finishes inside the meeting that began it', async () => {
    const s = await setup();
    s.svc.beginAsk().noteAnswer(report);
    expect(s.svc.gaps()).toEqual({ total: 1, answers: 1, byTopic: { alpha: 1 } });
  });

  it('an answer that finishes after that meeting stopped and a new one started is counted in neither', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const s = await setup();
    const ask = s.svc.beginAsk();
    s.svc.stop();
    expect((await s.svc.start(OVERLAY)).ok).toBe(true);
    ask.noteAnswer(report);
    expect(s.svc.status().state).toBe('listening');
    expect(s.svc.gaps()).toEqual({ total: 0, answers: 0, byTopic: {} });
  });

  it('an answer that finishes after the meeting stopped is not counted', async () => {
    const s = await setup();
    const ask = s.svc.beginAsk();
    s.svc.stop();
    ask.noteAnswer(report);
    expect(s.svc.gaps()).toEqual({ total: 0, answers: 0, byTopic: {} });
  });
});

describe('the end of a meeting', () => {
  it('stopping logs one numbers-only line, once, and clears the context', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) =>
      vi.spyOn(console, k).mockImplementation(() => undefined),
    );
    const s = await setup();
    s.svc.noteAnswer({ coverage: 'thin', topicIds: ['alpha-topic-id'], text: 'x', notFound: false });
    s.svc.noteAnswer({ coverage: 'covered', topicIds: ['alpha-topic-id'], text: 'x', notFound: false });
    s.others(0, 'secret words about claiming jobs');
    s.svc.stop();
    s.svc.stop();
    const lines = spies.flatMap((sp) => sp.mock.calls.map((c) => String(c[0])));
    expect(lines.filter((l) => l.startsWith('[meeting] answers'))).toEqual(['[meeting] answers: 2, gaps: 1']);
    expect(JSON.stringify(spies.map((sp) => sp.mock.calls))).not.toMatch(/alpha-topic-id|secret words/);
    expect(s.svc.gaps()).toEqual({ total: 0, answers: 0, byTopic: {} });
    expect(s.svc.activeTopic()).toEqual({ ids: [], titles: [] });
  });

  it('a meeting that ends by an error or a closed socket logs it too', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const s = await setup();
    s.svc.noteAnswer({ coverage: 'covered', topicIds: [], text: 'x', notFound: false });
    (s.handlers[0] as unknown as { onClose(): void }).onClose();
    expect(s.svc.status().state).toBe('error');
    expect(spy.mock.calls.map((c) => String(c[0]))).toEqual(['[meeting] answers: 1, gaps: 0']);
  });

  it('a meeting with no answers logs nothing about answers', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const s = await setup();
    s.others(0, 'how do workers claim jobs');
    s.svc.stop();
    expect(spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('answers'))).toEqual([]);
  });
});
