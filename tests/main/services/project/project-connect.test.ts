import { describe, expect, it, vi } from 'vitest';
import type { IndexProgress } from '../../../../src/shared/types';
import { IndexCancelledError, UserFacingError } from '../../../../src/main/ipc/user-facing-error';
import {
  PlanNeededError,
  ProjectConnect,
  type ConnectDeps,
  MSG_CONNECT_BUSY,
  MSG_FOLDER_UNREADABLE,
} from '../../../../src/main/services/project/project-connect';
import { MEETING_RUNNING, PROVIDER_CHANGED_WHILE_READING } from '../../../../src/main/services/project/consent-text';
import { IndexProblemError } from '../../../../src/main/ipc/user-facing-error';
import type { CoverageSummary } from '../../../../src/shared/types';

function deps(over: Partial<ConnectDeps> = {}) {
  const calls: string[] = [];
  const d = {
    knows: vi.fn((id: string) => id === 'p1'),
    folderExists: vi.fn((_id: string) => true),
    blockedReason: vi.fn((_id: string): string | null => null),
    index: vi.fn(async (_id: string, _on: (p: unknown) => void) => void calls.push('index')),
    grantConsent: vi.fn((_id: string) => void calls.push('grant')),
    build: vi.fn(async (_id: string) => void calls.push('build')),
    onIndexed: vi.fn((_id: string, _o?: { autoStart: boolean }) => void calls.push('onIndexed')),
    report: vi.fn((_id: string, _m: string) => undefined),
    clearProblem: vi.fn((_id: string) => undefined),
    ...over,
  };
  return { d: d as unknown as ConnectDeps & typeof d, calls };
}

const prep = (
  c: ProjectConnect,
  id = 'p1',
  on: (p: IndexProgress) => void = () => undefined,
  stillAgreed: () => boolean = () => true,
) => c.prepare(id, on, stillAgreed);

describe('the agreement is checked again after the reading, before consent is written', () => {
  it('a provider changed while the folder was read: no consent, no build, and the card says the provider changed', async () => {
    const { d, calls } = deps();
    const c = new ProjectConnect(d);
    await prep(
      c,
      'p1',
      () => undefined,
      () => false,
    );
    await c.whenIdle();
    expect(calls).toEqual(['index', 'onIndexed']);
    expect(d.grantConsent).not.toHaveBeenCalled();
    expect(d.build).not.toHaveBeenCalled();
    expect(d.report).toHaveBeenCalledWith('p1', PROVIDER_CHANGED_WHILE_READING);
  });

  it('the check runs when the reading has ended, not when prepare is called', async () => {
    let agreed = true;
    let finishIndex: () => void = () => undefined;
    const { d } = deps({ index: vi.fn(() => new Promise<void>((r) => (finishIndex = r))) });
    const c = new ProjectConnect(d);
    await prep(
      c,
      'p1',
      () => undefined,
      () => agreed,
    );
    agreed = false; // the settings change while the folder is still being read
    finishIndex();
    await c.whenIdle();
    expect(d.grantConsent).not.toHaveBeenCalled();
    expect(d.build).not.toHaveBeenCalled();
  });

  it('a build that cannot start says why first, whatever the provider check would say', async () => {
    const { d } = deps({ blockedReason: vi.fn(() => MEETING_RUNNING) });
    const c = new ProjectConnect(d);
    await prep(
      c,
      'p1',
      () => undefined,
      () => false,
    );
    await c.whenIdle();
    expect(d.report).toHaveBeenCalledTimes(1);
    expect(d.report).toHaveBeenCalledWith('p1', MEETING_RUNNING);
    expect(d.grantConsent).not.toHaveBeenCalled();
  });
});

