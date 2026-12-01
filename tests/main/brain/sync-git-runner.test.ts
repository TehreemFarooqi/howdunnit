import { describe, it, expect, afterEach } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncProject } from '../../../src/main/brain/sync-project';
import { fakeGit } from '../../helpers/fake-git';
import { tempDir } from '../../helpers/temp';

const SHA = 'a'.repeat(40);

function project(): { dir: string; db: string; claude: string } {
  const base = tempDir('sync-git-');
  const dir = join(base, 'example');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'queue.ts'), 'export function claimJobs() { /* Postgres SKIP LOCKED */ }\n');
  return { dir, db: join(base, 'index.db'), claude: join(base, 'claude') };
}

// With no git on the PATH, a call that is not answered by the runner given to syncProject finds nothing to run.
const realPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = realPath;
});

describe('syncProject git runner', () => {
  it('asks the given runner for every git call, and none reach a real git', async () => {
    const p = project();
    const git = fakeGit();
    process.env.PATH = '';
    const c = await syncProject({ projectDir: p.dir, dbPath: p.db, claudeDir: p.claude, git });
    // A folder git does not know is walked, as before.
    expect(c.repo.files).toBe(1);
    expect(c.commits).toBe(0);
    const asked = new Set(git.calls.map((x) => x.args[0]));
    expect(asked).toContain('rev-parse');
    expect(asked).toContain('ls-files');
  });

  it('reads the listing, the commits, their files and the worktrees from the runner', async () => {
    const p = project();
    const git = fakeGit({
      files: ['src/queue.ts'],
      commitLog: `${SHA}\x1f2026-10-01T10:00:00+00:00\x1fadd the queue\x1f\x1e`,
      fileLog: `\x1e${SHA} \nsrc/queue.ts\n`,
    });
    process.env.PATH = '';
    const c = await syncProject({ projectDir: p.dir, dbPath: p.db, claudeDir: p.claude, git });
    expect(c.repo.files).toBe(1);
    expect(c.commits).toBe(1);
    const asked = git.calls.map((x) => x.args[0]);
    for (const sub of ['rev-parse', 'ls-files', 'worktree', 'log', 'check-attr']) expect(asked).toContain(sub);
    // The attribute check gets the listing on its stdin, through the same runner.
    expect(git.calls.find((x) => x.args[0] === 'check-attr')?.input).toContain('src/queue.ts');
  });
});
