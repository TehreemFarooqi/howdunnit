import { describe, expect, it, vi } from 'vitest';
import type { AccountRun } from '../../../../src/main/services/account/run-log';

// The warm-up and the question check send the meeting's run with their request.

vi.mock('../../../../src/main/services/config/settings', () => ({
  settings: () => ({ get: () => ({ llm: { provider: 'howdunnit', model: 'm' }, projects: [] }) }),
}));
vi.mock('../../../../src/main/services/config/provider-context', () => ({
  providerContext: () => ({ apiKey: 'k' }),
}));
const stream = vi.fn();
vi.mock('../../../../src/main/services/llm/registry', () => ({
  getLlmProvider: () => ({ capabilities: {}, stream }),
}));
vi.mock('../../../../src/main/services/project/projects', () => ({ getProject: () => null, indexPathFor: () => '' }));

const account: AccountRun = {
  tag: { kind: 'meeting', id: 'm-1', project: 'ab'.repeat(16) },
  refused: vi.fn(),
  end: vi.fn(),
};

describe('the calls of a meeting', () => {
  it('names the run in the warm-up request', async () => {
    const { defaultWarmDeps } = await import('../../../../src/main/services/meeting/cache-warm-default');
    defaultWarmDeps(account)
      .provider()
      .stream({} as never, new AbortController().signal);
    expect(stream).toHaveBeenLastCalledWith({}, expect.objectContaining({ run: account.tag }));
    defaultWarmDeps()
      .provider()
      .stream({} as never, new AbortController().signal);
    expect(stream.mock.lastCall![1]).not.toHaveProperty('run');
  });

  it('names the run in the question check, and tells it a refusal', async () => {
    const { defaultQuestionCallDeps } = await import('../../../../src/main/services/meeting/question-call');
    const deps = defaultQuestionCallDeps(account);
    expect(deps.contextFor('howdunnit').run).toEqual(account.tag);
    deps.onRefused!('account:allowance_used');
    expect(account.refused).toHaveBeenCalledWith('account:allowance_used');
    expect(defaultQuestionCallDeps().contextFor('howdunnit')).not.toHaveProperty('run');
  });
});
