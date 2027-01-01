import { afterEach, describe, expect, it, vi } from 'vitest';
import { storedCoverageSummary } from '../../../../src/main/brain/index/coverage';
import { Store } from '../../../../src/main/brain/index/store';
import type { AccountRun } from '../../../../src/main/services/account/run-log';
import type { RunAgentOptions } from '../../../../src/main/services/llm/ai-sdk';
import type { RunKind } from '../../../../src/main/services/llm/provider';
import { MINING_INSTRUCTIONS } from '../../../../src/main/services/notes/decision-mining';
import { NotesService, type NotesDeps } from '../../../../src/main/services/notes/notes';
import { PlanRefusedError } from '../../../../src/main/ipc/user-facing-error';
import { commitDoc, seedMany, shaOf } from '../../../helpers/decision-mining';
import { dbPath, FN, FQ, goodRun, setup, settled } from '../../../helpers/notes-service';
import { rawSql } from '../../../helpers/raw-sql';

// Every model call of a preparation says which run it belongs to, and the run's report counts what the build counted.

vi.mock('../../../../src/shared/flavour', () => ({
  FLAVOUR: 'store',
  accountAvailable: () => true,
  BUILT_SERVER_ORIGIN: null,
}));

afterEach(() => vi.restoreAllMocks());

const refusal = (type: string): Error =>
  Object.assign(new Error('m'), {
    statusCode: 402,
    responseBody: JSON.stringify({ type: 'error', error: { type, message: 'm' } }),
  });

/** Later than the fixture project's own commits. */
const LATER = Date.now();

/** What a read of the project's history left: the commits numbered from each `from` to before its `to`, a higher number newer. */
function readCommits(...ranges: number[]): void {
  const docs: ReturnType<typeof commitDoc>[] = [];
  for (let i = 0; i < ranges.length; i += 2)
    for (let n = ranges[i]; n < ranges[i + 1]; n++) docs.push(commitDoc(shaOf(n), LATER + n, `Change ${n}`));
  inStore((s) => s.docs.replaceSource('git', docs));
}

const seed = (n: number): void => inStore((s) => seedMany(s, n));

