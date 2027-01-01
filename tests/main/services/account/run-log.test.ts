import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as RunLog from '../../../../src/main/services/account/run-log';

// What the app reports about a run of its own work: once, numbers and fixed words only, and never from the GitHub build.

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '' } }));

const PROJECT = 'ab'.repeat(16);

async function load(flavour: 'store' | 'github') {
  vi.resetModules();
  vi.doMock('../../../../src/shared/flavour', () => ({
    FLAVOUR: flavour,
    BUILT_SERVER_ORIGIN: null,
    accountAvailable: () => flavour === 'store',
  }));
  return (await import('../../../../src/main/services/account/run-log')) as typeof RunLog;
}

const deps = () => {
  let now = 1_000;
  const posted: Array<{ path: string; body: Record<string, unknown> }> = [];
  return {
    posted,
    pass: (ms: number) => void (now += ms),
    project: vi.fn(() => PROJECT as string | null),
    post: vi.fn(async (path: string, body: unknown) => {
      posted.push({ path, body: body as Record<string, unknown> });
    }),
    now: () => now,
  };
};

beforeEach(() => vi.resetModules());
afterEach(() => vi.restoreAllMocks());

describe('a project whose number cannot be saved', () => {
  const unsaved = () => {
    const d = deps();
    d.project.mockImplementation(() => {
      throw new Error('EPERM');
    });
    return d;
  };

  it('starts nothing in the account build, and says so to the person', async () => {
    const { startRun } = await load('store');
    const { PlanRefusedError } = await import('../../../../src/main/ipc/user-facing-error');
    expect(() => startRun('typed', 'p1', unsaved())).toThrow(PlanRefusedError);
  });

  it('is of no matter in the GitHub build', async () => {
    const { startRun } = await load('github');
    expect(startRun('typed', 'p1', unsaved())).toBeNull();
  });
});

describe('the code a run is reported with', () => {
  it('is a limit of the plan before a refusal met earlier', async () => {
    const { startRun } = await load('store');
    const d = deps();
    const run = startRun('preparation', 'p1', d)!;
    run.refused('account:rate_limited');
    run.refused('account:allowance_used');
    run.end({ outcome: 'failed' });
    expect(d.posted[0]!.body).toMatchObject({ outcome: 'limit', reason: 'allowance_used' });
  });
});

describe('a run in the account build', () => {
  it('has a new number each time, with its kind and the project’s own number', async () => {
    const { startRun } = await load('store');
    const d = deps();
    const a = startRun('typed', 'p1', d)!;
    const b = startRun('typed', 'p1', d)!;
    expect(a.tag).toEqual({ kind: 'typed', id: expect.stringMatching(/^[0-9a-f-]{36}$/), project: PROJECT });
    expect(b.tag.id).not.toBe(a.tag.id);
  });

  it('is reported once at its end, with exactly the server’s fields and no name it does not know', async () => {
    const { startRun } = await load('store');
    const d = deps();
    const run = startRun('meeting', 'p1', d)!;
    d.pass(61_400);
    run.end({ outcome: 'done', sizes: { turns: 4, answersAuto: undefined, answersAsked: 0 } });
    run.end({ outcome: 'failed' });
    expect(d.posted).toEqual([
      {
        path: '/app/run',
        body: {
          run: run.tag.id,
          kind: 'meeting',
          project: PROJECT,
          outcome: 'done',
          reason: null,
          seconds: 61,
          sizes: { turns: 4, answersAsked: 0 },
        },
      },
    ]);
  });

  it.each(['allowance_used', 'answers_used', 'typed_used', 'project_work_used', 'history_waits', 'projects_used'])(
    'that met %s ends as limit with that code, whatever else it says',
    async (code) => {
      const { startRun } = await load('store');
      const d = deps();
      const run = startRun('preparation', 'p1', d)!;
      run.refused(`account:${code}`);
      run.refused('account:rate_limited');
      run.end({ outcome: 'done' });
      expect(d.posted[0].body).toMatchObject({ outcome: 'limit', reason: code });
    },
  );

  it('that met another refusal keeps its outcome and names the code, and a provider’s own trouble names nothing', async () => {
    const { startRun } = await load('store');
    const d = deps();
    const run = startRun('typed', 'p1', d)!;
    run.refused('account:hosted_paused');
    run.end({ outcome: 'failed' });
    const other = startRun('typed', 'p1', d)!;
    other.refused('rate limit');
    other.end({ outcome: 'failed' });
    expect(d.posted.map((p) => p.body.reason)).toEqual(['hosted_paused', null]);
  });

  it('that another meeting took over keeps its outcome, which is no failure and no limit', async () => {
    const { startRun } = await load('store');
    const d = deps();
    const run = startRun('meeting', 'p1', d)!;
    run.refused('account:meeting_elsewhere');
    run.end({ outcome: 'done' });
    expect(d.posted[0]!.body).toMatchObject({ outcome: 'done', reason: 'meeting_elsewhere' });
  });

  it('says nothing and holds nothing up when the report cannot be sent', async () => {
    const { startRun } = await load('store');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const d = deps();
    d.post.mockRejectedValue(new Error('offline'));
    const run = startRun('typed', 'p1', d)!;
    expect(run.end({ outcome: 'done' })).toBeUndefined();
    await new Promise((r) => setTimeout(r, 0));
    expect(d.post).toHaveBeenCalledOnce();
    expect(logged).not.toHaveBeenCalled();
    expect(warned).not.toHaveBeenCalled();
  });

  it('tells the server a removed project’s place is free', async () => {
    const { freeProjectPlace } = await load('store');
    const d = deps();
    freeProjectPlace(PROJECT, d);
    expect(d.posted).toEqual([{ path: '/app/project/remove', body: { project: PROJECT } }]);
  });
});

describe('the GitHub build', () => {
  it('has no runs, makes no project number and sends nothing', async () => {
    const { startRun, freeProjectPlace } = await load('github');
    const d = deps();
    for (const kind of ['preparation', 'catch_up', 'meeting', 'typed'] as const)
      expect(startRun(kind, 'p1', d)).toBeNull();
    freeProjectPlace(PROJECT, d);
    expect(d.project).not.toHaveBeenCalled();
    expect(d.post).not.toHaveBeenCalled();
  });
});
