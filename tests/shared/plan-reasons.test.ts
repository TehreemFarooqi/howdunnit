import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_REASONS,
  ACCOUNT_SENTENCES,
  LISTEN_REASONS,
  accountReasonOfBody,
} from '../../src/shared/account-reasons';
import { servicesNamedIn } from '../helpers/account-wording';

const PLAN_CODES = ['typed_questions_used', 'new_pages_used', 'page_updates_used'] as const;

describe('the plan refusal codes', () => {
  it.each(PLAN_CODES)('%s is an account reason, read from the server body', (code) => {
    expect(ACCOUNT_REASONS).toContain(code);
    expect(accountReasonOfBody({ type: 'error', error: { type: code } })).toBe(code);
  });

  it.each(PLAN_CODES)('%s has a sentence that names no service', (code) => {
    const sentence = ACCOUNT_SENTENCES[code];
    expect(sentence.length).toBeGreaterThan(0);
    expect(servicesNamedIn(sentence)).toEqual([]);
  });

  it('none of them is a listening reason: the listening server never sends them', () => {
    for (const code of PLAN_CODES) expect(LISTEN_REASONS).not.toContain(code);
  });
});
