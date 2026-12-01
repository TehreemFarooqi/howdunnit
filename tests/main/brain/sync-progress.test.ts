import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { syncProject } from '../../../src/main/brain/sync-project';
import { fakeGit } from '../../helpers/fake-git';
import type { SyncProgress } from '../../../src/shared/types';
import { createFixtureProject } from '../../helpers/fixture-project';
import { tempDir } from '../../helpers/temp';

describe('syncProject progress', () => {
  it('reports each phase in order and counts the code files it reads', async () => {
    const fx = createFixtureProject(tempDir('progress-'));
    const events: SyncProgress[] = [];
    await syncProject({
      git: fakeGit(),
      projectDir: fx.project,
      dbPath: join(fx.base, 'i.db'),
      claudeDir: fx.claudeDir,
      progress: (p) => events.push(p),
    });
    expect([...new Set(events.map((e) => e.phase))]).toEqual(['code', 'git', 'history', 'memory']);
    const code = events.filter((e) => e.phase === 'code');
    expect(code[0]).toEqual({ phase: 'code', done: 0, total: fx.codeFiles });
    expect(code.at(-1)).toEqual({ phase: 'code', done: fx.codeFiles, total: fx.codeFiles });
    expect(code.map((e) => e.done)).toEqual([...code.map((e) => e.done)].sort((a, b) => a! - b!));
  });
});
