import { describe, expect, it, vi } from 'vitest';
import type * as Runner from '../../../../src/main/services/ask/answer-runner';
import { defaultAskDeps } from '../../../../src/main/services/ask/ask';

// The app's own answer path hands the run of a question to the one request it makes.

const h = vi.hoisted(() => ({ runAnswer: vi.fn() }));
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '', getAppPath: () => '' } }));
vi.mock('../../../../src/main/services/ask/answer-runner', async (original) => ({
  ...(await original<typeof Runner>()),
  runAnswer: h.runAnswer,
  defaultDeps: () => ({ contextFor: () => ({ apiKey: null }) }),
}));

describe('the answer path the app is wired with', () => {
  it('sends the request with the run of its question', async () => {
    const run = {
      tag: { kind: 'typed' as const, id: 'r-1', project: 'ab'.repeat(16) },
      refused: vi.fn(),
      end: vi.fn(),
    };
    await defaultAskDeps().run({} as never, {} as never, {} as never, undefined, false, run);
    const [, , deps] = h.runAnswer.mock.calls[0]! as unknown as [unknown, unknown, Runner.RunDeps];
    expect(deps.contextFor('howdunnit')).toMatchObject({ run: run.tag });
  });
});
