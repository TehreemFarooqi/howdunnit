import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT_SENTENCES } from '../../../../src/shared/account-reasons';
import { PLAN_NEEDED_SENTENCE } from '../../../../src/shared/payments';
import type { PlanCheck } from '../../../../src/shared/plan-room';
import { BUILD_RUNNING, type NotesService } from '../../../../src/main/services/notes/notes';
import { CatchUp, notesCatchUpDeps } from '../../../../src/main/services/notes/catch-up';
import { Store } from '../../../../src/main/brain/index/store';
import { rawSql } from '../../../helpers/raw-sql';
import { writtenBefore } from '../../../helpers/changed';
import { dbPath, FN, fixtureRun, settled, setup, storeRecord } from '../../../helpers/notes-service';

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

  it('too little room for a first guide is refused, saying how many pages are left and how many are needed', async () => {
    const t = setup({ plan: async () => room(3, 0, 5) });
    const said = await t.svc.planGate('p1', { connecting: true });
    expect(said).toMatch(/\b8\b.*\b3\b/);
    t.close();
  });

  it('a run that would start after a code change sends nothing without room, and says why', async () => {
    storeRecord({ on: true, history: true });
    const log: string[] = [];
    let check: PlanCheck = { kind: 'none' };
    const t = setup({ run: fixtureRun(log), plan: async () => check });
    await t.svc.build('p1');
    await settled(t.svc);
    log.length = 0;
    const s = new Store(dbPath);
    s.meta.delete('changes-baseline');
    rawSql(s, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run(FN, 'deleted');
    writtenBefore(s, FN);
    s.close();
    check = { kind: 'refused', reason: 'account_stopped' };
    t.svc.onIndexed('p1', { autoStart: true });
    await settled(t.svc);
    expect(log).toEqual([]);
    expect(t.svc.status('p1').last).toMatchObject({
      reason: 'not-started',
      message: ACCOUNT_SENTENCES.account_stopped,
    });
    t.close();
  });

  it.each([
    ['has counted lets it start with no room left', { counted: true }, null],
    ['may never have seen needs room like a new one', {}, expect.stringContaining('project-note pages')],
  ])('a part whose page the account %s', async (_, seen, said) => {
    const t = setup({ plan: async () => room(0, 0, 5) });
    storeRecord({ on: true, history: true });
    const s = new Store(dbPath);
    s.meta.set('guide-keys', JSON.stringify({ sorting: { key: `new:${'a'.repeat(32)}`, ...seen } }));
    s.close();
    expect(await t.svc.planGate('p1', { connecting: false })).toEqual(said);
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

describe('build() while the plan check is pending', () => {
  const pendingPlan = () => {
    let release!: (c: PlanCheck) => void;
    const promise = new Promise<PlanCheck>((r) => (release = r));
    return { plan: () => promise, release };
  };

  it('counts as running, and a second build is refused at once', async () => {
    const log: string[] = [];
    const gate = pendingPlan();
    const t = setup({ run: fixtureRun(log), plan: gate.plan });
    t.svc.grantConsent('p1');
    const first = t.svc.build('p1');
    expect(t.svc.status('p1').running).toBe(true);
    await expect(t.svc.build('p1')).rejects.toThrow(BUILD_RUNNING);
    gate.release({ kind: 'refused', reason: 'account_stopped' });
    await expect(first).rejects.toThrow(ACCOUNT_SENTENCES.account_stopped);
    t.close();
  });

  it('a refusal ends the running state and its sentence can then be reported', async () => {
    const gate = pendingPlan();
    const t = setup({ plan: gate.plan });
    t.svc.grantConsent('p1');
    const first = t.svc.build('p1');
    gate.release({ kind: 'refused', reason: 'account_stopped' });
    await expect(first).rejects.toThrow(ACCOUNT_SENTENCES.account_stopped);
    expect(t.svc.status('p1').running).toBe(false);
    t.svc.reportProblem('p1', ACCOUNT_SENTENCES.account_stopped);
    const last = t.svc.status('p1').last;
    expect(last?.reason).toBe('not-started');
    expect(last?.message).toBe(ACCOUNT_SENTENCES.account_stopped);
    t.close();
  });

  it('Stop during the check starts nothing and records nothing', async () => {
    const log: string[] = [];
    const gate = pendingPlan();
    const t = setup({ run: fixtureRun(log), plan: gate.plan });
    t.svc.grantConsent('p1');
    const first = t.svc.build('p1');
    t.svc.stop('p1');
    gate.release(room(30, 60, 5));
    await expect(first).resolves.toBeUndefined();
    expect(t.svc.status('p1').running).toBe(false);
    expect(t.svc.status('p1').last).toBeNull();
    expect(log).toEqual([]);
    t.close();
  });
});

describe('Catch up on changes and the plan check', () => {
  // Wired as the app wires it; the folder read itself is not under test.
  const catchUp = (svc: NotesService) =>
    new CatchUp({ knows: (id) => id === 'p1', index: async () => undefined, ...notesCatchUpDeps(svc) });

  /** A prepared project with one changed file, so Catch up on changes has a page to rewrite. `plan` answers every check. */
  async function preparedWithAChange(log: string[], plan: { answer: () => Promise<PlanCheck> }) {
    const t = setup({ run: fixtureRun(log), plan: () => plan.answer() });
    t.svc.grantConsent('p1');
    await t.svc.build('p1');
    await settled(t.svc);
    const s = new Store(dbPath);
    s.meta.delete('changes-baseline');
    rawSql(s, 'DELETE FROM file_changes').run();
    rawSql(s, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run(FN, 'deleted');
    s.close();
    log.length = 0;
    return t;
  }

  it('counts as running from the end of the read until the check answers', async () => {
    const plan = { answer: async (): Promise<PlanCheck> => room(30, 60, 5) };
    const t = await preparedWithAChange([], plan);
    let checks = 0;
    let release!: (c: PlanCheck) => void;
    const later = new Promise<PlanCheck>((r) => (release = r));
    // The check before the folder is read answers at once; every check after the read waits.
    plan.answer = () => (++checks === 1 ? Promise.resolve(room(30, 60, 5)) : later);
    const run = catchUp(t.svc).run('p1', () => undefined);
    await vi.waitFor(() => expect(checks).toBeGreaterThan(1));
    expect(t.svc.status('p1').running).toBe(true);
    release({ kind: 'refused', reason: 'account_stopped' });
    await run.catch(() => undefined);
    expect(t.svc.status('p1').running).toBe(false);
    t.close();
  });

  it('a plan with no room is the blocked reason of the catch-up, and no model call runs', async () => {
    const log: string[] = [];
    const plan = { answer: async (): Promise<PlanCheck> => room(30, 60, 5) };
    const t = await preparedWithAChange(log, plan);
    plan.answer = async () => room(30, 0, 5);
    const res = await catchUp(t.svc).run('p1', () => undefined);
    expect(res.started).toBe(false);
    expect(res.blocked).toBe(ACCOUNT_SENTENCES.page_updates_used);
    expect(log).toEqual([]);
    expect(t.svc.status('p1').running).toBe(false);
    t.close();
  });
});

describe('a refresh pass deferred during the plan check', () => {
  it('runs after a refusal and after Stop', async () => {
    for (const end of ['refuse', 'stop'] as const) {
      let release!: (c: PlanCheck) => void;
      const promise = new Promise<PlanCheck>((r) => (release = r));
      const t = setup({ plan: () => promise });
      t.svc.grantConsent('p1');
      const pass = vi.spyOn(t.svc, 'onIndexed');
      const first = t.svc.build('p1');
      expect(t.svc.onIndexed('p1', { autoStart: false })).toBeNull();
      expect(pass).toHaveBeenCalledTimes(1);
      if (end === 'stop') t.svc.stop('p1');
      release(end === 'stop' ? room(30, 60, 5) : { kind: 'refused', reason: 'account_stopped' });
      if (end === 'stop') await first;
      else await expect(first).rejects.toThrow(ACCOUNT_SENTENCES.account_stopped);
      expect(pass).toHaveBeenCalledTimes(2);
      expect(pass).toHaveBeenLastCalledWith('p1', { autoStart: false });
      t.close();
    }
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
