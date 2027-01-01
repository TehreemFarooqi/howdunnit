import { describe, expect, it } from 'vitest';
import { workEffectOf } from '../../../../src/main/services/account/work-effect';
import { ACCOUNT_REASONS } from '../../../../src/shared/account-reasons';

describe('what an account refusal does to work that is running', () => {
  it('waits out the per-minute limit, stops only the history for history_waits, and stops for every other code', () => {
    for (const r of ACCOUNT_REASONS)
      expect(workEffectOf(`account:${r}`), r).toBe(
        r === 'rate_limited' ? 'wait' : r === 'history_waits' ? 'stop-history' : 'stop',
      );
  });

  it.each(['rate limit', 'auth', 'request refused', null, undefined])('says nothing of %s', (category) => {
    expect(workEffectOf(category)).toBeNull();
  });
});
