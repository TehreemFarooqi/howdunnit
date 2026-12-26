import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '' }, safeStorage: {}, ipcMain: {}, BrowserWindow: class {} }));

import type { askQuestion } from '../../../../src/main/services/ask/ask';
import { streamAsk } from '../../../../src/main/services/ask/ask-stream';
import { runAnswer } from '../../../../src/main/services/ask/answer-runner';
import { AskTracker } from '../../../../src/main/services/ask/ask-tracker';
import type { LlmProvider } from '../../../../src/main/services/llm/provider';
import { meetingAsk } from '../../../../src/main/services/meeting/meeting-ask';
import { startEarlyAnswer } from '../../../../src/main/services/meeting/early-answer';
import { askQuestionCall } from '../../../../src/main/services/meeting/question-call';
import type { MeetingDeps } from '../../../../src/main/services/meeting/meeting';
import { ACCOUNT_SENTENCES, AccountRefusal } from '../../../../src/shared/account-reasons';
import { OVERLAY, note, setup } from '../../../helpers/meeting-service';

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
const failing = (err: () => unknown): LlmProvider =>
  ({
    capabilities: {},
    // eslint-disable-next-line require-yield -- a provider that only throws is still an async generator
    stream: async function* () {
      throw err();
    },
  }) as unknown as LlmProvider;
const status = (code: number) => (): unknown => Object.assign(new Error('PROVIDER-TEXT'), { status: code });

/** The meeting service with automatic answers on and the real question call, to a provider that throws `error()`. */
function meeting(providerId: string, error: () => unknown, over: Partial<MeetingDeps> = {}) {
  return setup({
    takeAgreement: () => note({ autoAnswer: true }),
    autoAnswer: () => true,
    questionCall: (_call, signal) =>
      askQuestionCall(
        {
          target: () => ({ providerId, model: 'm' }),
          getProvider: () => failing(error),
          contextFor: () => ({ apiKey: 'k' }),
        },
        { projectName: 'Orders', turns: [{ speaker: 'others', text: 'x' }], answered: [] },
        signal,
      ),
    ...over,
  });
}

async function twoQuestions(t: ReturnType<typeof setup>): Promise<void> {
  await t.svc.start(OVERLAY);
  t.handlers().onTurn({ kind: 'end', turnIndex: 0, text: 'How does the retry queue decide when to give up?' });
  await flush();
  t.handlers().onTurn({ kind: 'end', turnIndex: 1, text: 'Why do we keep two databases?' });
  await flush();
}

describe('an automatic answer that cannot be given', () => {
  it('a question check refused for the key says so once, in the words a question of the meeting uses', async () => {
    const t = meeting('anthropic', status(401));
    await twoQuestions(t);
    const said =
      'Anthropic (Claude) refused the key. Check it in Settings after the meeting ends, and what it may do in your account there.';
    expect(t.svc.status().answerNotices).toEqual([said]);
    expect(t.states.filter((s) => s.answerNotices).length).toBe(1);
    expect(JSON.stringify(t.states)).not.toContain('PROVIDER-TEXT');
  });

  it('an account reason the person must act on is said; passing trouble is not', async () => {
    const used = meeting('howdunnit', () => new AccountRefusal('allowance_used'));
    await twoQuestions(used);
    expect(used.svc.status().answerNotices).toEqual([ACCOUNT_SENTENCES.allowance_used]);
    for (const quiet of [
      meeting('anthropic', status(429)),
      meeting('anthropic', status(529)),
      meeting('anthropic', () => new TypeError('fetch failed')),
      meeting('howdunnit', () => new AccountRefusal('rate_limited')),
    ]) {
      await twoQuestions(quiet);
      expect(quiet.svc.status().answerNotices).toBeUndefined();
    }
  });

  it.each([
    ['asked at the end of the turn', false],
    ['started early and held', true],
  ])('an automatic answer %s that fails for no credit says so', async (_name, early) => {
    const provider = failing(status(402));
    const ask: typeof askQuestion = (args) =>
      runAnswer(
        {
          delta: args.sink.delta,
          citation: () => {},
          done: () => {},
          error: (...a) => args.sink.error(...a),
        },
        { system: [], messages: [], model: 'm', maxTokens: 1 },
        {
          providerId: 'anthropic',
          getProvider: () => provider,
          contextFor: () => ({ apiKey: 'k' }),
          stallMs: 15_000,
          stallCheckMs: 3_000,
        },
      );
    const t = setup({
      takeAgreement: () => note({ autoAnswer: true }),
      autoAnswer: () => true,
      questionCall: async () => ({ ok: true, result: { kind: 'question', text: 'Why two databases?' } }),
      ...(early
        ? {
            startEarlyAnswer: () =>
              startEarlyAnswer({
                run: (a) => ask({ projectId: 'p1', question: 'q', ...a }),
              }),
          }
        : {}),
    });
    await t.svc.start(OVERLAY);
    t.handlers().onTurn({ kind: 'eager', turnIndex: 0, text: 'Why do we keep two databases?' });
    await flush();
    t.handlers().onTurn({ kind: 'end', turnIndex: 0, text: 'Why do we keep two databases?' });
    await flush();
    const wc = { id: OVERLAY, isDestroyed: () => false, send: vi.fn() };
    const tracker = new AskTracker();
    await meetingAsk(
      wc as never,
      1,
      {
        meeting: t.svc,
        activeProject: () => 'p1',
        ask,
        stream: (w, o, d) => streamAsk(w, o, { ...d!, tracker, feedback: () => () => null }),
      },
      true,
    );
    expect(t.svc.status().answerNotices).toEqual([
      "Anthropic (Claude) has no credit or billing for this key, or the day's quota is used. Check billing with them.",
    ]);
  });
});

