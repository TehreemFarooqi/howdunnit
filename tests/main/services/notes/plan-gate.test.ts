import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT_SENTENCES } from '../../../../src/shared/account-reasons';
import { PLAN_NEEDED_SENTENCE } from '../../../../src/shared/payments';
import type { PlanCheck } from '../../../../src/shared/plan-room';
import { fixtureRun, setup, storeRecord } from '../../../helpers/notes-service';

const room = (newPages: number, pageUpdates: number, projects = 2): PlanCheck => ({
  kind: 'room',
  room: { newPages, pageUpdates },
  projects: { limit: projects },
});

describe('the plan gate', () => {
  it('no account check means no refusal', async () => {
    const t = setup();
    expect(await t.svc.planGate('p1', { connecting: true })).toBeNull();
    t.close();
  });

  it('a pending account is told to choose a plan and a stopped one that it is stopped, before the store is touched', async () => {
    for (const [reason, sentence] of [
      ['account_pending', PLAN_NEEDED_SENTENCE],
      ['account_stopped', ACCOUNT_SENTENCES.account_stopped],
    ] as const) {
      const t = setup({ plan: async () => ({ kind: 'refused', reason }) });
      expect(await t.svc.planGate('p1', { connecting: true })).toBe(sentence);
      t.close();
    }
  });

  it('a project with no consent, at the limit of connected projects, is refused with the limit and the control that frees one', async () => {
    const t = setup({
      plan: async () => room(30, 60, 1),
      projectIds: () => ['p1', 'other'],
    });
    // the other project has its agreement on; p1 has none
    vi.spyOn(t.svc, 'agreed').mockImplementation((id: string) => id === 'other');
    const why = await t.svc.planGate('p1', { connecting: true });
    expect(why).toContain('1');
    expect(why).toContain('Remove project');
    expect(await t.svc.planGate('p1', { connecting: false })).toBeNull();
    t.close();
  });

  it('a project that is already connected is never counted against the limit', async () => {
    storeRecord({ on: true, history: true });
    const t = setup({ plan: async () => room(30, 60, 1), projectIds: () => ['p1'] });
    expect(await t.svc.planGate('p1', { connecting: true })).toBeNull();
    t.close();
  });

  it('no room for the work the project has is refused with the matching code sentence', async () => {
    const t = setup({ plan: async () => room(0, 0, 5) });
    expect(await t.svc.planGate('p1', { connecting: false })).toBe(ACCOUNT_SENTENCES.new_pages_used);
    t.close();
  });

  it('room for the work lets it start', async () => {
    const t = setup({ plan: async () => room(10, 10, 5) });
    expect(await t.svc.planGate('p1', { connecting: false })).toBeNull();
    t.close();
  });
});

describe('build() asks the gate', () => {
  it('refuses with the gate sentence and runs no model call', async () => {
    const log: string[] = [];
    const t = setup({ run: fixtureRun(log), plan: async () => ({ kind: 'refused', reason: 'account_stopped' }) });
    t.svc.grantConsent('p1');
    await expect(t.svc.build('p1')).rejects.toThrow(ACCOUNT_SENTENCES.account_stopped);
    expect(log).toEqual([]);
    expect(t.svc.status('p1').running).toBe(false);
    t.close();
  });
});

describe('whether a plan is needed first', () => {
  it('is true for a pending account only', async () => {
    const answers: [PlanCheck | undefined, boolean][] = [
      [{ kind: 'refused', reason: 'account_pending' }, true],
      [{ kind: 'refused', reason: 'account_stopped' }, false],
      [room(5, 5), false],
      [{ kind: 'none' }, false],
      [undefined, false],
    ];
    for (const [check, expected] of answers) {
      const t = setup(check ? { plan: async () => check } : {});
      expect(await t.svc.planNeeded()).toBe(expected);
      t.close();
    }
  });
});

describe('the refusal asked before anything is read', () => {
  it('is the sentence of a pending or stopped account, and null otherwise', async () => {
    const stopped = setup({ plan: async () => ({ kind: 'refused', reason: 'account_stopped' }) });
    expect(await stopped.svc.planRefusal()).toBe(ACCOUNT_SENTENCES.account_stopped);
    stopped.close();
    const pending = setup({ plan: async () => ({ kind: 'refused', reason: 'account_pending' }) });
    expect(await pending.svc.planRefusal()).toBe(PLAN_NEEDED_SENTENCE);
    pending.close();
    const funded = setup({ plan: async () => room(0, 0) });
    expect(await funded.svc.planRefusal()).toBeNull();
    funded.close();
    const none = setup();
    expect(await none.svc.planRefusal()).toBeNull();
    none.close();
  });
});
