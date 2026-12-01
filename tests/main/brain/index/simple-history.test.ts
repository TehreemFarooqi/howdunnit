import { tempDir } from '../../../helpers/temp';
import type * as ChildProcess from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';

// Every git call the code under test makes is recorded, then handed to the real git.
const gitCalls = vi.hoisted(() => [] as string[][]);
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcess>();
  const { promisify } = await import('node:util');
  const note = (args: unknown): void => {
    if (Array.isArray(args)) gitCalls.push(args.map(String));
  };
  const execFile = Object.assign(
    (file: string, args: unknown, ...rest: unknown[]) => {
      note(args);
      return (actual.execFile as (...a: unknown[]) => unknown)(file, args, ...rest);
    },
    {
      [promisify.custom]: (file: string, args: unknown, opts: unknown) => {
        note(args);
        return promisify(actual.execFile)(file, args as string[], opts as object);
      },
    },
  );
  const spawn = (file: string, args: unknown, ...rest: unknown[]) => {
    note(args);
    return (actual.spawn as (...a: unknown[]) => unknown)(file, args, ...rest);
  };
  return { ...actual, default: { ...actual, execFile, spawn }, execFile, spawn };
});

import { encodeProjectPath } from '../../../../src/main/brain/index/paths';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args],
    { stdio: 'pipe' },
  )
    .toString()
    .trim();

function project(): { dir: string; claude: string; db: string; shas: string[] } {
  const base = tempDir('simple-history-');
  const dir = join(base, 'proj');
  mkdirSync(join(dir, 'src'), { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  const shas: string[] = [];
  for (const [file, message] of [
    ['a.ts', 'first change'],
    ['b.ts', 'second change'],
  ]) {
    writeFileSync(join(dir, 'src', file), `export const x = '${message}';\n`);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', message);
    shas.push(git(dir, 'rev-parse', 'HEAD'));
  }
  const claude = join(base, 'claude');
  const sessions = join(claude, 'projects', encodeProjectPath(dir));
  mkdirSync(sessions, { recursive: true });
  const rec = (o: Record<string, unknown>): string =>
    JSON.stringify({ cwd: dir, timestamp: '2026-10-01T10:00:00Z', ...o });
  writeFileSync(
    join(sessions, 'sess-1.jsonl'),
    [
      rec({ type: 'user', uuid: 'u1', message: { content: 'we should keep everything' } }),
      rec({ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'Noted.' }] } }),
    ].join('\n'),
  );
  return { dir, claude, db: join(base, 'index.db'), shas };
}

const tablesOf = (db: string): string[] => {
  const raw = new DatabaseSync(db);
  try {
    return (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
      (r) => r.name,
    );
  } finally {
    raw.close();
  }
};
const REMOVED = ['commit_changes', 'commit_scans', 'session_shas', 'commit_sessions'];

describe(
  'a sync keeps commit messages, file names and every exchange, and reads no diff',
  { timeout: REAL_GIT_LIMIT },
  () => {
    it('makes no git call with -p or --patch, and stores none of the removed tables', async () => {
      const { dir, claude, db, shas } = project();
      gitCalls.length = 0;
      await syncProject({ projectDir: dir, dbPath: db, claudeDir: claude });
      expect(gitCalls.length).toBeGreaterThan(0);
      for (const args of gitCalls) {
        expect(args, args.join(' ')).not.toContain('-p');
        expect(args, args.join(' ')).not.toContain('--patch');
        expect(args, args.join(' ')).not.toContain('-U2');
      }
      expect(tablesOf(db).filter((t) => REMOVED.includes(t))).toEqual([]);
      const store = new Store(db);
      try {
        expect(store.docs.docsByLocator('git', shas[1])[0].text).toContain('second change');
        expect(store.docs.commitFiles(shas[0])).toEqual(['src/a.ts']);
        expect(store.history.exchangesOf('sess-1').map((e) => e.userText)).toEqual(['we should keep everything']);
      } finally {
        store.close();
      }
    });
  },
);
