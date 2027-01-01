import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { APIError } from '@anthropic-ai/sdk';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { createFixtureProject, type Fixture } from '../../../helpers/fixture-project';
import { markPrepared } from '../../../helpers/mark-prepared';
import { tempDir } from '../../../helpers/temp';
import {
  ACCOUNT_REASONS,
  ACCOUNT_SENTENCES,
  accountReasonOf,
  type AccountReason,
} from '../../../../src/shared/account-reasons';
import { classifyAgentError, retryAfterMs } from '../../../../src/main/services/llm/errors';
import { runAgent } from '../../../../src/main/services/llm/ai-sdk';
import { howdunnitProvider } from '../../../../src/main/services/llm/anthropic';
import { ERROR_TEXT } from '../../../../src/main/services/notes/build/messages';
import { IPC } from '../../../../src/shared/ipc-contract';
import type { LlmProvider } from '../../../../src/main/services/llm/provider';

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

const HOSTED = 'howdunnit';
const STATUS: Record<AccountReason, number> = {
  not_signed_in: 401,
  account_pending: 403,
  account_stopped: 403,
  hosted_paused: 403,
  allowance_used: 402,
  answers_used: 402,
  typed_used: 402,
  meeting_elsewhere: 409,
  rate_limited: 403,
  model_not_allowed: 400,
  request_not_allowed: 400,
  project_work_used: 402,
  history_waits: 402,
  projects_used: 402,
};

const body = (type: string) => ({ type: 'error', error: { type, message: 'm' } });
const native = (code: string, status = 402): Error => APIError.generate(status, body(code), 'm', new Headers());
// The AI SDK may be imported only by its own adapter (ESLint), so its APICallError is built with the fields it has:
// statusCode, the text of the body as responseBody, and the parsed body as data.
const apiCallError = (f: { statusCode?: number; responseBody?: string; data?: unknown }): Error =>
  Object.assign(new Error('m'), { name: 'AI_APICallError', url: 'u', requestBodyValues: {}, ...f });
const aiSdk = (code: string, status = 402): Error =>
  apiCallError({ statusCode: status, responseBody: JSON.stringify(body(code)) });
const aiSdkParsed = (code: string): Error => apiCallError({ statusCode: 402, data: body(code) });

describe('accountReasonOf', () => {
  it.each(ACCOUNT_REASONS)('reads %s from the Anthropic SDK error, and from the AI SDK error', (code) => {
    expect(accountReasonOf(native(code, STATUS[code]))).toBe(code);
    expect(accountReasonOf(aiSdk(code, STATUS[code]))).toBe(code);
    expect(accountReasonOf(aiSdkParsed(code))).toBe(code);
  });

  it('returns null for Anthropic overloaded_error, for an unknown code and for no body', () => {
    expect(accountReasonOf(native('overloaded_error', 529))).toBeNull();
    expect(accountReasonOf(aiSdk('overloaded_error', 529))).toBeNull();
    expect(accountReasonOf(native('authentication_error', 401))).toBeNull();
    expect(accountReasonOf(new Error('x'))).toBeNull();
    expect(accountReasonOf(null)).toBeNull();
    expect(accountReasonOf('allowance_used')).toBeNull();
    expect(accountReasonOf(apiCallError({ responseBody: 'not json' }))).toBeNull();
  });

  it('reads a code only where the SDKs put it', () => {
    expect(accountReasonOf({ error: { type: 'allowance_used' } })).toBeNull();
    expect(accountReasonOf({ type: 'allowance_used' })).toBeNull();
    expect(accountReasonOf({ message: 'allowance_used', code: 'allowance_used' })).toBeNull();
    expect(accountReasonOf({ data: { type: 'allowance_used' } })).toBeNull();
  });

  it('has a sentence for each code, and no two are alike', () => {
    expect(Object.keys(ACCOUNT_SENTENCES).sort()).toEqual([...ACCOUNT_REASONS].sort());
    expect(new Set(Object.values(ACCOUNT_SENTENCES)).size).toBe(ACCOUNT_REASONS.length);
    for (const code of ACCOUNT_REASONS) expect(ACCOUNT_SENTENCES[code].length).toBeGreaterThan(10);
  });
});

