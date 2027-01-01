import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { typedReader } from '../../../../src/renderer/app/ask/typed-left';
import { answerEnd } from '../../../../src/renderer/common/answer-end';
import { askReducer, initialAsk, type AskAction, type AskState } from '../../../../src/renderer/common/ask-state';
import type { AccountStatus, AnswerDone } from '../../../../src/shared/types';

// When the account is read for the typed-questions line. Just after an answer that did not end as done, the server may
// still count the call that was open, so one read is not the last word.

const NOW = Date.parse('2027-01-10T00:00:00.000Z');
const LATE = 60_000;

const status = (used: number, resetsAt: string | null = null): AccountStatus => ({
  signedIn: true,
  email: 'a@b.test',
  status: 'active',
  plan: { id: 'starter', name: 'Starter' },
  limits: { meetingMinutes: 100, typedQuestions: 9, projects: 2 },
  used: { meetingMinutes: 0, typedQuestions: used, projects: 1 },
  projectWorkUsed: false,
  answersUsedUp: false,
  resetsAt,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

function rig(read: () => Promise<AccountStatus> = async () => status(6)) {
  const fetch = vi.fn(read);
  const shown: AccountStatus[] = [];
  const reader = typedReader(fetch, (s) => void shown.push(s));
  return { reader, fetch, shown };
}

const done = { text: 'a', references: [], notFound: null, cutShort: false } as unknown as AnswerDone;
const ends: Array<[string, AskAction, number]> = [
  ['is done', { type: 'done', done }, 1],
  ['is cancelled', { type: 'cancel' }, 2],
  ['fails', { type: 'error', message: 'm' }, 2],
  ['is refused', { type: 'error', message: 'm', reason: 'refused' }, 2],
];

describe('the account read after an answer', () => {
  it.each(ends)('that %s', async (_name, action, reads) => {
    const t = rig();
    const end = answerEnd();
    let state: AskState = askReducer(initialAsk, { type: 'start', projectId: 'p1' });
    const onEnd = (ok: boolean): void => t.reader.ended(ok);
    end.status(state.status, onEnd);
    expect(t.fetch).not.toHaveBeenCalled();
    state = askReducer(state, action);
    end.status(state.status, onEnd);
    expect(t.fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(LATE);
    expect(t.fetch).toHaveBeenCalledTimes(reads);
  });

  it('is made when the box goes while an answer is written, and only then', async () => {
    const t = rig();
    const onEnd = (ok: boolean): void => t.reader.ended(ok);
    const idle = answerEnd();
    idle.status('idle', onEnd);
    idle.gone(onEnd);
    expect(t.fetch).not.toHaveBeenCalled();
    const writing = answerEnd();
    writing.status('working', onEnd);
    writing.gone(onEnd);
    await vi.advanceTimersByTimeAsync(LATE);
    expect(t.fetch).toHaveBeenCalledTimes(2);
  });

  it('is not repeated once the view is left', async () => {
    const t = rig();
    t.reader.ended(false);
    t.reader.stop();
    await vi.advanceTimersByTimeAsync(LATE);
    expect(t.fetch).toHaveBeenCalledTimes(1);
  });

  it('is not repeated when a newer read comes first', async () => {
    const t = rig();
    t.reader.ended(false);
    t.reader.read();
    await vi.advanceTimersByTimeAsync(LATE);
    expect(t.fetch).toHaveBeenCalledTimes(2);
  });

  it('that answers late does not replace what a newer one said', async () => {
    const answers: Array<(s: AccountStatus) => void> = [];
    const t = rig(() => new Promise((resolve) => void answers.push(resolve)));
    t.reader.read();
    t.reader.read();
    answers[1]!(status(7));
    answers[0]!(status(8));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.shown).toEqual([status(7)]);
  });
});

describe('the start of the next month', () => {
  const at = (ms: number): string => new Date(NOW + ms).toISOString();

  it('reads the account again, and shows the old numbers anew so that their line goes', async () => {
    const t = rig(async () => status(9, at(5_000)));
    t.reader.read();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(t.fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.fetch).toHaveBeenCalledTimes(2);
    expect(t.shown[1]).not.toBe(t.shown[0]);
    // The server still names the day that has passed: it is not asked over and over.
    await vi.advanceTimersByTimeAsync(LATE);
    expect(t.fetch).toHaveBeenCalledTimes(2);
  });

  it('is waited for also when it is further off than one timer reaches', async () => {
    const far = 30 * 24 * 3_600_000;
    const t = rig(async () => status(9, at(far)));
    t.reader.read();
    await vi.advanceTimersByTimeAsync(far - 1);
    const before = t.fetch.mock.calls.length;
    expect(before).toBeLessThan(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.fetch).toHaveBeenCalledTimes(before + 1);
  });

  it('is not waited for once the view is left', async () => {
    const t = rig(async () => status(9, at(5_000)));
    t.reader.read();
    await vi.advanceTimersByTimeAsync(0);
    t.reader.stop();
    await vi.advanceTimersByTimeAsync(LATE);
    expect(t.fetch).toHaveBeenCalledTimes(1);
  });
});
