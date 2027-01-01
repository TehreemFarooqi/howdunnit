// What the account's plan lets a person start, and the sentence for what it does not. Everything else the server decides.

import { ACCOUNT_SENTENCES } from '../../../shared/account-reasons';
import { PLAN_NEEDED_SENTENCE } from '../../../shared/payments';
import type { ServerAccountStatus } from '../../../shared/types';

/** What the app asks of the account before a project is connected. */
export type PlanCheck =
  | { kind: 'none' }
  | { kind: 'refused'; reason: 'account_pending' | 'account_stopped' }
  | { kind: 'plan'; projects: { limit: number; used: number } };

/** What the account service can be asked: only what the pre-check needs. */
export interface AccountReader {
  status(): Promise<ServerAccountStatus>;
}

/** Signed out, unreadable or unreachable is no check: the server decides. An unfunded or stopped account is refused before any work. */
export function planCheckOf(s: ServerAccountStatus): PlanCheck {
  if (!s.signedIn) return { kind: 'none' };
  if (s.unavailable !== undefined) {
    if (s.unavailable === 'account_pending') return { kind: 'refused', reason: 'account_pending' };
    if (s.unavailable === 'account_stopped') return { kind: 'refused', reason: 'account_stopped' };
    return { kind: 'none' };
  }
  if (s.status === 'pending') return { kind: 'refused', reason: 'account_pending' };
  if (s.status === 'stopped') return { kind: 'refused', reason: 'account_stopped' };
  if (s.limits === null) return { kind: 'none' };
  return { kind: 'plan', projects: { limit: s.limits.projects, used: s.used.projects } };
}

let hadPlan = false;

/** Takes note of a read of the account. One that failed says nothing new about the plan. */
export function notePlanRead(s: ServerAccountStatus): void {
  if (s.signedIn && (s.unavailable === 'unreadable' || s.unavailable === 'hosted_paused')) return;
  hadPlan = planCheckOf(s).kind === 'plan';
}

/** Whether the account was last read as having a plan. */
export const lastReadHadPlan = (): boolean => hadPlan;

/**
 * What a prepare is refused with when the plan's places are all taken. An account can hold more projects than places,
 * and then more than one must go. Names only controls that exist.
 */
const projectsFullSentence = (limit: number, used: number): string => {
  const covers = `Your Howdunnit account covers ${limit} ${limit === 1 ? 'project' : 'projects'} at a time`;
  const menu = 'Open the Project menu on a project card and choose Remove project';
  const page = 'on your account page at howdunnit.com';
  return used > limit
    ? `${covers} and holds ${used}, so ${used - limit + 1} must go before another is added. ${menu}, or free places ${page}.`
    : `${covers}. ${menu} to make room, or free a place ${page}.`;
};

/** Whether the account has no plan yet. */
export const needsPlan = (check: PlanCheck): boolean => check.kind === 'refused' && check.reason === 'account_pending';

/**
 * The sentence to show instead of starting work the account cannot take, or null. `takesPlace` is for a project the
 * account has no number for, which is about to take a place.
 */
export function planRefusalOf(check: PlanCheck, takesPlace = false): string | null {
  if (check.kind === 'none') return null;
  if (check.kind === 'refused') {
    return check.reason === 'account_pending' ? PLAN_NEEDED_SENTENCE : ACCOUNT_SENTENCES.account_stopped;
  }
  const { limit, used } = check.projects;
  return takesPlace && used >= limit ? projectsFullSentence(limit, used) : null;
}
