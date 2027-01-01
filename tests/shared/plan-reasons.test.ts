import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_REASONS,
  ACCOUNT_SENTENCES,
  LISTEN_REASONS,
  LISTEN_SENTENCES,
  accountReasonOfBody,
  accountSentence,
  dayOf,
  listenSentence,
} from '../../src/shared/account-reasons';
import { servicesNamedIn } from '../helpers/account-wording';

const LIMIT_CODES = [
  'allowance_used',
  'answers_used',
  'typed_used',
  'project_work_used',
  'history_waits',
  'projects_used',
] as const;
/** The limits that pass when the month starts again. A project place is freed by the person. */
const DATED = ['allowance_used', 'answers_used', 'typed_used', 'project_work_used', 'history_waits'] as const;
const RESETS = '2027-03-01T00:00:00.000Z';

describe('the limit refusal codes', () => {
  it.each(LIMIT_CODES)('%s is an account reason, read from the server body', (code) => {
    expect(ACCOUNT_REASONS).toContain(code);
    expect(accountReasonOfBody({ type: 'error', error: { type: code } })).toBe(code);
  });

  it.each(['typed_questions_used', 'new_pages_used', 'page_updates_used'])('%s is no code any more', (code) => {
    expect(accountReasonOfBody({ type: 'error', error: { type: code } })).toBeNull();
  });

  it.each(DATED)('%s names the day the account starts again, when it is known', (code) => {
    expect(accountSentence(code, RESETS)).toContain(dayOf(RESETS));
    expect(accountSentence(code, null)).toBe(ACCOUNT_SENTENCES[code]);
    expect(accountSentence(code, null)).not.toContain(dayOf(RESETS));
  });

  it('no free project place also names the account page', () => {
    expect(accountSentence('projects_used', null)).toContain('howdunnit.com');
  });

  it('hours used up and answers used up are told apart, dated and undated, for an answer and for listening', () => {
    for (const day of [RESETS, null]) {
      expect(accountSentence('answers_used', day)).not.toBe(accountSentence('allowance_used', day));
      expect(listenSentence('answers_used', day)).not.toBe(listenSentence('allowance_used', day));
    }
    expect(listenSentence('answers_used', RESETS)).toContain(dayOf(RESETS));
    expect(listenSentence('answers_used', null)).toBe(LISTEN_SENTENCES.answers_used);
  });

  it('a meeting refused for the hours names the day too', () => {
    expect(listenSentence('allowance_used', RESETS)).toContain(dayOf(RESETS));
    expect(listenSentence('allowance_used', null)).toBe(LISTEN_SENTENCES.allowance_used);
    expect(listenSentence('rate_limited', RESETS)).toBe(LISTEN_SENTENCES.rate_limited);
  });

  it('typed questions used up are told apart from the answers used up, dated and undated', () => {
    for (const day of [RESETS, null])
      expect(accountSentence('typed_used', day)).not.toBe(accountSentence('answers_used', day));
  });

  it('a meeting taken over by another is a code of its own, with no day to name', () => {
    expect(accountReasonOfBody({ type: 'error', error: { type: 'meeting_elsewhere' } })).toBe('meeting_elsewhere');
    expect(accountSentence('meeting_elsewhere', RESETS)).toBe(ACCOUNT_SENTENCES.meeting_elsewhere);
    expect(listenSentence('meeting_elsewhere', RESETS)).toBe(LISTEN_SENTENCES.meeting_elsewhere);
    expect(LISTEN_REASONS).toContain('meeting_elsewhere');
  });

  it('the day is written in UTC, as the server states it', () => {
    expect(dayOf('2027-03-01T00:00:00.000Z')).toBe('1 March');
  });

  it('no sentence names a service, and only the hours and the answers are listening reasons', () => {
    for (const code of LIMIT_CODES) {
      expect(servicesNamedIn(accountSentence(code, RESETS))).toEqual([]);
      expect(servicesNamedIn(ACCOUNT_SENTENCES[code])).toEqual([]);
    }
    expect(LISTEN_REASONS).toContain('allowance_used');
    expect(LISTEN_REASONS).toContain('answers_used');
    for (const code of ['typed_used', 'project_work_used', 'history_waits', 'projects_used'])
      expect(LISTEN_REASONS).not.toContain(code);
  });
});
