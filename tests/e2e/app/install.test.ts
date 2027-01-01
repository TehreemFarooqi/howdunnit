import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { install, type E2EHandle } from './install';
import { answerGate, fakeProvider } from './fake-llm';
import {
  buildAnswerKeyCall,
  buildTurnCall,
  parseQuestionCall,
  parseTurnCall,
} from '../../../src/main/brain/meeting/question-call';

function run(env: NodeJS.ProcessEnv = {}) {
  const deps = { env, registerLlmProvider: vi.fn(), registerSttProvider: vi.fn(), appendSwitch: vi.fn() };
  return { overrides: install(deps), deps };
}

describe('install (the end-to-end test build)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('passes HOWDUNNIT_E2E_CURSOR_DIR through as cursorDir and leaves it unset otherwise', () => {
    expect(run().overrides.cursorDir).toBeUndefined();
    expect(run({ HOWDUNNIT_E2E_CURSOR_DIR: 'C:\\cursor-fixture' }).overrides.cursorDir).toBe('C:\\cursor-fixture');
  });

  it('omits fake media switches for real loopback and adds them for synthetic or silent runs', () => {
    for (const env of [{}, { HOWDUNNIT_E2E_AUDIO: 'synthetic' }, { HOWDUNNIT_E2E_AUDIO: 'silent' }]) {
      const { deps } = run(env);
      expect(deps.appendSwitch.mock.calls.map((c) => c[0])).toEqual([
        'use-fake-device-for-media-stream',
        'use-fake-ui-for-media-stream',
      ]);
    }
    const { overrides, deps } = run({ HOWDUNNIT_E2E_AUDIO: 'loopback' });
    expect(overrides.captureSource).toBe('loopback');
    expect(deps.appendSwitch).not.toHaveBeenCalled();
  });

  it('stands in for the system browser only with HOWDUNNIT_E2E_OPEN_EXTERNAL=capture, and records the addresses it was given', async () => {
    const g = globalThis as { __howdunnitOpenedUrls?: string[] };
    delete g.__howdunnitOpenedUrls;
    for (const v of [undefined, '', '1', 'true']) {
      expect(
        run(v === undefined ? {} : { HOWDUNNIT_E2E_OPEN_EXTERNAL: v }).overrides.openExternal,
        String(v),
      ).toBeUndefined();
      expect(g.__howdunnitOpenedUrls).toBeUndefined();
    }
    const { overrides } = run({ HOWDUNNIT_E2E_OPEN_EXTERNAL: 'capture' });
    await overrides.openExternal!('http://127.0.0.1:1/app/sign-in?challenge=c');
    expect(g.__howdunnitOpenedUrls).toEqual(['http://127.0.0.1:1/app/sign-in?challenge=c']);
    delete g.__howdunnitOpenedUrls;
  });

  it('reads a whole number of retries from 0 to 5 and ignores anything else', () => {
    expect(run().overrides.maxRetries).toBeUndefined();
    expect(run({ HOWDUNNIT_E2E_MAX_RETRIES: '0' }).overrides.maxRetries).toBe(0);
    expect(run({ HOWDUNNIT_E2E_MAX_RETRIES: '1' }).overrides.maxRetries).toBe(1);
    for (const v of ['', 'x', '-1', '1.5', '9'])
      expect(run({ HOWDUNNIT_E2E_MAX_RETRIES: v }).overrides.maxRetries, v).toBeUndefined();
  });

  it('shortens the pause after silence only when all three times are given', () => {
    expect(run().overrides.silenceLimits).toBeUndefined();
    expect(run({ HOWDUNNIT_E2E_PAUSE_MS: '4000' }).overrides.silenceLimits).toBeUndefined();
    const two = { HOWDUNNIT_E2E_PAUSE_MS: '4000', HOWDUNNIT_E2E_PAUSE_END_MS: '9000' };
    expect(run(two).overrides.silenceLimits).toBeUndefined();
    const env = { ...two, HOWDUNNIT_E2E_PAUSE_NO_MIC_MS: '6000' };
    expect(run(env).overrides.silenceLimits).toEqual({
      pauseAfterMs: 4000,
      pauseNoMicAfterMs: 6000,
      endAfterMs: 9000,
    });
  });

  describe('the answer gate', () => {
    const e2e = (): E2EHandle | undefined => (globalThis as { __howdunnitE2E?: E2EHandle }).__howdunnitE2E;
    const settled = async (p: Promise<void>): Promise<boolean> =>
      Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 30))]);

    afterEach(() => {
      e2e()?.releaseAll();
      delete (globalThis as { __howdunnitE2E?: E2EHandle }).__howdunnitE2E;
      answerGate.reset(false);
    });

    it('is off, and leaves no handle on the global, unless HOWDUNNIT_E2E_ANSWER_GATE=1', async () => {
      for (const env of [{}, { HOWDUNNIT_E2E_ANSWER_GATE: '0' }, { HOWDUNNIT_E2E_ANSWER_GATE: 'true' }]) {
        run(env);
        expect(e2e()).toBeUndefined();
        expect(await settled(answerGate.wait())).toBe(true);
      }
    });

    it('holds an answer until one is released, one at a time, and releaseAll frees every answer, later ones too', async () => {
      run({ HOWDUNNIT_E2E_ANSWER_GATE: '1' });
      const first = answerGate.wait();
      const second = answerGate.wait();
      expect(await settled(first)).toBe(false);
      e2e()!.releaseAnswer();
      expect(await settled(first)).toBe(true);
      expect(await settled(second)).toBe(false);
      e2e()!.releaseAll();
      expect(await settled(second)).toBe(true);
      expect(await settled(answerGate.wait())).toBe(true);
    });

    it('a release that comes before the answer reaches the gate is not lost', async () => {
      run({ HOWDUNNIT_E2E_ANSWER_GATE: '1' });
      e2e()!.releaseAnswer();
      expect(await settled(answerGate.wait())).toBe(true);
      expect(await settled(answerGate.wait())).toBe(false);
    });

    it('answers a call about a new turn with its leading word and the Answer key with the turn alone, both read by the app', async () => {
      const reply = async (user: string): Promise<string> => {
        let text = '';
        for await (const e of fakeProvider.stream(
          { purpose: 'question-call', messages: [{ role: 'user', content: user }] } as never,
          {} as never,
        ))
          if (e.type === 'delta') text += e.text;
        return text;
      };
      for (const [turn, expected] of [
        ['Where is the queue?', { kind: 'question', text: 'Where is the queue?' }],
        ['We use a queue', { kind: 'skip' }],
      ] as const) {
        const about = buildTurnCall({ projectName: 'p', before: [], turn });
        expect(parseTurnCall(await reply(about.user)), turn).toEqual(expected);
        const key = buildAnswerKeyCall({ projectName: 'p', turns: [{ speaker: 'others', text: turn }], answered: [] });
        expect(parseQuestionCall(await reply(key.user)), turn).toEqual(expected);
      }
    });

    it('counts the question calls the fake model serves, and no answer call', async () => {
      run({ HOWDUNNIT_E2E_ANSWER_GATE: '1' });
      const drain = async (purpose?: 'question-call'): Promise<void> => {
        for await (const _ of fakeProvider.stream(
          { purpose, messages: [{ role: 'user', content: 'Q?' }] } as never,
          {} as never,
        ))
          void _;
      };
      await drain('question-call');
      await drain('question-call');
      expect(e2e()!.questionCalls()).toBe(2);
      await drain();
      expect(e2e()!.questionCalls()).toBe(2);
    });
  });
});
