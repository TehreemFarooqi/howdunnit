import { describe, expect, it } from 'vitest';
import { planCheckOf, planRefusalOf } from '../../../../src/main/services/account/plan-gate';
import type { ServerAccountStatus } from '../../../../src/shared/types';

type Active = Extract<ServerAccountStatus, { email: string }>;
const active: Active = {
  signedIn: true,
  email: 'a@b.test',
  status: 'active',
  plan: { id: 'solo', name: 'Solo' },
  limits: { meetingMinutes: 600, typedQuestions: 0, projects: 2 },
  used: { meetingMinutes: 599, typedQuestions: 0, projects: 1 },
  projectWorkUsed: true,
  answersUsedUp: true,
  resetsAt: null,
};

describe('planCheckOf', () => {
  it('an active account gives the server counts of projects, and decides nothing else', () => {
    expect(planCheckOf(active)).toEqual({ kind: 'plan', projects: { limit: 2, used: 1 } });
  });
  it('a pending or stopped account is refused with that reason', () => {
    expect(planCheckOf({ ...active, status: 'pending', plan: null, limits: null })).toEqual({
      kind: 'refused',
      reason: 'account_pending',
    });
    expect(planCheckOf({ ...active, status: 'stopped' })).toEqual({ kind: 'refused', reason: 'account_stopped' });
  });
  it('with more projects than places, a new one is refused and one the app knows goes on to the server', () => {
    const over = planCheckOf({
      ...active,
      limits: { ...active.limits!, projects: 1 },
      used: { ...active.used, projects: 3 },
    });
    expect(planRefusalOf(over, true)).toContain('1 project');
    expect(planRefusalOf(over)).toBeNull();
  });
  it.each([
    [1, 1, 1],
    [1, 3, 3],
    [2, 5, 4],
  ])('with %i places and %i projects held, says that %i must go', (limit, used, go) => {
    const full = planCheckOf({
      ...active,
      limits: { ...active.limits!, projects: limit },
      used: { ...active.used, projects: used },
    });
    const sentence = planRefusalOf(full, true)!;
    if (used > limit) expect(sentence).toContain(`${go} must go`);
    else expect(sentence).not.toContain('must go');
  });
  it('signed out, unreadable and unreachable are no check at all', () => {
    expect(planCheckOf({ signedIn: false })).toEqual({ kind: 'none' });
    expect(planCheckOf({ signedIn: true, unavailable: 'unreadable' })).toEqual({ kind: 'none' });
  });
});
