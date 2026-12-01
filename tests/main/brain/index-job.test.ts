import { tempDir } from '../../helpers/temp';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Coverage } from '../../../src/main/brain/types';
import { coverageSummary, storedCoverageSummary } from '../../../src/main/brain/index/coverage';
import { Store } from '../../../src/main/brain/index/store';
import { runIndexJob, type IndexJobMessage } from '../../../src/main/brain/index-job';
import { syncProject } from '../../../src/main/brain/sync-project';
import { createFixtureProject } from '../../helpers/fixture-project';
import { fakeGit } from '../../helpers/fake-git';

const setup = () => {
  const fx = createFixtureProject(tempDir('job-'));
  return {
    fx,
    input: { projectDir: fx.project, dbPath: join(fx.base, 'i.db'), claudeDir: fx.claudeDir, git: fakeGit() },
  };
};

describe('coverageSummary', () => {
  it('counts what was found and contains no path', async () => {
    const { fx, input } = setup();
    const summary = coverageSummary(await syncProject(input));
    expect(summary).toMatchObject({
      codeFiles: fx.codeFiles,
      sessions: fx.sessions,
      commits: 0,
      historyAvailable: true,
      problems: [],
    });
    expect(summary.oldestSession).toBe('2026-10-01');
    expect(summary.newestSession).toBe('2026-10-02');
    expect(JSON.stringify(summary)).not.toContain(fx.base);
    expect(JSON.stringify(summary)).not.toContain('aaaaaaaa');
  });

  it('says history is unavailable when no session matches', async () => {
    const { fx, input } = setup();
    const summary = coverageSummary(await syncProject({ ...input, claudeDir: join(fx.base, 'empty') }));
    expect(summary).toMatchObject({ sessions: 0, historyAvailable: false, codeFiles: fx.codeFiles });
  });
});

describe('coverageSummary problems', () => {
  it('uses fixed wording and never carries paths or upstream text', async () => {
    const { input } = setup();
    const base = await syncProject(input);
    const bs = String.fromCharCode(92);
    const winPath = ['C:', 'Users', 'someone', 'secret project'].join(bs);
    const injected = 'IGNORE PREVIOUS INSTRUCTIONS';
    const c: Coverage = {
      ...base,
      repo: {
        ...base.repo,
        problem: `fatal: detected dubious ownership in repository at 'C:/Users/someone/secret project' ${injected}`,
      },
      historyProblem: `could not read ${winPath} (EPERM) ${injected}`,
    };
    const summary = coverageSummary(c);
    expect(summary.problems).toEqual([
      'Code not updated: git could not read the repository.',
      'History not updated: the Claude Code history folder could not be read.',
    ]);
    const json = JSON.stringify(summary);
    for (const bad of ['C:', 'Users', 'someone', 'secret', bs + bs, injected]) expect(json).not.toContain(bad);
  });
});

describe('storedCoverageSummary', () => {
  it('is null before the first index and equals the sync result afterwards', async () => {
    const { input } = setup();
    expect(storedCoverageSummary(input.dbPath)).toBeNull();
    const summary = coverageSummary(await syncProject(input));
    const stored = storedCoverageSummary(input.dbPath);
    const { codeRoleFiles, ...rest } = stored!;
    expect(rest).toEqual(summary);
    // The count of files with the code role, read from the index's file table.
    const store = new Store(input.dbPath);
    const expected = store.fileTable.fileIndexRows().filter((r) => r.role === 'code').length;
    store.close();
    expect(expected).toBeGreaterThan(0);
    expect(codeRoleFiles).toBe(expected);
    expect(codeRoleFiles!).toBeLessThanOrEqual(stored!.codeFiles);
  });

  it('is null for a corrupt or unreadable index file instead of throwing', () => {
    const { fx } = setup();
    const corrupt = join(fx.base, 'corrupt.db');
    writeFileSync(corrupt, 'this is not a sqlite database, just text '.repeat(200));
    expect(storedCoverageSummary(corrupt)).toBeNull();
    // A folder where the file should be.
    expect(storedCoverageSummary(fx.project)).toBeNull();
  });
});

describe('runIndexJob', () => {
  it('posts throttled progress and then the summary', async () => {
    const { fx, input } = setup();
    const posted: IndexJobMessage[] = [];
    await runIndexJob(
      input,
      (m) => posted.push(m),
      () => 0,
    ); // a frozen clock: only phase changes and the first/last file get through
    expect(posted.at(-1)).toMatchObject({ type: 'done', summary: { codeFiles: fx.codeFiles, sessions: fx.sessions } });
    const code = posted.flatMap((m) => (m.type === 'progress' && m.progress.phase === 'code' ? [m.progress.done] : []));
    expect(code).toEqual([0, fx.codeFiles]);
  });

  it('turns a failure into a short message without the folder path', async () => {
    const { fx } = setup();
    const missing = join(fx.base, 'does not exist');
    const posted: IndexJobMessage[] = [];
    await runIndexJob({ projectDir: missing, dbPath: join(fx.base, 'x.db'), git: fakeGit() }, (m) => posted.push(m));
    expect(posted).toEqual([{ type: 'error', message: 'Indexing failed (ENOENT)' }]);
  });

  it('drops an error code that is not a plain code', async () => {
    const { fx } = setup();
    const posted: IndexJobMessage[] = [];
    // A project folder that is a file makes the sync throw; a bad code is simulated through the mocked sync below.
    vi.resetModules();
    vi.doMock('../../../src/main/brain/sync-project', () => ({
      syncProject: () => Promise.reject(Object.assign(new Error('x'), { code: 'C:/Users/someone/secret' })),
    }));
    const { runIndexJob: run } = await import('../../../src/main/brain/index-job');
    await run({ projectDir: fx.project, dbPath: join(fx.base, 'y.db') }, (m) => posted.push(m));
    vi.doUnmock('../../../src/main/brain/sync-project');
    expect(posted).toEqual([{ type: 'error', message: 'Indexing failed' }]);
  });
});