describe('the notes build words a refusal by its code', () => {
  it.each(ACCOUNT_REASONS)('%s: the category carries the code and has its own sentence', (code) => {
    const c = classifyAgentError(native(code, STATUS[code]), HOSTED);
    expect(c).toEqual({ category: `account:${code}`, status: STATUS[code] });
    // The per-minute limit is waited out by a build, so its build sentence is the give-up one (it names Continue preparing).
    if (code === 'rate_limited') {
      expect(ERROR_TEXT[c.category]).toBeDefined();
      expect(ERROR_TEXT[c.category]).not.toBe(ERROR_TEXT['provider error']);
    } else expect(ERROR_TEXT[c.category]).toBe(ACCOUNT_SENTENCES[code]);
  });

  it('is found inside a wrapper, and never as a key problem or no-credit', () => {
    const wrapped = Object.assign(new Error('Failed'), { name: 'RetryError', lastError: aiSdk('not_signed_in', 401) });
    expect(classifyAgentError(wrapped, HOSTED).category).toBe('account:not_signed_in');
    expect(classifyAgentError(native('allowance_used', 402), HOSTED).category).toBe('account:allowance_used');
  });

  it('a 401 or 403 with no account code is a lost sign-in: the account has no key to check', () => {
    expect(classifyAgentError(native('authentication_error', 401), HOSTED)).toEqual({
      category: 'account:not_signed_in',
      status: 401,
    });
    expect(classifyAgentError(native('permission_error', 403), HOSTED).category).toBe('account:not_signed_in');
    expect(classifyAgentError(native('authentication_error', 401), 'anthropic').category).toBe('auth');
  });

  it('the account is never out of credit or a model without tools: those readings are for a key and a model the person chose', () => {
    const credit = native('billing_error', 400);
    expect(classifyAgentError(credit, 'anthropic').category).toBe('no credit');
    expect(classifyAgentError(credit, HOSTED).category).toBe('request refused');
    const tools = Object.assign(new Error('this model does not support tools'), { status: 400 });
    expect(classifyAgentError(tools, 'ollama').category).toBe('no-tools');
    expect(classifyAgentError(tools, HOSTED).category).toBe('request refused');
  });
});

