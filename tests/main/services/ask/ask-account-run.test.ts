import { join } from 'node:path';
import { PlanRefusedError } from '../../../../src/main/ipc/user-facing-error';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AccountRun } from '../../../../src/main/services/account/run-log';
import { askQuestion, type AskDeps, type AskSink } from '../../../../src/main/services/ask/ask';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { createFixtureProject, type Fixture } from '../../../helpers/fixture-project';
import { markPrepared } from '../../../helpers/mark-prepared';
import { tempDir } from '../../../helpers/temp';

// A typed question has its own account run; a heard one belongs to its meeting's.

let fx: Fixture;
let dbPath: string;
beforeAll(async () => {
  fx = createFixtureProject(tempDir('ask-run-'));
  dbPath = join(fx.base, 'index.db');
  await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath, claudeDir: fx.claudeDir });
  markPrepared(dbPath);
});

const run = (id: string): AccountRun & { end: ReturnType<typeof vi.fn<AccountRun['end']>> } => ({
  tag: { kind: 'typed', id, project: 'ab'.repeat(16) },
  refused: vi.fn(),
  end: vi.fn<AccountRun['end']>(),
});

function rig(answer: (sink: Parameters<AskDeps['run']>[0]) => void = (s) => s.done(null, 'complete')) {
  const started: Array<ReturnType<typeof run>> = [];
  const given: Array<AccountRun | undefined> = [];
  const startRun = vi.fn(() => {
    const r = run(`typed-${started.length}`);
    started.push(r);
    return r;
  });
  const deps: AskDeps = {
    project: () => ({ path: fx.project }),
    indexPath: () => dbPath,
    settings: () => ({ llm: { provider: 'howdunnit', model: 'm', maxTokens: 700 } }),
    capabilities: () => ({ nativeCitations: true }),
    cancel: () => {},
    isIndexing: () => false,
    startRun,
    run: async (sink, _request, _trace, _signal, _inMeeting, account) => {
      given.push(account);
      sink.delta('text');
      answer(sink);
    },
  };
  const sink: AskSink = { delta: () => {}, reference: () => {}, done: () => {}, error: () => {} };
  return { deps, sink, started, given, startRun };
}

const question = 'Where do we claim jobs?';

describe('the account run of a question', () => {
  it('is new for each typed question, also during a meeting, and reported when the answer ends', async () => {
    const r = rig();
    await askQuestion({ projectId: 'p1', question, sink: r.sink }, r.deps);
    await askQuestion({ projectId: 'p1', question, inMeeting: true, sink: r.sink }, r.deps);
    expect(r.startRun.mock.calls).toEqual([
      ['typed', 'p1'],
      ['typed', 'p1'],
    ]);
    expect(r.given).toEqual(r.started);
    for (const s of r.started) expect(s.end).toHaveBeenCalledExactlyOnceWith({ outcome: 'done' });
  });

  it('that cannot start is told to the person, and nothing is sent', async () => {
    const r = rig();
    r.startRun.mockImplementation(() => {
      throw new PlanRefusedError('not saved');
    });
    const error = vi.spyOn(r.sink, 'error');
    await askQuestion({ projectId: 'p1', question, sink: r.sink }, r.deps);
    expect(error).toHaveBeenCalledExactlyOnceWith('not saved');
    expect(r.given).toEqual([]);
  });

  it('that failed is reported as failed', async () => {
    const r = rig((s) => s.error('no'));
    await askQuestion({ projectId: 'p1', question, sink: r.sink }, r.deps);
    expect(r.started[0].end).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed' });
  });

  it('that was cancelled is reported as stopped', async () => {
    const r = rig(() => undefined);
    await askQuestion({ projectId: 'p1', question, sink: r.sink }, r.deps);
    expect(r.started[0].end).toHaveBeenCalledExactlyOnceWith({ outcome: 'stopped' });
  });

  it('heard in a meeting is the meeting’s, which the answer neither starts nor ends', async () => {
    const r = rig();
    const meeting = run('meeting-1');
    await askQuestion({ projectId: 'p1', question, heard: [question], account: meeting, sink: r.sink }, r.deps);
    expect(r.startRun).not.toHaveBeenCalled();
    expect(r.given).toEqual([meeting]);
    expect(meeting.end).not.toHaveBeenCalled();
  });
});
