import { describe, expect, it } from 'vitest';
import { typedLineOf as lineAt } from '../../../../src/renderer/app/ask/typed-left';
import type { AccountStatus } from '../../../../src/shared/types';

// What the Ask view says of the month's typed questions. The numbers and the day are the server's.

type Readable = Extract<AccountStatus, { email: string }>;
const RESETS = '2027-03-01T00:00:00.000Z';
const typedLineOf = (s: AccountStatus | null): string | null => lineAt(s, Date.parse(RESETS) - 1);
const status = (used: number, over: Partial<Readable> = {}): Readable => ({
  signedIn: true,
  email: 'a@b.test',
  status: 'active',
  plan: { id: 'starter', name: 'Starter' },
  limits: { meetingMinutes: 100, typedQuestions: 9, projects: 2 },
  used: { meetingMinutes: 0, typedQuestions: used, projects: 1 },
  projectWorkUsed: false,
  answersUsedUp: false,
  resetsAt: RESETS,
  ...over,
});

describe('the typed questions left', () => {
  it('are not spoken of while more than a third is left', () => {
    expect(typedLineOf(status(0))).toBeNull();
    expect(typedLineOf(status(5))).toBeNull();
  });

  it('are counted from a third down', () => {
    expect(typedLineOf(status(6))).toContain('3 typed questions left');
    expect(typedLineOf(status(8))).toContain('1 typed question left');
    // A third of 10 is not a whole number: 4 of 10 is more than a third.
    const ten = { meetingMinutes: 100, typedQuestions: 10, projects: 2 };
    expect(typedLineOf(status(6, { limits: ten }))).toBeNull();
    expect(typedLineOf(status(7, { limits: ten }))).toContain('3 typed questions left');
  });

  it('at none, say the day new ones arrive', () => {
    expect(typedLineOf(status(9))).toContain('1 March');
    expect(typedLineOf(status(12))).toContain('1 March');
    expect(typedLineOf(status(12))).not.toMatch(/-\d/);
  });

  it('at none with no day known, name none; a plan that is ending is promised nothing', () => {
    const renewing = typedLineOf(status(9, { resetsAt: null }))!;
    expect(renewing).toContain('next month');
    expect(renewing).not.toContain('1 March');
    const ending = { period: 'month' as const, status: 'scheduled_cancel', renewsAt: null, endsAt: RESETS };
    const last = typedLineOf(status(9, { resetsAt: null, billing: ending }))!;
    expect(last).not.toBeNull();
    expect(last).not.toContain('next month');
  });

  it('are not spoken of once the next month has started: the numbers are the last month’s', () => {
    expect(lineAt(status(9), Date.parse(RESETS))).toBeNull();
    expect(lineAt(status(6), Date.parse(RESETS) + 1)).toBeNull();
    expect(lineAt(status(6), Date.parse(RESETS) - 1)).not.toBeNull();
  });

  it('are not counted while the answers of the month are used up', () => {
    expect(typedLineOf(status(6, { answersUsedUp: true }))).toBeNull();
    expect(typedLineOf(status(9, { answersUsedUp: true }))).toBeNull();
  });

  it('are not spoken of with no account to read, or no plan', () => {
    expect(typedLineOf(null)).toBeNull();
    expect(typedLineOf({ signedIn: false })).toBeNull();
    expect(typedLineOf({ signedIn: true, unavailable: 'unreadable' })).toBeNull();
    expect(typedLineOf(status(9, { status: 'pending', plan: null, limits: null }))).toBeNull();
    expect(typedLineOf(status(9, { status: 'stopped' }))).toBeNull();
  });
});