describe('the account server rate-limit reply, as each SDK raises it', () => {
  /** A local server that answers like the account server: 403 rate_limited with retry-after in whole seconds. */
  async function limited(seconds: number) {
    const server = createServer((_req, res) => {
      res
        .writeHead(403, { 'content-type': 'application/json', 'retry-after': String(seconds) })
        .end(JSON.stringify(body('rate_limited')));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
  }

  it('the official client keeps the wait and the reason', async () => {
    const server = await limited(7);
    try {
      const err = await (async () => {
        for await (const _ of howdunnitProvider.stream(
          { model: 'claude-haiku-5-5', maxTokens: 10, system: [], messages: [{ role: 'user', content: 'q' }] } as never,
          { apiKey: 't', baseURL: server.url, signal: new AbortController().signal, maxRetries: 0 },
        ))
          void _;
      })().then(
        () => null,
        (e: unknown) => e,
      );
      expect(classifyAgentError(err, HOSTED)).toEqual({ category: 'account:rate_limited', status: 403 });
      expect(retryAfterMs(err)).toBe(7000);
    } finally {
      await server.close();
    }
  });

  it('the notes build client keeps the wait and the reason', async () => {
    const server = await limited(7);
    try {
      const err = await runAgent({
        provider: 'howdunnit',
        capabilities: howdunnitProvider.capabilities,
        apiKey: 't',
        baseURL: server.url,
        model: 'claude-sonnet-5-5',
        instructions: 'x',
        messages: [{ role: 'user', content: 'hi' }],
        tools: {},
        maxSteps: 1,
        maxRetries: 0,
      } as never).then(
        () => null,
        (e: unknown) => e,
      );
      expect(classifyAgentError(err, HOSTED)).toEqual({ category: 'account:rate_limited', status: 403 });
      expect(retryAfterMs(err)).toBe(7000);
    } finally {
      await server.close();
    }
  });
});

describe('the answer runner words a refusal by its code', () => {
  it('a native 402 allowance_used is an account refusal with its status', async () => {
    const { classifyError } = await import('../../../../src/main/services/ask/answer-runner');
    expect(classifyError(native('allowance_used', 402), HOSTED)).toEqual({
      category: 'account',
      reason: 'allowance_used',
      status: 402,
    });
  });

  it("a 401 not_signed_in is an account refusal, not a key problem; Anthropic's own 401 is still auth", async () => {
    const { classifyError } = await import('../../../../src/main/services/ask/answer-runner');
    expect(classifyError(native('not_signed_in', 401), HOSTED)).toMatchObject({
      category: 'account',
      reason: 'not_signed_in',
    });
    expect(classifyError(native('authentication_error', 401), HOSTED)).toEqual({
      category: 'account',
      reason: 'not_signed_in',
      status: 401,
    });
    expect(classifyError(native('authentication_error', 401), 'anthropic')).toEqual({ category: 'auth', status: 401 });
    expect(classifyError(aiSdk('account_pending', 403), HOSTED)).toMatchObject({
      category: 'account',
      reason: 'account_pending',
    });
  });

  it("ends an answer with the code's sentence after one call, never retrying", async () => {
    const { runAnswer } = await import('../../../../src/main/services/ask/answer-runner');
    for (const code of ACCOUNT_REASONS) {
      const stream = vi.fn(async function* () {
        yield* [];
        throw native(code, STATUS[code]);
      });
      const events: string[] = [];
      await runAnswer(
        {
          delta: () => undefined,
          citation: () => undefined,
          done: () => events.push('done'),
          error: (m) => events.push(m),
        },
        { system: [], messages: [{ role: 'user', content: 'q' }], model: 'm', maxTokens: 10 },
        {
          providerId: 'howdunnit',
          getProvider: () => ({ id: 'howdunnit', capabilities: {}, stream }) as unknown as LlmProvider,
          contextFor: () => ({ apiKey: 't' }),
          stallMs: 15_000,
          stallCheckMs: 3000,
        },
      );
      expect(stream, code).toHaveBeenCalledOnce();
      expect(events, code).toEqual([ACCOUNT_SENTENCES[code]]);
    }
  });
});

describe('a refusal during a meeting', () => {
  const MAIN = 1;
  const BAR = 2;
  const A = 'aaaaaaaaaaaaaaaa';
  const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
  let fx: Fixture;
  let dbPath: string;
  beforeAll(async () => {
    fx = createFixtureProject(tempDir('account-meeting-'));
    dbPath = join(fx.base, 'index.db');
    await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath, claudeDir: fx.claudeDir });
    markPrepared(dbPath);
  });

  it('a 402 allowance_used on a question asked on the bar shows its reason once, calls the provider once, and ends nothing', async () => {
    vi.resetModules();
    const handleMod = await import('../../../../src/main/ipc/handle');
    handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
    handleMod.setWindowIds({ main: () => MAIN, bar: () => BAR });
    const { registerAskIpc } = await import('../../../../src/main/ipc/ask');
    const { streamAsk } = await import('../../../../src/main/services/ask/ask-stream');
    const { askQuestion } = await import('../../../../src/main/services/ask/ask');
    const { AskTracker } = await import('../../../../src/main/services/ask/ask-tracker');
    const { runAnswer } = await import('../../../../src/main/services/ask/answer-runner');
    const { fakeProvider } = await import('../../../e2e/app/fake-llm');
    const stream = vi.fn(async function* () {
      yield* [];
      throw native('allowance_used', 402);
    });
    const failing = { ...fakeProvider, stream } as unknown as LlmProvider;
    const deps = {
      project: (id: string) => (id === A ? { path: fx.project } : undefined),
      indexPath: () => dbPath,
      settings: () => ({ llm: { provider: fakeProvider.id, model: 'm', maxTokens: 700 } }),
      capabilities: () => fakeProvider.capabilities,
      cancel: () => {},
      isIndexing: () => false,
      run: (sink: never, request: never) =>
        runAnswer(sink, request, {
          providerId: HOSTED,
          getProvider: () => failing,
          contextFor: () => ({ apiKey: 't' }),
          stallMs: 15_000,
          stallCheckMs: 3_000,
        }),
    };
    registerAskIpc(
      () => ({ overlayId: BAR, state: 'listening', projectId: A }),
      (wc, o) => streamAsk(wc, o, { tracker: new AskTracker(), ask: (q) => askQuestion(q, deps as never) }),
    );
    const { ipcMain } = await import('electron');
    const fn = vi
      .mocked(ipcMain.handle)
      .mock.calls.filter((c) => c[0] === IPC.askStart)
      .at(-1)![1] as (e: unknown, ...a: unknown[]) => Promise<unknown>;
    const sender = {
      sender: { id: BAR, isDestroyed: () => false, send: vi.fn() },
      senderFrame: { url: pathToFileURL(join(rendererDir, 'overlay', 'index.html')).href, parent: null },
    };
    await fn(sender, A, 'Why did we choose SKIP LOCKED for the job queue?', 7);
    expect(stream).toHaveBeenCalledOnce();
    const errors = sender.sender.send.mock.calls.filter((c) => c[0] === IPC.evAnswerError);
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors[0][1])).toContain(ACCOUNT_SENTENCES.allowance_used);
    expect(sender.sender.send.mock.calls.map((c) => c[0])).not.toContain(IPC.evMeetingEnded);
  });
});

