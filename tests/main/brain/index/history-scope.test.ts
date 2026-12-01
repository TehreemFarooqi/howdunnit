import { tempDir } from '../../../helpers/temp';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifySession } from '../../../../src/main/brain/index/classify';
import { encodeProjectPath } from '../../../../src/main/brain/index/paths';
import { ClaudeCodeSource } from '../../../../src/main/brain/index/sources/claude-code';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';

// A session in the project's own history folder under another Windows profile name, and the stored exchanges of a
// deleted session getting today's redaction. All fixtures are synthetic.

const ROOT = 'C:\\Users\\alice\\work\\example';

describe('classifySession: another profile name', () => {
  it('excludes the same path under another profile when the session is not in the project history folder', () => {
    expect(classifySession(['C:\\Users\\bob\\work\\example'], [ROOT]).reason).toBe('outside-folder');
  });

  it('includes the same path, or a subfolder of it, under another profile when the session is in the project history folder', () => {
    expect(classifySession(['C:\\Users\\bob\\work\\example'], [ROOT], () => false, [ROOT])).toEqual({
      included: true,
      outsidePaths: [],
    });
    expect(classifySession(['C:\\Users\\BOB\\Work\\Example\\src', ROOT], [ROOT], () => false, [ROOT]).included).toBe(
      true,
    );
  });

  it('still excludes a recorded folder that differs in more than the profile name', () => {
    for (const cwd of [
      'C:\\Users\\bob\\work\\other',
      'C:\\Users\\bob\\other\\example',
      'C:\\Users\\bob\\work',
      'D:\\Users\\bob\\work\\example',
      'C:\\Users\\bob\\Desktop\\work\\example',
      'C:\\Users\\bob\\work\\example2',
    ]) {
      const c = classifySession([cwd], [ROOT], () => false, [ROOT]);
      expect(c, cwd).toMatchObject({ included: false, reason: 'outside-folder', outsidePaths: [cwd] });
    }
    // One folder inside and one elsewhere is still excluded.
    expect(
      classifySession(['C:\\Users\\bob\\work\\example', 'C:\\Users\\bob\\work\\other'], [ROOT], () => false, [ROOT])
        .included,
    ).toBe(false);
  });

  it('does not relax a root that is not under a profile folder', () => {
    expect(
      classifySession(['C:\\Users\\bob\\work\\example'], ['C:\\work\\example'], () => false, ['C:\\work\\example'])
        .included,
    ).toBe(false);
    expect(classifySession(['C:\\other\\work\\example'], [ROOT], () => false, [ROOT]).included).toBe(false);
  });

  it('only relaxes against the root whose history folder holds the session', () => {
    const other = 'C:\\Users\\alice\\work\\other';
    expect(classifySession(['C:\\Users\\bob\\work\\other'], [ROOT, other], () => false, [ROOT]).included).toBe(false);
    expect(classifySession(['C:\\Users\\bob\\work\\other'], [ROOT, other], () => false, [other]).included).toBe(true);
  });

  it('still reports a nested repository below the aliased folder', () => {
    const c = classifySession(
      ['C:\\Users\\bob\\work\\example\\vendor\\lib'],
      [ROOT],
      (d) => d === 'C:\\Users\\alice\\work\\example\\vendor',
      [ROOT],
    );
    expect(c).toMatchObject({ included: false, reason: 'nested-repo' });
  });
});

const usersPath = (p: string): RegExpExecArray | null => /^([A-Za-z]:\\Users\\)([^\\]+)(\\.*)$/i.exec(p);

