import { tempDir } from '../../../helpers/temp';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import type { AskMeetingContext } from '../../../../src/main/ipc/ask';
import type { AskDeps } from '../../../../src/main/services/ask/ask';
import { createFixtureProject, type Fixture } from '../../../helpers/fixture-project';
import { markPrepared } from '../../../helpers/mark-prepared';
import { fakeMeetingApi } from '../../../helpers/meeting-fakes';
import type * as QuestionCall from '../../../../src/main/services/meeting/question-call';
import { IPC } from '../../../../src/shared/ipc-contract';
import { MSG_CHOOSE_PROJECT } from '../../../../src/main/services/meeting/meeting-ask';

// The call that writes a question out of the meeting: a typed question must never reach it.
const h = vi.hoisted(() => ({ questionCall: vi.fn() }));
vi.mock('../../../../src/main/services/meeting/question-call', async (importOriginal) => ({
  ...(await importOriginal<typeof QuestionCall>()),
  askQuestionCall: h.questionCall,
}));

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
const wc = () => ({ id: 1, isDestroyed: () => false, send: vi.fn() });

function base(over: Record<string, unknown> = {}) {
  const meeting = {
    ...fakeMeetingApi(),
    status: vi.fn(() => ({ state: 'listening' as const })),
    askInput: vi.fn(() => ({
      query: 'For which one?',
      heard: ['Others: We talked about retries', 'Others: For which one?'],
    })),
    beginAsk: vi.fn((_trigger?: string, _startedAt?: number) => ({ firstToken: vi.fn(), noteAnswer: vi.fn() })),
    writeOutAsk: vi.fn(async (): Promise<string | null> => 'Which retry limit does the worker use?'),
    noteAsked: vi.fn((_q: string) => vi.fn()),
    ...over,
  };
  return {
    meeting,
    activeProject: vi.fn(() => 'abc123'),
    stream: vi.fn(async (_wc: unknown, _o: unknown, _d: unknown) => ({ kind: 'superseded' as const })),
    ask: vi.fn(async (_a: unknown) => undefined),
  };
}

describe('a question counts as answered only when an answer came', () => {
  const ends = {
    done: { stream: async () => ({ kind: 'done' as const, done: {} }), takenBack: false },
    failed: { stream: async () => ({ kind: 'error' as const, message: 'x' }), takenBack: true },
    replaced: { stream: async () => ({ kind: 'superseded' as const }), takenBack: true },
    thrown: { stream: async () => Promise.reject(new Error('x')), takenBack: true },
  };
  it.each(Object.entries(ends))('%s', async (_name, { stream, takenBack }) => {
    const { meetingAsk } = await load();
    const notAnswered = vi.fn();
    const d = { ...base({ noteAsked: () => notAnswered }), stream: vi.fn(stream) };
    await meetingAsk(wc() as never, 1, d as never).catch(() => undefined);
    expect(notAnswered).toHaveBeenCalledTimes(takenBack ? 1 : 0);
  });
});