describe('the line for a cause', () => {
  it('goes with the next question check that succeeds, and is said again if the cause comes back', async () => {
    let broken = true;
    const t = meeting('anthropic', status(401), {
      questionCall: (_call, signal) =>
        askQuestionCall(
          {
            target: () => ({ providerId: 'anthropic', model: 'm' }),
            getProvider: () =>
              broken
                ? failing(status(401))
                : ({
                    capabilities: {},
                    stream: async function* () {
                      yield { type: 'delta', text: 'SKIP' };
                    },
                  } as unknown as LlmProvider),
            contextFor: () => ({ apiKey: 'k' }),
          },
          { projectName: 'Orders', turns: [{ speaker: 'others', text: 'x' }], answered: [] },
          signal,
        ),
    });
    await twoQuestions(t);
    expect(t.svc.status().answerNotices).toHaveLength(1);
    broken = false;
    t.handlers().onTurn({ kind: 'end', turnIndex: 2, text: 'Where do the invoices get written?' });
    await flush();
    expect(t.svc.status().answerNotices).toBeUndefined();
    expect(t.states.at(-1)?.answerNotices).toBeUndefined();
  });

  it('goes with the next answer that finishes', async () => {
    const t = meeting('anthropic', status(402));
    await twoQuestions(t);
    expect(t.svc.status().answerNotices).toHaveLength(1);
    t.svc.beginAsk().noteAnswer({ coverage: null, topicIds: [], text: 'a', notFound: false });
    expect(t.svc.status().answerNotices).toBeUndefined();
  });

  it.each([
    ['too large', 'anthropic', status(413)],
    ['too large for the account', 'howdunnit', status(413)],
    ['not reached at an own address', 'ollama', () => new TypeError('fetch failed')],
  ])('is shown for a request %s', async (_name, provider, error) => {
    const t = meeting(provider, error);
    await twoQuestions(t);
    expect(t.svc.status().answerNotices).toHaveLength(1);
  });

  it.each(['account_pending', 'model_not_allowed', 'request_not_allowed'] as const)(
    'is not shown for %s',
    async (reason) => {
      const t = meeting('howdunnit', () => new AccountRefusal(reason));
      await twoQuestions(t);
      expect(t.svc.status().answerNotices).toBeUndefined();
    },
  );
});

describe('what a question check that succeeds clears', () => {
  const problem = (cause: string): { cause: string; message: string } => ({ cause, message: cause });
  const checks = { ok: false, reason: 'failed', problem: problem('model') } as const;

  it("only what a check raised: an answer clears the rest, and a line of both is the answer's", async () => {
    let out: unknown = checks;
    const t = setup({
      takeAgreement: () => note({ autoAnswer: true }),
      autoAnswer: () => true,
      questionCall: async () => out as never,
    });
    let turn = 0;
    const ask = async (): Promise<void> => {
      t.handlers().onTurn({ kind: 'end', turnIndex: turn++, text: 'Why do we keep two databases?' });
      await flush();
    };
    await t.svc.start(OVERLAY);
    await ask();
    t.svc.beginAsk().failed?.(problem('too large'));
    t.svc.beginAsk().failed?.(problem('auth'));
    out = { ok: false, reason: 'failed', problem: problem('auth') };
    await ask();
    out = { ok: true, result: { kind: 'skip' } };
    await ask();
    expect(t.svc.status().answerNotices).toEqual(['too large', 'auth']);
    t.svc.beginAsk().noteAnswer({ coverage: null, topicIds: [], text: 'a', notFound: false });
    expect(t.svc.status().answerNotices).toBeUndefined();
  });
});