describe('ProjectConnect.prepare', () => {
  it('clears an old not-started reason before any work, and not when the prepare is refused', async () => {
    {
      const { d } = deps();
      const c = new ProjectConnect(d);
      await prep(c);
      await c.whenIdle();
      expect(d.clearProblem).toHaveBeenCalledWith('p1');
      expect(vi.mocked(d.clearProblem).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(d.index).mock.invocationCallOrder[0],
      );
    }
    const { d } = deps();
    await expect(prep(new ProjectConnect(d), 'nope')).rejects.toThrow('Unknown project.');
    expect(d.clearProblem).not.toHaveBeenCalled();
  });

  it('indexes, grants consent after indexing, then builds', async () => {
    const calls: string[] = [];
    const { d } = deps({
      index: vi.fn(async () => void calls.push('index')),
      onIndexed: vi.fn(() => void calls.push('onIndexed')),
      blockedReason: vi.fn(() => (calls.push('blocked'), null)),
      grantConsent: vi.fn(() => void calls.push('grant')),
      build: vi.fn(async () => void calls.push('build')),
    });
    const c = new ProjectConnect(d);
    await prep(c);
    await c.whenIdle();
    // The staleness pass runs first so the first read's change log is consumed: a later catch-up then counts only real changes.
    expect(calls).toEqual(['index', 'onIndexed', 'blocked', 'grant', 'build']);
    expect(d.grantConsent).toHaveBeenCalledWith('p1');
    expect(d.onIndexed).toHaveBeenCalledWith('p1', { autoStart: false });
  });

  it('an unknown id throws before anything is indexed', async () => {
    const { d } = deps();
    const c = new ProjectConnect(d);
    await expect(prep(c, 'nope')).rejects.toThrow('Unknown project.');
    expect(d.index).not.toHaveBeenCalled();
    expect(c.inFlight).toBe(false);
  });

  it('forwards index progress to the caller', async () => {
    const { d } = deps({ index: vi.fn(async (_id: string, on: (p: unknown) => void) => on({ phase: 'files' })) });
    const seen: unknown[] = [];
    const c = new ProjectConnect(d);
    await prep(c, 'p1', (p) => seen.push(p));
    await c.whenIdle();
    expect(seen).toEqual([{ phase: 'files' }]);
  });

  it('a failed index builds nothing and grants nothing', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { d } = deps({ index: vi.fn(async () => Promise.reject(new Error('boom'))) });
    const c = new ProjectConnect(d);
    await prep(c);
    await c.whenIdle();
    expect(d.grantConsent).not.toHaveBeenCalled();
    expect(d.build).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('a blocked build (no key) still leaves the index and does not throw', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { d } = deps({ build: vi.fn(async () => Promise.reject(new Error('Add an API key for Anthropic first.'))) });
    const c = new ProjectConnect(d);
    await prep(c);
    await expect(c.whenIdle()).resolves.toBeUndefined();
    expect(d.index).toHaveBeenCalled();
    err.mockRestore();
  });
});

describe('ProjectConnect guards', () => {
  it('stays in flight from the call until the index job ends, and the hand-off to the build', async () => {
    let done: () => void = () => undefined;
    let built: () => void = () => undefined;
    const { d } = deps({
      index: vi.fn(() => new Promise<void>((r) => (done = r))),
      build: vi.fn(() => new Promise<void>((r) => (built = r))),
    });
    const c = new ProjectConnect(d);
    expect(c.inFlight).toBe(false);
    await prep(c);
    expect(c.inFlight).toBe(true);
    done();
    await new Promise((r) => setTimeout(r, 5));
    expect(d.build).toHaveBeenCalled();
    expect(c.inFlight).toBe(true);
    built();
    await c.whenIdle();
    expect(c.inFlight).toBe(false);
  });

  it('refuses a second prepare while the first one is still indexing', async () => {
    let done: () => void = () => undefined;
    const { d } = deps({ index: vi.fn(() => new Promise<void>((r) => (done = r))) });
    const c = new ProjectConnect(d);
    await prep(c);
    await expect(prep(c)).rejects.toThrow(MSG_CONNECT_BUSY);
    expect(d.index).toHaveBeenCalledTimes(1);
    done();
    await c.whenIdle();
    await expect(prep(c)).resolves.toBeUndefined();
  });

  it('two prepares started together run one job', async () => {
    const { d } = deps();
    const c = new ProjectConnect(d);
    const results = await Promise.allSettled([prep(c), prep(c)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await c.whenIdle();
    expect(d.index).toHaveBeenCalledTimes(1);
  });

  it('surfaces an index that cannot start because another job runs', async () => {
    const { d } = deps({
      index: vi.fn(async () =>
        Promise.reject(new UserFacingError('Another project is indexing. Try again when it finishes.')),
      ),
    });
    const c = new ProjectConnect(d);
    await expect(prep(c)).rejects.toThrow('Another folder is indexing. Try again when it finishes.');
    await c.whenIdle();
    expect(d.grantConsent).not.toHaveBeenCalled();
    expect(c.inFlight).toBe(false);
  });

  it('writes no consent and builds nothing when the key was removed while indexing; the reason is reported', async () => {
    let blocked: string | null = null;
    const { d, calls } = deps({
      index: vi.fn(async () => void (blocked = 'Add an API key for Anthropic first.')),
      blockedReason: vi.fn(() => blocked),
    });
    const c = new ProjectConnect(d);
    await prep(c);
    await c.whenIdle();
    expect(d.grantConsent).not.toHaveBeenCalled();
    expect(d.build).not.toHaveBeenCalled();
    expect(d.report).toHaveBeenCalledWith('p1', 'Add an API key for Anthropic first.');
    expect(calls).toEqual(['onIndexed']);
  });

  it('writes no consent and builds nothing when a meeting started while indexing', async () => {
    let blocked: string | null = null;
    const { d } = deps({
      index: vi.fn(async () => void (blocked = MEETING_RUNNING)),
      blockedReason: vi.fn(() => blocked),
    });
    const c = new ProjectConnect(d);
    await prep(c);
    await c.whenIdle();
    expect(d.grantConsent).not.toHaveBeenCalled();
    expect(d.report).toHaveBeenCalledWith('p1', MEETING_RUNNING);
  });

  it('a read the user stopped reports nothing and starts nothing; a read that failed still reports the sentence', async () => {
    const { d, calls } = deps({ index: vi.fn(async () => Promise.reject(new IndexCancelledError())) });
    const c = new ProjectConnect(d);
    await prep(c);
    await c.whenIdle();
    expect(d.report).not.toHaveBeenCalled();
    expect(d.onIndexed).not.toHaveBeenCalled();
    expect(d.grantConsent).not.toHaveBeenCalled();
    expect(calls).not.toContain('build');
    expect(c.inFlight).toBe(false);
    // A cancel that arrives before the first tick is a stop too, not "another folder is indexing".
    const early = deps({ index: vi.fn(() => Promise.reject(new IndexCancelledError())) });
    const c2 = new ProjectConnect(early.d);
    await expect(prep(c2)).resolves.toBeUndefined();
    await c2.whenIdle();
    expect(early.d.report).not.toHaveBeenCalled();
  });
  it('reports a failed read and releases busy', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { d } = deps({ index: vi.fn(async () => Promise.reject(new Error('C:\\secret'))) });
    const c = new ProjectConnect(d);
    await prep(c);
    await c.whenIdle();
    expect(d.report).toHaveBeenCalledWith(
      'p1',
      'This project could not be read. Check that the folder still exists, then try again.',
    );
    expect(c.inFlight).toBe(false);
    expect(JSON.stringify(err.mock.calls)).not.toContain('secret');
    err.mockRestore();
  });

  it('refuses up front when the folder does not exist, and releases busy', async () => {
    const { d } = deps({ folderExists: vi.fn(() => false) });
    const c = new ProjectConnect(d);
    await expect(prep(c)).rejects.toThrow(MSG_FOLDER_UNREADABLE);
    expect(d.index).not.toHaveBeenCalled();
    expect(c.inFlight).toBe(false);
    await expect(prep(c)).rejects.toThrow(MSG_FOLDER_UNREADABLE);
  });

  it('reports a user-facing build problem and logs only a fixed category for other errors', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const a = deps({
      build: vi.fn(async () => Promise.reject(new UserFacingError('Add an API key for Anthropic first.'))),
    });
    const c1 = new ProjectConnect(a.d);
    await prep(c1);
    await c1.whenIdle();
    expect(a.d.report).toHaveBeenCalledWith('p1', 'Add an API key for Anthropic first.');
    const b = deps({ build: vi.fn(async () => Promise.reject(new Error('C:secretpath'))) });
    const c2 = new ProjectConnect(b.d);
    await prep(c2);
    await c2.whenIdle();
    expect(b.d.report).not.toHaveBeenCalled();
    expect(JSON.stringify(err.mock.calls)).not.toContain('secret');
    err.mockRestore();
  });
});

