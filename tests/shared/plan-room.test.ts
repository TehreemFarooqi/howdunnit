import { describe, expect, it } from 'vitest';
import { fitJobs, pageGateOf, planCheckOf } from '../../src/shared/plan-room';
import type { ServerAccountStatus } from '../../src/shared/types';

const active = (used: Partial<{ newPages: number; pageUpdates: number }> = {}): ServerAccountStatus => ({
  signedIn: true,
  email: 'a@b.test',
  status: 'active',
  plan: { id: 'starter', name: 'Starter' },
  limits: { meetingMinutes: 240, typedQuestions: 500, newPages: 30, pageUpdates: 60, projects: 2 },
  used: { meetingMinutes: 0, typedQuestions: 0, newPages: 4, pageUpdates: 10, ...used },
  resetsAt: '2027-01-01T00:00:00.000Z',
});

describe('planCheckOf', () => {
  it('an active account has room equal to limit minus used, and the project limit', () => {
    expect(planCheckOf(active())).toEqual({
      kind: 'room',
      room: { newPages: 26, pageUpdates: 50 },
      projects: { limit: 2 },
    });
  });
  it('room never goes below zero', () => {
    expect(planCheckOf(active({ newPages: 99 }))).toMatchObject({ room: { newPages: 0 } });
  });
  it('a pending or stopped account is refused with that reason', () => {
    const base = active() as Extract<ServerAccountStatus, { email: string }>;
    expect(planCheckOf({ ...base, status: 'pending', plan: null, limits: null })).toEqual({
      kind: 'refused',
      reason: 'account_pending',
    });
    expect(planCheckOf({ ...base, status: 'stopped' })).toEqual({ kind: 'refused', reason: 'account_stopped' });
  });
  it('signed out, unreadable and unreachable are no check at all', () => {
    expect(planCheckOf({ signedIn: false })).toEqual({ kind: 'none' });
    expect(planCheckOf({ signedIn: true, unavailable: 'unreadable' })).toEqual({ kind: 'none' });
  });
});

describe('pageGateOf', () => {
  const none = { newPages: 0, pageUpdates: 0 };
  it('no page work means no refusal, whatever the room', () => {
    expect(pageGateOf(none, { updates: 0, created: 0, mapMayAdd: false, noGuide: false })).toBeNull();
  });
  it('work with room for at least one kind goes ahead', () => {
    expect(
      pageGateOf({ newPages: 0, pageUpdates: 3 }, { updates: 2, created: 1, mapMayAdd: false, noGuide: false }),
    ).toBeNull();
    expect(
      pageGateOf({ newPages: 3, pageUpdates: 0 }, { updates: 2, created: 1, mapMayAdd: false, noGuide: false }),
    ).toBeNull();
  });
  it('a first build with no new-page room is refused with the new-pages code', () => {
    expect(pageGateOf(none, { updates: 0, created: 0, mapMayAdd: true, noGuide: true })).toBe('new_pages_used');
  });
  it('only updates and none left is the updates code', () => {
    expect(
      pageGateOf({ newPages: 9, pageUpdates: 0 }, { updates: 2, created: 0, mapMayAdd: false, noGuide: false }),
    ).toBe('page_updates_used');
  });
});

describe('the room a project needs for new pages', () => {
  const begun = (created: number) => ({ updates: 0, created, mapMayAdd: false, noGuide: false });
  const gate = (newPages: number, work: ReturnType<typeof begun>) => pageGateOf({ newPages, pageUpdates: 0 }, work);

  it.each([
    ['no guide yet: eight', { updates: 0, created: 0, mapMayAdd: true, noGuide: true }, 8],
    ['a guide begun with three parts missing: all of them', begun(3), 3],
    ['a guide begun with twenty missing: eight', begun(20), 8],
  ])('%s', (_name, work, needed) => {
    expect(gate(needed - 1, work)).toBe('new_pages_used');
    expect(gate(needed, work)).toBeNull();
  });

  it('does not stop the updates a project can have', () => {
    expect(pageGateOf({ newPages: 1, pageUpdates: 3 }, { ...begun(5), updates: 2 })).toBeNull();
  });
});

describe('fitJobs', () => {
  type J = { id: string; kind: 'new' | 'update' | 'free' };
  const q: J[] = [
    { id: 's1', kind: 'update' },
    { id: 'n1', kind: 'new' },
    { id: 's2', kind: 'update' },
    { id: 'n2', kind: 'new' },
    { id: 'settings', kind: 'free' },
  ];
  const ids = (a: J[]) => a.map((j) => j.id);
  it('keeps jobs in queue order until the room of their kind is spent, and never cuts a free job', () => {
    const r = fitJobs(q, (j) => j.kind, { newPages: 1, pageUpdates: 1 });
    expect(ids(r.kept)).toEqual(['s1', 'n1', 'settings']);
    expect(ids(r.cut)).toEqual(['s2', 'n2']);
  });
  it('cuts nothing when there is room for all', () => {
    expect(fitJobs(q, (j) => j.kind, { newPages: 9, pageUpdates: 9 }).cut).toEqual([]);
  });
  it('with no room at all only the free job stays', () => {
    expect(ids(fitJobs(q, (j) => j.kind, { newPages: 0, pageUpdates: 0 }).kept)).toEqual(['settings']);
  });
});
