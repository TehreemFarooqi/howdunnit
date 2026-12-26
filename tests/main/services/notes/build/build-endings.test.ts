import { afterEach, describe, expect, it, vi } from 'vitest';
// The account provider exists only in the Store build, and the Store build offers no other: a build on the account switches the flavour on.
const flavour = vi.hoisted(() => ({ store: false }));
vi.mock('../../../../../src/shared/flavour', () => ({
  get FLAVOUR() {
    return flavour.store ? 'store' : 'github';
  },
  accountAvailable: () => flavour.store,
}));
import { buildNotes, ERROR_TEXT } from '../../../../../src/main/services/notes/build/orchestrator';
import { MODEL, buildDeps, instantClock, newStore } from '../../../../helpers/staged-agent';
import { guideAgent } from '../../../../helpers/guide-agent';
import { MINING_INSTRUCTIONS } from '../../../../../src/main/services/notes/decision-mining';
import { TEMPORARY_GIVE_UP_MS } from '../../../../../src/main/services/temporary';
import { seed as seedHistory } from '../../../../helpers/decision-mining';
import { onStore, onSeeded } from '../../../../helpers/build-scenarios';

/** The AI SDK's error for a refusal by the account server, as the build's runs raise it. */
const accountRefusal = (reason: string, status: number, headers: Record<string, string> = {}): Error =>
  Object.assign(new Error('m'), {
    name: 'AI_APICallError',
    url: 'u',
    requestBodyValues: {},
    statusCode: status,
    responseBody: JSON.stringify({ type: 'error', error: { type: reason, message: 'm' } }),
    responseHeaders: headers,
  });
/** A build on the Howdunnit account. */
const onAccount = () => {
  flavour.store = true;
  return {
    llm: () => ({ provider: 'howdunnit' as const, model: MODEL, apiKey: 'session-token', pricing: 'known' as const }),
    currentProvider: () => 'howdunnit' as string,
  };
};
afterEach(() => {
  flavour.store = false;
});
const failParts = (err: () => Error) =>
  guideAgent({
    onCall: (c) => {
      if (c.kind === 'parts') throw err();
    },
  }).run;

describe('what a build reports for each way it ends', () => {
  it('the account rate limit is waited out until the give-up time, and the allowance ends the build with no wait', async () => {
    const limited = instantClock();
    const start = limited.t;
    await onSeeded((s) =>
      buildNotes(
        buildDeps(s, {
          ...onAccount(),
          clock: limited,
          run: failParts(() => accountRefusal('rate_limited', 403, { 'retry-after': '30' })),
        }),
      ),
    );
    expect(limited.slept.length).toBeGreaterThan(1);
    expect(limited.t - start).toBeGreaterThanOrEqual(TEMPORARY_GIVE_UP_MS);
    const used = instantClock();
    await onSeeded((s) =>
      buildNotes(
        buildDeps(s, { ...onAccount(), clock: used, run: failParts(() => accountRefusal('allowance_used', 402)) }),
      ),
    );
    expect(used.slept).toEqual([]);
  });

  it('an account refusal while the history is read ends the build with that reason, with no wait', async () => {
    const clock = instantClock();
    let mining = 0;
    const agent = guideAgent();
    const store = newStore();
    seedHistory(store, 1);
    const r = await onStore(store, (s) =>
      buildNotes(
        buildDeps(s, {
          ...onAccount(),
          clock,
          run: async (opts) => {
            if (opts.instructions === MINING_INSTRUCTIONS) {
              mining += 1;
              throw accountRefusal('allowance_used', 402);
            }
            return agent.run(opts);
          },
        }),
      ),
    );
    expect(r.reason).toBe('error');
    expect(r.message).toContain(ERROR_TEXT['account:allowance_used'].replace(/\.$/, ''));
    expect(clock.slept).toEqual([]);
    expect(mining).toBe(1);
  });
});