describe('an account code is read only from the account provider', () => {
  const OTHERS = ['openai-compatible', 'openai', 'anthropic', 'ollama', 'gemini'];

  it.each(OTHERS)('%s: a body that happens to carry an account code is not an account refusal', async (id) => {
    const { classifyError } = await import('../../../../src/main/services/ask/answer-runner');
    const body402 = apiCallError({ statusCode: 402, data: body('allowance_used') });
    expect(classifyAgentError(body402, id).category).not.toMatch(/^account:/);
    expect(classifyError(body402, id).category).not.toBe('account');
  });

  it('a 401 from an address provider whose body carries an account code still says check the key', async () => {
    const { classifyError } = await import('../../../../src/main/services/ask/answer-runner');
    const e = native('not_signed_in', 401);
    expect(classifyAgentError(e, 'openai-compatible').category).toBe('auth');
    expect(classifyError(e, 'openai-compatible')).toEqual({ category: 'auth', status: 401 });
  });

  it('the answer sentence for such an error names the category, not an account sentence', async () => {
    const { runAnswer } = await import('../../../../src/main/services/ask/answer-runner');
    const events: string[] = [];
    await runAnswer(
      { delta: () => undefined, citation: () => undefined, done: () => undefined, error: (m) => events.push(m) },
      { system: [], messages: [{ role: 'user', content: 'q' }], model: 'm', maxTokens: 10 },
      {
        providerId: 'openai-compatible',
        getProvider: () =>
          ({
            id: 'openai-compatible',
            capabilities: {},
            stream: async function* () {
              yield* [];
              throw native('not_signed_in', 401);
            },
          }) as unknown as LlmProvider,
        contextFor: () => ({ apiKey: 't' }),
        stallMs: 15_000,
        stallCheckMs: 3000,
      },
    );
    expect(events).toEqual([expect.stringMatching(/^OpenAI-compatible endpoint refused the key\./)]);
  });
});

describe('the provider id is required', () => {
  it('a call without one is a type error, so no caller can forget it', () => {
    // @ts-expect-error providerId is required
    classifyAgentError(native('allowance_used', 402));
    expect(true).toBe(true);
  });
});