describe('the Answer key uses the question written out', () => {
  it('answers the written-out question, with the turns heard as they were, and tells the meeting which question it started for', async () => {
    const { meetingAsk } = await load();
    const d = base();
    await meetingAsk(wc() as never, 1, d as never);
    expect(d.stream.mock.calls[0][1]).toMatchObject({
      question: 'Which retry limit does the worker use?',
      heard: ['Others: We talked about retries', 'Others: For which one?'],
    });
    expect(d.meeting.noteAsked).toHaveBeenCalledExactlyOnceWith('Which retry limit does the worker use?');
  });

  it('falls back on the turn as heard when the call gives nothing (a skip, a failure or the time limit)', async () => {
    const { meetingAsk } = await load();
    const d = base({ writeOutAsk: vi.fn(async () => null) });
    await meetingAsk(wc() as never, 1, d as never);
    // The conversation stays in the search text: the last three turns without labels, the turn itself last.
    expect(d.stream.mock.calls[0][1]).toMatchObject({
      question: 'We talked about retries For which one?',
      heard: ['Others: We talked about retries', 'Others: For which one?'],
    });
    expect(d.meeting.noteAsked).toHaveBeenCalledExactlyOnceWith('We talked about retries For which one?');
  });

  it('cuts the fallback from the front to the query limit, so the turn itself is kept', async () => {
    const { meetingAsk } = await load();
    const { MAX_QUERY_CHARS } = await import('../../../../src/main/brain/meeting/transcript');
    const d = base({
      writeOutAsk: vi.fn(async () => null),
      askInput: vi.fn(() => ({
        query: 'the end',
        heard: [
          'Others: ' + 'a'.repeat(500),
          'You: ' + 'b'.repeat(500),
          'Others: ' + 'c'.repeat(100) + ' the end',
          'Others: ignored',
        ].slice(0, 3),
      })),
    });
    await meetingAsk(wc() as never, 1, d as never);
    const q = (d.stream.mock.calls[0][1] as { question: string }).question;
    expect(q).toHaveLength(MAX_QUERY_CHARS);
    expect(q.endsWith('c'.repeat(100) + ' the end')).toBe(true);
    expect(q).not.toContain('Others:');
  });

  it('keeps the written-out question exactly, with no conversation added', async () => {
    const { meetingAsk } = await load();
    const d = base();
    await meetingAsk(wc() as never, 1, d as never);
    expect((d.stream.mock.calls[0][1] as { question: string }).question).toBe('Which retry limit does the worker use?');
  });

  it("answers as heard when the Answer key's call gives nothing", async () => {
    const { meetingAsk } = await load();
    const d = base({ writeOutAsk: vi.fn(async () => null) });
    await meetingAsk(wc() as never, 1, d as never);
    expect(d.stream.mock.calls[0][1]).toMatchObject({ question: 'We talked about retries For which one?' });
  });

  it('tells the answer stream the question the card shows, so a rating carries that and not the turns before it', async () => {
    const { meetingAsk } = await load();
    const fallback = base({ writeOutAsk: vi.fn(async () => null) });
    await meetingAsk(wc() as never, 1, fallback as never);
    expect(fallback.stream.mock.calls[0][1]).toMatchObject({ shown: 'For which one?' });
    const written = base();
    await meetingAsk(wc() as never, 1, written as never);
    expect(written.stream.mock.calls[0][1]).toMatchObject({ shown: 'Which retry limit does the worker use?' });
  });

  it('does not answer when the meeting ended while the question was being written out', async () => {
    const { meetingAsk } = await load();
    const state = { now: 'listening' as 'listening' | 'idle' };
    const d = base({
      status: vi.fn(() => ({ state: state.now })),
      writeOutAsk: vi.fn(async () => {
        state.now = 'idle';
        return 'Which one?';
      }),
    });
    expect(await meetingAsk(wc() as never, 1, d as never)).toEqual({ kind: 'superseded' });
    expect(d.stream).not.toHaveBeenCalled();
    expect(d.meeting.noteAsked).not.toHaveBeenCalled();
  });

  it('keeps the reason of a refusal when the meeting ended while the answer ran, so the window clears the partial text', async () => {
    const { meetingAsk, endMeetingAnswer, MEETING_ENDED } =
      await import('../../../../src/main/services/meeting/meeting-ask');
    const d = base();
    d.stream.mockImplementation(async () => {
      endMeetingAnswer({ tracker: { isCurrentRequest: () => true } as never, cancel: vi.fn() });
      return { kind: 'error' as never, message: 'declined', reason: 'refused' } as never;
    });
    expect(await meetingAsk(wc() as never, 1, d as never)).toEqual({
      kind: 'error',
      message: MEETING_ENDED,
      reason: 'refused',
    });
  });

  it('an automatic answer makes no second call: its question was written out already, and it is noted as answered', async () => {
    const { meetingAsk } = await load();
    const d = base({
      takeAutoInput: vi.fn(() => ({ query: 'Written question?', heard: ['Others: Written question'] })),
    });
    await meetingAsk(wc() as never, 1, d as never, true);
    expect(d.meeting.writeOutAsk).not.toHaveBeenCalled();
    expect(d.stream.mock.calls[0][1]).toMatchObject({ question: 'Written question?' });
    expect(d.meeting.noteAsked).toHaveBeenCalledExactlyOnceWith('Written question?');
  });
});

describe("the bar's card shows the question as the user should read it; the lookup uses the conversation", () => {
  const questionSent = (w: ReturnType<typeof wc>) =>
    w.send.mock.calls.filter((c) => c[0] === 'answer:question').map((c) => (c[1] as { question: string }).question);

  it('on the fallback the card shows the last turn as heard, while the lookup uses the last three turns joined', async () => {
    const { meetingAsk } = await load();
    const d = base({ writeOutAsk: vi.fn(async () => null) });
    const w = wc();
    await meetingAsk(w as never, 1, d as never);
    expect(questionSent(w)).toEqual(['For which one?']);
    expect(d.stream.mock.calls[0][1]).toMatchObject({ question: 'We talked about retries For which one?' });
  });

  it('with a written-out question both are that question', async () => {
    const { meetingAsk } = await load();
    const d = base();
    const w = wc();
    await meetingAsk(w as never, 1, d as never);
    expect(questionSent(w)).toEqual(['Which retry limit does the worker use?']);
    expect(d.stream.mock.calls[0][1]).toMatchObject({ question: 'Which retry limit does the worker use?' });
  });
});