/** One file changed since the last read, as the indexer would leave it. */
function changeFile(rel: string): void {
  inStore((s) => {
    s.meta.delete('changes-baseline');
    rawSql(s, 'DELETE FROM file_changes').run();
    rawSql(s, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run(rel, 'changed');
  });
}

function inStore<T>(f: (s: Store) => T): T {
  const s = new Store(dbPath);
  try {
    return f(s);
  } finally {
    s.close();
  }
}

interface Started extends AccountRun {
  refusals: Array<string | null | undefined>;
  ends: Array<Parameters<AccountRun['end']>[0]>;
}

function rig(over: { run?: NonNullable<NotesDeps['run']> } = {}) {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const runs: Started[] = [];
  const calls: RunAgentOptions[] = [];
  const startRun = vi.fn((kind: RunKind, _projectId: string): AccountRun => {
    const run: Started = {
      tag: { kind, id: `run-${runs.length}`, project: 'ab'.repeat(16) },
      refusals: [],
      ends: [],
      refused: (c) => void run.refusals.push(c),
      end: (o) => void run.ends.push(o),
    };
    runs.push(run);
    return run;
  });
  const s = setup({
    hasKey: () => true,
    startRun,
    run: async (opts) => {
      calls.push(opts);
      return (over.run ?? goodRun)(opts);
    },
  });
  s.state.provider = 'howdunnit';
  s.svc.grantConsent('p1');
  const build = async (): Promise<void> => {
    await s.svc.build('p1');
    await settled(s.svc);
  };
  return { ...s, runs, calls, build };
}

describe('the account run of a preparation', () => {
  it('goes with every call, guide and history alike, and is a preparation until the project was ready once', async () => {
    const r = rig();
    await r.build();
    expect(r.runs.map((x) => x.tag.kind)).toEqual(['preparation']);
    expect(r.calls.some((c) => c.instructions === MINING_INSTRUCTIONS)).toBe(true);
    expect(r.calls.some((c) => c.instructions !== MINING_INSTRUCTIONS)).toBe(true);
    for (const c of r.calls) expect(c.run).toEqual(r.runs[0].tag);

    await r.build();
    expect(r.runs.map((x) => x.tag.kind)).toEqual(['preparation', 'catch_up']);
  });

  it('is reported at its end with what the build counted', async () => {
    const r = rig();
    await r.build();
    const [{ ends }] = r.runs;
    expect(ends).toHaveLength(1);
    expect(ends[0].outcome).toBe('done');
    const read = storedCoverageSummary(dbPath)!;
    expect(read.codeFiles).toBeGreaterThan(0);
    const totals = inStore((s) => s.fileTable.readTotals());
    expect(totals.lines).toBeGreaterThan(0);
    expect(totals.characters).toBeGreaterThan(totals.lines);
    expect(ends[0].sizes).toMatchObject({
      codeFiles: read.codeFiles,
      ...totals,
      commits: read.commits,
      conversations: read.sessions,
      historyLeft: 0,
      parts: r.svc.status('p1').last!.pages!.written,
    });
    expect(ends[0].sizes!.historyRead).toBeGreaterThan(0);
  });

  it('of a catch-up also says what was new and whether the guide was written anew', async () => {
    const r = rig();
    await r.build();
    expect(r.runs[0].ends[0].sizes).not.toHaveProperty('newCommits');
    expect(r.runs[0].ends[0].sizes).not.toHaveProperty('newPieces');
    readCommits(1, 4);
    await r.build();
    expect(r.runs[1].ends[0].sizes).toMatchObject({ newCommits: 3, partsStale: 0, wholeGuide: 0 });
    r.svc.delete('p1');
    await r.build();
    expect(r.runs[2].ends[0].sizes).toMatchObject({ newCommits: 0, wholeGuide: 1 });
  });

  // Commits are told apart by their ids: a count says nothing after a rebase, or once more are made than are read.
  it.each([
    ['a rebase', [1, 501], [1, 481], [1001, 1021], 20],
    ['more commits than are read', [1, 501], [31, 501], [501, 531], 30],
    ['a branch switch, which reads the same commits', [1, 501], [251, 501], [1, 251], 0],
    ['a window that reaches further back', [31, 531], [31, 511], [11, 31], 0],
    ['a report of no commits', [1, 1], [1, 1], [1, 4], 3],
  ] as const)('counts the new commits after %s', async (_name, before, kept, added, expected) => {
    const r = rig();
    await r.build();
    readCommits(...before);
    await r.build();
    readCommits(...kept, ...added);
    await r.build();
    expect(r.runs[2].ends[0].sizes).toMatchObject({ newCommits: expected });
  });

  // Older than every commit of the last report is only what was not read then; the same time as the oldest is not older.
  it('counts as new a commit made at exactly the time of the oldest one reported', async () => {
    const r = rig();
    await r.build();
    readCommits(10, 13);
    await r.build();
    inStore((s) =>
      s.docs.replaceSource('git', [
        ...[10, 11, 12].map((n) => commitDoc(shaOf(n), LATER + n, `Change ${n}`)),
        commitDoc(shaOf(99), LATER + 10, 'Change 99'),
      ]),
    );
    await r.build();
    expect(r.runs[2].ends[0].sizes).toMatchObject({ newCommits: 1 });
  });

  it('counts as new only the pieces of history that were not there at the last report', async () => {
    let refused = false;
    const r = rig({
      run: async (opts) => {
        if (refused && opts.instructions === MINING_INSTRUCTIONS) throw refusal('history_waits');
        return goodRun(opts);
      },
    });
    await r.build();
    refused = true;
    seed(3);
    await r.build();
    expect(r.runs[1].ends[0].sizes).toMatchObject({ newPieces: 3, historyLeft: 3 });
    await r.build();
    expect(r.runs[2].ends[0].sizes).toMatchObject({ newPieces: 0, historyLeft: 3 });
  });

  it('adds up the files found changed until a report is sent, also over a restart', async () => {
    const r = rig();
    await r.build();
    changeFile(FN);
    r.svc.onIndexed('p1');
    changeFile(FQ);
    const again = new NotesService(r.deps);
    again.onIndexed('p1');
    await again.build('p1');
    await settled(again);
    expect(r.runs[1].ends[0].sizes).toMatchObject({ filesChanged: 2 });
    await again.build('p1');
    await settled(again);
    expect(r.runs[2].ends[0].sizes).not.toHaveProperty('filesChanged', expect.any(Number));
  });

  it('that the account refused is told the code, and ends as failed', async () => {
    const r = rig({
      run: async () => {
        throw refusal('project_work_used');
      },
    });
    await r.build();
    expect(r.runs[0].refusals).toContain('account:project_work_used');
    expect(r.runs[0].ends).toMatchObject([{ outcome: 'failed' }]);
  });

  it('that a meeting paused keeps its kind under a new number when it goes on', async () => {
    const store = new Store(dbPath);
    seedMany(store, 40);
    store.close();
    let first = true;
    let meet = (): void => undefined;
    let isReady = (): boolean => false;
    const r = rig({
      run: async (opts) => {
        if (first && opts.instructions === MINING_INSTRUCTIONS) {
          await vi.waitFor(() => expect(isReady()).toBe(true), { timeout: 20_000 });
          first = false;
          meet();
        }
        return goodRun(opts);
      },
    });
    meet = () => void (r.state.meeting = true);
    isReady = () => r.svc.status('p1').progress?.ready === true;
    await r.build();
    r.state.meeting = false;
    r.svc.meetingEnded();
    await settled(r.svc);
    expect(r.runs.map((x) => x.tag.kind)).toEqual(['preparation', 'preparation']);
    expect(new Set(r.runs.map((x) => x.tag.id)).size).toBe(2);
    expect(r.calls.at(-1)!.run).toEqual(r.runs[1].tag);
    expect(r.runs[0].ends).toMatchObject([{ outcome: 'stopped' }]);
  });
});

describe('a run that cannot start', () => {
  it('leaves the preparation unstarted, with no model call', async () => {
    let calls = 0;
    const s = setup({
      startRun: () => {
        throw new PlanRefusedError('not saved');
      },
      run: async (opts) => {
        calls++;
        return goodRun(opts);
      },
    });
    s.svc.grantConsent('p1');
    await expect(s.svc.build('p1')).rejects.toThrow('not saved');
    expect(calls).toBe(0);
    expect(s.svc.status('p1').running).toBe(false);
  });
});

describe('a damaged index as a build begins', () => {
  it('ends the build with an error and does not leave it running', async () => {
    let damaged = false;
    const r = rig();
    await r.build();
    const open = r.deps.openStore;
    r.deps.openStore = (id) => {
      const store = open(id)!;
      const read = store.decisions.minedEpisodes.bind(store.decisions);
      store.decisions.minedEpisodes = () => {
        if (!damaged) return read();
        damaged = false;
        throw new Error('database disk image is malformed');
      };
      return store;
    };
    damaged = true;
    await r.build();
    expect(r.svc.status('p1')).toMatchObject({ running: false, last: { reason: 'error' } });
    expect(r.runs[1].ends).toMatchObject([{ outcome: 'failed' }]);
  });
});