describe('a session in the project history folder under another profile name, through sync', () => {
  const setup = () => {
    const base = tempDir('scope-b-');
    const project = join(base, 'example');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'a.ts'), 'export const a = 1;\n');
    const claude = join(base, 'claude');
    const dir = join(claude, 'projects', encodeProjectPath(project));
    mkdirSync(dir, { recursive: true });
    return { base, project, claude, dir, db: join(base, 'i.db') };
  };
  const line = (cwd: string, id: string, text: string): string =>
    JSON.stringify({ type: 'user', cwd, timestamp: '2026-10-01T10:00:00Z', uuid: id, message: { content: text } });
  const run = (t: ReturnType<typeof setup>) =>
    syncProject({ git: fakeGit(), projectDir: t.project, dbPath: t.db, claudeDir: t.claude });

  // The rule needs a project path of the form <drive>:\Users\<name>\...; a temporary folder elsewhere cannot show it.
  const under = usersPath(join(tempDir('probe-'), 'x'));
  it.skipIf(!under)('includes it without a confirmed previous location, and keeps the other protections', async () => {
    const t = setup();
    const m = usersPath(t.project) as RegExpExecArray;
    const alias = `${m[1]}someone-else${m[3]}`;
    writeFileSync(join(t.dir, 'same.jsonl'), line(alias, 'u1', 'Same folder, another profile'));
    writeFileSync(join(t.dir, 'sub.jsonl'), line(join(alias, 'src'), 'u2', 'A subfolder, another profile'));
    writeFileSync(join(t.dir, 'far.jsonl'), line(`${m[1]}someone-else${m[3]}-other`, 'u3', 'Elsewhere entirely'));
    const cov = await run(t);
    expect(cov.sessions.included).toBe(2);
    expect(cov.excludedSessions.map((x) => x.sessionId)).toEqual(['far']);
    expect(cov.suggestedPreviousLocations).toEqual([]);
  });

  it('records the history folder name for each session file it finds', async () => {
    const t = setup();
    writeFileSync(join(t.dir, 's.jsonl'), line(t.project, 'u1', 'hello'));
    const { files: found } = await new ClaudeCodeSource(t.claude).discover([t.project]);
    expect(found.map((f) => [f.sessionId, f.inProjectDir, f.folderName])).toEqual([
      ['s', true, encodeProjectPath(t.project)],
    ]);
  });
});

describe('stored exchanges of a session Claude Code has deleted', () => {
  it('are redacted again with the current rules when the rules are applied', async () => {
    const base = tempDir('scope-d4-');
    const project = join(base, 'example');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'a.ts'), 'export const a = 1;\n');
    const claude = join(base, 'claude');
    const dir = join(claude, 'projects', encodeProjectPath(project));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'gone.jsonl');
    const rec = (o: Record<string, unknown>): string =>
      JSON.stringify({ cwd: project, timestamp: '2026-10-01T10:00:00Z', ...o });
    writeFileSync(
      file,
      [
        rec({ type: 'user', uuid: 'u1', message: { content: 'How is the queue built?' } }),
        rec({ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'With SQLite.' }] } }),
      ].join('\n'),
    );
    const db = join(base, 'i.db');
    await syncProject({ git: fakeGit(), projectDir: project, dbPath: db, claudeDir: claude });
    // An exchange stored under older rules still holds a key.
    const secret = ['gh', 'p_', 'Zq8Wk3Lp9XvT2mNb5RyH7dFc1AeJ4uGs0123'].join('');
    const store = new Store(db);
    try {
      const [row] = store.history.exchangesOf('gone');
      expect(row.userText).toBe('How is the queue built?');
      store.history.replaceExchanges(file, 'gone', [
        {
          ...row,
          userText: `Use ${secret} here`,
          replyText: `Reply with ${secret}`,
          progressText: `Progress ${secret}`,
        },
      ]);
    } finally {
      store.close();
    }
    rmSync(file);
    // A changed rule set (here, the user's exclusion list) makes the next sync apply the rules to what was kept.
    const cov = await syncProject({
      git: fakeGit(),
      projectDir: project,
      dbPath: db,
      claudeDir: claude,
      excludeSessions: ['unrelated'],
    });
    expect(cov.sessions.keptFromDeleted).toBe(1);
    const after = new Store(db);
    try {
      const [kept] = after.history.exchangesOf('gone');
      for (const text of [kept.userText, kept.replyText, kept.progressText]) expect(text).not.toContain(secret);
      expect(kept.userText).toContain('REDACTED');
      expect(kept.replyText).toContain('REDACTED');
    } finally {
      after.close();
    }
  });
});
