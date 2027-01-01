import { dayOf } from '../../../shared/account-reasons';
import type { AccountStatus } from '../../../shared/types';
import { latestOnly } from '../account/account-view';

/** How long after an answer that did not end as done the account is read once more. */
const READ_AGAIN_MS = 5_000;
/** The longest wait one timer can hold. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/** When the next month starts, by the account's last answer; null when it says nothing of it. */
const resetsAtOf = (s: AccountStatus | null): number | null =>
  s?.signedIn && s.unavailable === undefined && s.resetsAt !== null ? Date.parse(s.resetsAt) : null;

/**
 * What the Ask view says of the month's typed questions, or null: nothing while more than a third is left, and nothing while the
 * answers of the month are used up, when none of them can be asked. Nothing either once the next month has started: the
 * numbers are then the last month's.
 */
export function typedLineOf(s: AccountStatus | null, now: number = Date.now()): string | null {
  if (!s?.signedIn || s.unavailable !== undefined || s.status !== 'active' || s.limits === null) return null;
  const resetsAt = resetsAtOf(s);
  if (resetsAt !== null && resetsAt <= now) return null;
  const limit = s.limits.typedQuestions;
  const left = Math.max(0, limit - s.used.typedQuestions);
  if (s.answersUsedUp || left * 3 > limit) return null;
  if (left > 0) return `${left} typed ${left === 1 ? 'question' : 'questions'} left this month`;
  const none = 'No typed questions left this month.';
  if (s.resetsAt !== null) return `${none} New ones arrive when your next month starts on ${dayOf(s.resetsAt)}.`;
  // With no day: a plan that is ending has no next month, any other starts it once it has renewed.
  return s.billing?.endsAt ? none : `${none} New ones arrive when your next month starts, once your plan has renewed.`;
}

/**
 * Reads the account for the line. Of reads that cross, only the newest is shown. After an answer that did not end as
 * done it reads once more a little later, because the server may still count the call that was open. When the next
 * month starts it reads again.
 */
export function typedReader(
  fetch: () => Promise<AccountStatus>,
  show: (status: AccountStatus) => void,
): { read(): void; ended(done: boolean): void; stop(): void } {
  const reads = latestOnly();
  let again: ReturnType<typeof setTimeout> | undefined;
  let month: ReturnType<typeof setTimeout> | undefined;
  const read = (): void => {
    clearTimeout(again);
    const mine = reads.next();
    void fetch().then(
      (status) => {
        if (!reads.isLatest(mine)) return;
        show(status);
        awaitMonth(status);
      },
      () => undefined, // the last numbers read stay
    );
  };
  const awaitMonth = (status: AccountStatus): void => {
    clearTimeout(month);
    const wait = (resetsAtOf(status) ?? 0) - Date.now();
    if (wait <= 0) return;
    month = setTimeout(
      () => {
        if (wait > LONGEST_TIMER_MS) return awaitMonth(status);
        show({ ...status }); // drawn again, so that the old month's line goes
        read();
      },
      Math.min(wait, LONGEST_TIMER_MS),
    );
  };
  return {
    read,
    ended(done) {
      read();
      if (!done) again = setTimeout(read, READ_AGAIN_MS);
    },
    stop() {
      clearTimeout(again);
      clearTimeout(month);
      reads.next();
    },
  };
}