describe('the answer request is told whether the question was written out', () => {
  it('a written-out question of the Answer key and one of an automatic answer are marked written; the fallback turn is not', async () => {
    const { meetingAsk } = await load();
    const key = base();
    await meetingAsk(wc() as never, 1, key as never);
    expect(key.stream.mock.calls[0][1]).toMatchObject({ written: true });
    const auto = base({
      takeAutoInput: vi.fn(() => ({ query: 'Written question?', heard: ['Others: Written question'] })),
    });
    await meetingAsk(wc() as never, 1, auto as never, true);
    expect(auto.stream.mock.calls[0][1]).toMatchObject({ written: true });
    const fallback = base({ writeOutAsk: vi.fn(async () => null) });
    await meetingAsk(wc() as never, 1, fallback as never);
    expect(fallback.stream.mock.calls[0][1]).not.toHaveProperty('written');
    const none = base({ writeOutAsk: vi.fn(async () => null) });
    await meetingAsk(wc() as never, 1, none as never);
    expect(none.stream.mock.calls[0][1]).not.toHaveProperty('written');
  });
});

describe('a second press of the Answer key replaces the first', () => {
  it('the replaced press stops: it makes no answer request, and the press that replaced it makes one', async () => {
    const { meetingAsk } = await load();
    const { ASK_REPLACED } = await import('../../../../src/main/services/meeting/meeting');
    const waiting: Array<(q: string | null | typeof ASK_REPLACED) => void> = [];
    const d = base({
      writeOutAsk: vi.fn(
        () =>
          new Promise<string | null | typeof ASK_REPLACED>((resolve) => {
            waiting.push(resolve);
          }),
      ),
    });
    const first = meetingAsk(wc() as never, 1, d as never);
    const second = meetingAsk(wc() as never, 2, d as never);
    // Both presses first wait for the topic tracker, then reach the question call.
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    waiting[0](ASK_REPLACED); // the service ended the first call because the second press came
    waiting[1]('Which retry limit does the worker use?');
    expect(await first).toEqual({ kind: 'superseded' });
    await second;
    expect(d.stream).toHaveBeenCalledOnce();
    expect(d.stream.mock.calls[0][1]).toMatchObject({
      requestId: 2,
      question: 'Which retry limit does the worker use?',
      written: true,
    });
    expect(d.meeting.noteAsked).toHaveBeenCalledOnce();
  });

  it('a replaced press does not fall back on the turn as heard', async () => {
    const { meetingAsk } = await load();
    const { ASK_REPLACED } = await import('../../../../src/main/services/meeting/meeting');
    const d = base({ writeOutAsk: vi.fn(async () => ASK_REPLACED) });
    expect(await meetingAsk(wc() as never, 1, d as never)).toEqual({ kind: 'superseded' });
    expect(d.stream).not.toHaveBeenCalled();
    expect(d.meeting.noteAsked).not.toHaveBeenCalled();
  });
});