describe('an account with no plan yet', () => {
  it('is told to choose a plan, and nothing is read, indexed or built', async () => {
    const { d, calls } = deps({ planNeeded: vi.fn(async () => true), planGate: vi.fn(async () => 'No room.') });
    const c = new ProjectConnect(d);
    await expect(prep(c)).rejects.toBeInstanceOf(PlanNeededError);
    expect(d.index).not.toHaveBeenCalled();
    expect(d.planGate).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(c.inFlight).toBe(false);
  });

  it('an account with a plan goes on', async () => {
    const { d } = deps({ planNeeded: vi.fn(async () => false) });
    await prep(new ProjectConnect(d));
    expect(d.index).toHaveBeenCalled();
  });
});

describe('the plan gate before reading', () => {
  it('a refusal shows its sentence and nothing is read, indexed or built', async () => {
    const { d, calls } = deps({ planGate: vi.fn(async () => 'No room.') });
    const c = new ProjectConnect(d);
    await expect(prep(c)).rejects.toThrow('No room.');
    expect(d.index).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(c.inFlight).toBe(false);
  });

  it('no gate or no refusal goes on as before', async () => {
    const { d } = deps({ planGate: vi.fn(async () => null) });
    await prep(new ProjectConnect(d));
    expect(d.index).toHaveBeenCalled();
  });
});

describe('a reading that could not read the code', () => {
  it('says why, and agrees to and builds nothing', async () => {
    const summary = { codeProblem: 'why the code was not read' } as CoverageSummary;
    const { d } = deps({ index: vi.fn(async () => summary) });
    const c = new ProjectConnect(d);
    await prep(c);
    await c.whenIdle();
    expect(d.report).toHaveBeenCalledWith('p1', summary.codeProblem);
    expect(d.grantConsent).not.toHaveBeenCalled();
    expect(d.build).not.toHaveBeenCalled();
  });
});

describe('a reading that failed for a reason the person can act on', () => {
  it('gives the reason the read gave', async () => {
    const { d } = deps({ index: vi.fn(async () => Promise.reject(new IndexProblemError('what to do about it'))) });
    const c = new ProjectConnect(d);
    await prep(c);
    await c.whenIdle();
    expect(d.report).toHaveBeenCalledWith('p1', 'what to do about it');
  });
});
