// What a refusal by the account server does to work that is running. The build and the meeting are told only this; which
// code means what is known here.

import { accountReasonOfCategory } from '../../../shared/account-reasons';

/** `wait` is tried again, `stop-history` ends the reading of history alone, and `stop` ends the work with what is stored. */
export type WorkEffect = 'stop' | 'stop-history' | 'wait';

/** Null when the category is not a refusal by the account. */
export function workEffectOf(category: string | null | undefined): WorkEffect | null {
  const reason = accountReasonOfCategory(category);
  if (reason === null) return null;
  return reason === 'rate_limited' ? 'wait' : reason === 'history_waits' ? 'stop-history' : 'stop';
}