describe('a typed question never makes the question call', () => {
  const MAIN = 1;
  const BAR = 2;
  const A = 'aaaaaaaaaaaaaaaa';
  const B = 'bbbbbbbbbbbbbbbb';
  const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
  const eventFrom = (id: number, page: string) => ({
    sender: { id, isDestroyed: () => false, send: vi.fn() },
    senderFrame: { url: pathToFileURL(join(rendererDir, page, 'index.html')).href, parent: null },
  });
  let fx: Fixture;
  let dbPath: string;
  beforeAll(async () => {
    fx = createFixtureProject(tempDir('ask-typed-'));
    dbPath = join(fx.base, 'index.db');
    await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath, claudeDir: fx.claudeDir });
    markPrepared(dbPath);
  });

  // The whole typed path runs against a prepared project and the stand-in provider: lookup, search, prompt, answer and its end.
  const typedAsk = async (
    sender: ReturnType<typeof eventFrom>,
    sent: string,
    meeting: AskMeetingContext,
  ): Promise<unknown> => {
    vi.resetModules(); // each case registers the channel again
    const handleMod = await import('../../../../src/main/ipc/handle');
    handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
    handleMod.setWindowIds({ main: () => MAIN, bar: () => BAR });
    const { registerAskIpc } = await import('../../../../src/main/ipc/ask');
    const { streamAsk } = await import('../../../../src/main/services/ask/ask-stream');
    const { askQuestion } = await import('../../../../src/main/services/ask/ask');
    const { AskTracker } = await import('../../../../src/main/services/ask/ask-tracker');
    const { runAnswer } = await import('../../../../src/main/services/ask/answer-runner');
    const { fakeProvider } = await import('../../../e2e/app/fake-llm');
    const deps: AskDeps = {
      project: (id) => (id === A ? { path: fx.project } : undefined),
      indexPath: () => dbPath,
      settings: () => ({ llm: { provider: fakeProvider.id, model: 'm', maxTokens: 700 } }),
      capabilities: () => fakeProvider.capabilities,
      cancel: () => {},
      isIndexing: () => false,
      run: (sink, request) =>
        runAnswer(sink, request, {
          providerId: fakeProvider.id,
          getProvider: () => fakeProvider,
          contextFor: () => ({ apiKey: null }),
          stallMs: 15_000,
          stallCheckMs: 3_000,
        }),
    };
    const tracker = new AskTracker();
    registerAskIpc(
      () => meeting,
      (wc, o) => streamAsk(wc, o, { tracker, ask: (q) => askQuestion(q, deps) }),
    );
    const { ipcMain } = await import('electron');
    const registered = vi
      .mocked(ipcMain.handle)
      .mock.calls.filter((c) => c[0] === IPC.askStart)
      .at(-1);
    expect(registered, 'the ask channel is registered').toBeDefined();
    return (registered![1] as (e: unknown, ...a: unknown[]) => Promise<unknown>)(
      sender,
      sent,
      'Why did we choose SKIP LOCKED for the job queue?',
      7,
    );
  };
  const sentChannels = (sender: ReturnType<typeof eventFrom>): unknown[] =>
    sender.sender.send.mock.calls.map((c) => c[0]);

  it('the typed path reaches neither the meeting service nor the call', async () => {
    const from = eventFrom(MAIN, 'app');
    const outcome = await typedAsk(from, A, { overlayId: BAR, state: 'idle', projectId: null });
    expect(outcome).toMatchObject({ kind: 'done' });
    expect(sentChannels(from)).toContain(IPC.evAnswerDone);
    expect(h.questionCall).not.toHaveBeenCalled();
  });

  it('a question typed on the bar during a meeting is answered for the meeting project to its end, without the call', async () => {
    const from = eventFrom(BAR, 'overlay');
    const outcome = await typedAsk(from, B, { overlayId: BAR, state: 'listening', projectId: A });
    expect(outcome).toMatchObject({ kind: 'done' });
    expect(sentChannels(from)).toContain(IPC.evAnswerDone);
    expect(h.questionCall).not.toHaveBeenCalled();
  });
});

describe('the Answer key: what is checked before anything is sent, and which meeting and project it is for', () => {
  it('a press that will be refused makes no question call (nothing heard, no project)', async () => {
    const { meetingAsk } = await load();
    const none = base({ askInput: vi.fn(() => null) });
    await expect(meetingAsk(wc() as never, 1, none as never)).resolves.toMatchObject({ reason: 'nothing-heard' });
    expect(none.meeting.writeOutAsk).not.toHaveBeenCalled();
    const noProject = base();
    noProject.activeProject.mockReturnValue(null as never);
    await expect(meetingAsk(wc() as never, 1, noProject as never)).rejects.toThrow(MSG_CHOOSE_PROJECT);
    expect(noProject.meeting.writeOutAsk).not.toHaveBeenCalled();
  });

  it("a heard question is answered from the meeting's project, not the active one", async () => {
    const { meetingAsk } = await load();
    const d = base({ projectId: vi.fn(() => 'meeting-project') });
    d.activeProject.mockReturnValue('other-project');
    await meetingAsk(wc() as never, 1, d as never);
    expect(d.stream.mock.calls[0][1]).toMatchObject({ projectId: 'meeting-project' });
  });

  it('falls back to the active project only when the meeting API gives no project', async () => {
    const { meetingAsk } = await load();
    const d = base();
    d.activeProject.mockReturnValue('active-project');
    await meetingAsk(wc() as never, 1, d as never);
    expect(d.stream.mock.calls[0][1]).toMatchObject({ projectId: 'active-project' });
  });

  it('does not answer, quietly, when another meeting began while the call was out', async () => {
    const { meetingAsk } = await load();
    const id = { now: 1 };
    const d = base({
      status: vi.fn(() => ({ state: 'listening' as const, meetingId: id.now })),
      writeOutAsk: vi.fn(async () => {
        id.now = 2;
        return 'Which one?';
      }),
    });
    expect(await meetingAsk(wc() as never, 1, d as never)).toEqual({ kind: 'superseded' });
    expect(d.stream).not.toHaveBeenCalled();
    expect(d.meeting.noteAsked).not.toHaveBeenCalled();
  });
});
