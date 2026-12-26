import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, win32 } from 'node:path';
import type * as NodePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { historyLabeller } from '../../../../src/main/brain/answer/pipeline';
import { encodeProjectPath } from '../../../../src/main/brain/index/paths';
import {
  coverageSummary,
  markCursorNoticeDelivered,
  storedCoverageSummary,
} from '../../../../src/main/brain/index/coverage';
import { readConsent } from '../../../../src/main/services/notes/notes-usable';
import { PARSER_VERSION } from '../../../../src/main/brain/index/sources/constants';
import { CursorSource } from '../../../../src/main/brain/index/sources/cursor';
import { Store } from '../../../../src/main/brain/index/store';
import { runIndexJob, type IndexJobMessage } from '../../../../src/main/brain/index-job';
import { syncProject } from '../../../../src/main/brain/sync-project';
import type { Decision } from '../../../../src/main/brain/model/decision';
import { buildEvidence } from '../../../../src/main/brain/retrieve/evidence';
import { retrieve } from '../../../../src/main/brain/retrieve/retrieve';
import { settingsPatchSchema } from '../../../../src/shared/settings-schema';
import { posixFolderUri, writeCursorHome } from '../../../helpers/cursor-db';
import { fakeGit } from '../../../helpers/fake-git';
import { tempDir } from '../../../helpers/temp';

// resolve() on Linux cannot turn "C:\projectA" into a project folder. While this file is loaded, a drive path
// resolves to itself so a Cursor workspace URI and the project are the same folder on every OS.
vi.mock('node:path', async () => {
  const actual = await vi.importActual<typeof NodePath>('node:path');
  return {
    ...actual,
    resolve: (...parts: string[]) => {
      const last = parts.at(-1) ?? '';
      if (parts.length === 1 && /^[A-Za-z]:[\\/]/.test(last)) return actual.win32.normalize(last);
      return actual.resolve(...(parts as [string, ...string[]]));
    },
  };
});

const T1 = '2026-04-04T10:00:00.000Z';
const T2 = '2026-04-04T10:00:05.000Z';
const cwdBefore = process.cwd();
afterEach(() => process.chdir(cwdBefore));

interface Home {
  scratch: string;
  project: string;
  user: string;
  claude: string;
  db: string;
}

/** A real project folder whose path is also a Cursor folder URI. */
function home(): Home {
  const scratch = tempDir('c1-sync-');
  if (process.platform === 'win32') {
    const project = resolve(join(scratch, 'projectA'));
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'src.ts'), 'export const name = "project-A";\n');
    return {
      scratch,
      project,
      user: join(scratch, 'cursor'),
      claude: join(scratch, 'claude'),
      db: join(scratch, 'i.db'),
    };
  }
  process.chdir(scratch);
  const project = 'C:\\projectA';
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'src.ts'), 'export const name = "project-A";\n');
  return {
    scratch,
    project,
    user: join(scratch, 'cursor'),
    claude: join(scratch, 'claude'),
    db: join(scratch, 'i.db'),
  };
}

/**
 * A project folder that really exists at the path the host gives it, with no faked drive path:
 * `C:\\...` on Windows, `/tmp/...` or `/var/...` elsewhere. Cursor records the real path of the folder it opened.
 */
function realHome(): Home {
  const scratch = realpathSync(tempDir('c1-real-'));
  const project = join(scratch, 'projectA');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'src.ts'), 'export const name = "project-A";\n');
  return {
    scratch,
    project,
    user: join(scratch, 'cursor'),
    claude: join(scratch, 'claude'),
    db: join(scratch, 'i.db'),
  };
}

/** The URI Cursor records for a folder on this host: a drive URI on Windows, `file:///home/...` elsewhere. */
function hostFolderUri(folder: string): string {
  return process.platform === 'win32' ? folderUri(folder) : posixFolderUri(folder);
}

function folderUri(folder: string): string {
  const norm = win32.normalize(folder);
  const m = /^([A-Za-z]):\\(.*)$/.exec(norm);
  if (!m) throw new Error('a Cursor folder needs a drive letter');
  return `file:///${m[1].toLowerCase()}%3A/${m[2].split('\\').map(encodeURIComponent).join('/')}`;
}

function bubble(id: string, bubbleId: string, text: string, createdAt: string, type = 1) {
  return { key: `bubbleId:${id}:${bubbleId}`, value: JSON.stringify({ _v: 3, type, text, createdAt }) };
}

function composer(id: string, bubbles: { bubbleId: string; type: number }[], name?: string, workspaceId = 'w') {
  return {
    composerId: id,
    raw: JSON.stringify({
      ...(name ? { name } : {}),
      createdAt: Date.parse(T1),
      workspaceIdentifier: { id: workspaceId },
      fullConversationHeadersOnly: bubbles,
    }),
  };
}

function claudeSession(h: Home, id: string, text: string, memory?: string): void {
  const dir = join(h.claude, 'projects', encodeProjectPath(h.project));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${id}.jsonl`),
    JSON.stringify({
      type: 'user',
      cwd: h.project,
      timestamp: '2026-06-01T00:00:00.000Z',
      uuid: 'cu1',
      message: { content: text },
    }),
  );
  if (memory) {
    mkdirSync(join(dir, 'memory'), { recursive: true });
    writeFileSync(join(dir, 'memory', 'note.md'), memory);
  }
}

const sync = (h: Home, extra: Record<string, unknown> = {}) =>
  syncProject({
    git: fakeGit({ files: () => ['src.ts'] }),
    projectDir: h.project,
    dbPath: h.db,
    claudeDir: h.claude,
    cursorDir: h.user,
    ...extra,
  });

function textsOf(db: string): string[] {
  const store = new Store(db);
  try {
    return store.files.all('session').flatMap((row) => store.docs.docsOf(row.path).map((d) => d.text));
  } finally {
    store.close();
  }
}

function infoOf(
  db: string,
  id: string,
): { path: string; info: { sessionId: string; reason?: string; included: boolean; subagentOf?: string } } | undefined {
  const store = new Store(db);
  try {
    for (const row of store.files.all('session')) {
      const info = JSON.parse(row.info) as {
        sessionId: string;
        reason?: string;
        included: boolean;
        subagentOf?: string;
      };
      if (info.sessionId === id) return { path: row.path, info };
    }
    return undefined;
  } finally {
    store.close();
  }
}

describe('Cursor history on by default', () => {
  it('indexes a Cursor chat and a Claude session when no sources are given', async () => {
    const h = home();
    claudeSession(h, 'claude-1', 'claude note about the queue');
    const built = writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-ledger', workspaceId: 'w', lastUpdatedAt: 10 }],
      data: [
        composer(
          'chat-ledger',
          [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'a1', type: 2 },
          ],
          'Ledger choice',
        ),
      ],
      extraKv: [
        bubble('chat-ledger', 'u1', 'Why did the ledger need a local audit?', T1, 1),
        bubble('chat-ledger', 'a1', 'The ledger needs a local audit so the trail stays on this machine.', T2, 2),
      ],
      workspaces: [{ id: 'w', json: { folder: folderUri(h.project) } }],
    });
    const read = vi.spyOn(CursorSource.prototype, 'readProblem');
    const cov = await sync(h);
    expect(read).toHaveBeenCalled();
    expect(cov.historyProblem).toBeUndefined();
    expect(cov.sessions.included).toBe(2);
    const joined = textsOf(h.db).join('\n');
    expect(joined).toContain('claude note about the queue');
    expect(joined).toContain('local audit');
    const store = new Store(h.db);
    try {
      const path = join(built.dbPath, 'chat-ledger');
      expect(
        store.history
          .exchangesOfSource(path)
          .map((e) => e.userText)
          .join('\n'),
      ).toContain('local audit');
      const hits = retrieve(store, 'why did the ledger need a local audit', 8);
      const hit = hits.find((item) => item.source === path);
      expect(hit?.locator).toBe('chat-ledger#u1');
      expect(hit?.source).toContain('state.vscdb');
      const evidence = buildEvidence(hit ? [hit] : [], {
        projectDir: h.project,
        sessionTitle: (source) => store.docs.sessionTitle(source),
        sessionSource: (source) => store.files.sessionSource(source),
      });
      expect(Object.values(evidence.references)).toContainEqual(
        expect.objectContaining({ kind: 'history', sessionId: 'chat-ledger' }),
      );
      expect(historyLabeller(store)({ type: 'session', locator: 'chat-ledger#u1' })?.label).toContain('Ledger');
    } finally {
      store.close();
    }
  });

  it('is not a historyProblem when the Cursor folder is missing, and Claude history is still indexed', async () => {
    const h = home();
    claudeSession(h, 'claude-1', 'claude note that remains');
    h.user = join(h.scratch, 'missing-cursor');
    const read = vi.spyOn(CursorSource.prototype, 'readProblem');
    const cov = await sync(h);
    expect(read).toHaveBeenCalled();
    expect(cov.historyProblem).toBeUndefined();
    expect(textsOf(h.db).join('\n')).toContain('claude note that remains');
  });

  it('still syncs Claude memory notes and prunes decisions when the Cursor database is corrupt', async () => {
    const h = home();
    claudeSession(h, 'claude-1', 'claude note about queues', 'first memory note about queues\n');
    writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-1', workspaceId: 'w' }],
      workspaces: [{ id: 'w', json: { folder: folderUri(h.project) } }],
    });
    writeFileSync(join(h.user, 'globalStorage', 'state.vscdb'), 'not a database'.repeat(40));
    const cov = await sync(h);
    expect(cov.historyProblem).toEqual(expect.any(String));
    expect(cov.historyProblemSource).toBe('cursor');
    expect(cov.historyProblem).not.toContain('state.vscdb');
    expect(cov.historyProblem).not.toContain('globalStorage');
    const badSummary = coverageSummary(cov);
    expect(badSummary.problems).toHaveLength(1);
    expect(badSummary.problems[0]).not.toBe(
      coverageSummary({ ...cov, historyProblemSource: 'claude-code' }).problems[0],
    );
    expect(badSummary.problems[0]).not.toContain('state.vscdb');
    expect(badSummary.problems[0]).not.toContain(h.user);
    expect(cov.memoryFiles).toBe(1);
    expect(textsOf(h.db).join('\n')).toContain('claude note about queues');
    const store = new Store(h.db);
    const gone: Decision = {
      id: 'gone-1',
      episode: 'ep-gone',
      title: 'Drop me',
      statement: 'This record cites nothing that is stored.',
      reason: 'The evidence is gone.',
      alternatives: [],
      kind: 'process',
      anchors: [],
      evidence: [{ ref: 'exchange:missing-chat#u1', quote: 'not stored' }],
      status: 'proposed',
      decidedAt: Date.parse(T1),
      supersededBy: null,
      replaces: null,
      model: 'test',
    };
    try {
      store.decisions.putDecisions({ id: 'ep-gone', hash: 'h' }, [gone]);
      expect(store.meta.get('classification')).toEqual(expect.any(String));
    } finally {
      store.close();
    }
    await sync(h);
    const after = new Store(h.db);
    try {
      expect(after.decisions.get('gone-1')).toBeUndefined();
      expect(after.files.all('memory')).toHaveLength(1);
    } finally {
      after.close();
    }
  });

  it('completes the sync when parsing one Cursor chat throws, and holds that chats stored documents', async () => {
    const h = home();
    const uri = folderUri(h.project);
    const built = writeCursorHome(h.user, {
      headers: [
        { composerId: 'chat-good', workspaceId: 'w', lastUpdatedAt: 10 },
        { composerId: 'chat-bad', workspaceId: 'w', lastUpdatedAt: 10 },
      ],
      data: [
        composer('chat-good', [{ bubbleId: 'u1', type: 1 }], 'Good'),
        composer('chat-bad', [{ bubbleId: 'u1', type: 1 }], 'Bad'),
      ],
      extraKv: [
        bubble('chat-good', 'u1', 'good text stays searchable', T1),
        bubble('chat-bad', 'u1', 'bad text that must be kept', T1),
      ],
      workspaces: [{ id: 'w', json: { folder: uri } }],
    });
    await sync(h);
    expect(textsOf(h.db).join('\n')).toContain('bad text that must be kept');
    const db = new DatabaseSync(built.dbPath);
    db.prepare('UPDATE composerHeaders SET lastUpdatedAt = 50').run();
    db.prepare('UPDATE cursorDiskKV SET value = ? WHERE key = ?').run(
      Buffer.from(JSON.stringify({ _v: 3, type: 1, text: 'good text was read again', createdAt: T1 })),
      'bubbleId:chat-good:u1',
    );
    db.close();
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (msg?: unknown) => {
      warnings.push(String(msg));
    };
    const orig = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      const stmt = orig.call(this, sql);
      if (String(sql).includes('$.text')) {
        const iterate = stmt.iterate.bind(stmt);
        stmt.iterate = ((...args: unknown[]) => {
          if (String(args[0] ?? '').startsWith('bubbleId:chat-bad:')) {
            throw Object.assign(new Error('database disk image is malformed'), { code: 'SQLITE_CORRUPT' });
          }
          return iterate(...(args as []));
        }) as typeof stmt.iterate;
      }
      return stmt;
    });
    try {
      const cov = await sync(h);
      expect(cov.historyProblem).toBeUndefined();
      const joined = textsOf(h.db).join('\n');
      expect(joined).toContain('bad text that must be kept');
      expect(joined).toContain('good text was read again');
      const reported = warnings.join('\n');
      expect(warnings.length).toBeGreaterThan(0);
      expect(reported).not.toContain('malformed');
      expect(reported).not.toContain('state.vscdb');
      expect(reported).not.toContain('globalStorage');
      expect(reported).not.toContain('workspaceStorage');
      expect(reported).not.toMatch(/[\\/]/);
    } finally {
      console.warn = origWarn;
      spy.mockRestore();
    }
  });

  it('skips a chat with isSubagent = 1 and does not invent a parent id', async () => {
    const h = home();
    const built = writeCursorHome(h.user, {
      headers: [
        { composerId: 'main-chat', workspaceId: 'w', lastUpdatedAt: 10 },
        { composerId: 'sub-chat', workspaceId: 'w', lastUpdatedAt: 11 },
      ],
      data: [composer('main-chat', [{ bubbleId: 'u1', type: 1 }]), composer('sub-chat', [{ bubbleId: 'u1', type: 1 }])],
      extraKv: [
        bubble('main-chat', 'u1', 'main chat text about the ledger', T1),
        bubble('sub-chat', 'u1', 'subagent text that stays out', T1),
      ],
      workspaces: [{ id: 'w', json: { folder: folderUri(h.project) } }],
    });
    const db = new DatabaseSync(built.dbPath);
    db.exec('ALTER TABLE composerHeaders ADD COLUMN isSubagent');
    db.prepare('UPDATE composerHeaders SET isSubagent = 1 WHERE composerId = ?').run('sub-chat');
    db.prepare('UPDATE composerHeaders SET isSubagent = 0 WHERE composerId = ?').run('main-chat');
    db.close();
    const cov = await sync(h);
    expect(cov.sessions.included).toBe(1);
    expect(cov.sessions.subagentRuns).toBe(0);
    expect(textsOf(h.db).join('\n')).not.toContain('subagent text');
    expect(infoOf(h.db, 'main-chat')?.info.subagentOf).toBeUndefined();
    expect(infoOf(h.db, 'sub-chat')).toBeUndefined();
  });

  it('does not index a chat from another folder', async () => {
    const h = home();
    writeCursorHome(h.user, {
      headers: [
        { composerId: 'ours', workspaceId: 'w', lastUpdatedAt: 10 },
        { composerId: 'theirs', workspaceId: 'other', lastUpdatedAt: 11 },
      ],
      data: [
        composer('ours', [{ bubbleId: 'u1', type: 1 }]),
        composer('theirs', [{ bubbleId: 'u1', type: 1 }], undefined, 'other'),
      ],
      extraKv: [bubble('ours', 'u1', 'our project text', T1), bubble('theirs', 'u1', 'other project secret text', T1)],
      workspaces: [
        { id: 'w', json: { folder: folderUri(h.project) } },
        { id: 'other', json: { folder: 'file:///c%3A/other' } },
      ],
    });
    const parsed: string[] = [];
    const orig = CursorSource.prototype.parse;
    const spy = vi.spyOn(CursorSource.prototype, 'parse').mockImplementation(async function (
      this: CursorSource,
      file,
      roots,
      opts,
    ) {
      parsed.push(file.sessionId);
      return orig.call(this, file, roots, opts);
    });
    try {
      const cov = await sync(h);
      expect(parsed).toEqual(['ours']);
      expect(cov.sessions.included).toBe(1);
      expect(cov.excludedSessions.map((entry) => entry.sessionId)).not.toContain('theirs');
      expect(infoOf(h.db, 'theirs')).toBeUndefined();
      const store = new Store(h.db);
      try {
        expect(store.history.exchangesOf('theirs')).toEqual([]);
        const texts = store.files.all('session').flatMap((row) => store.docs.docsOf(row.path).map((d) => d.text));
        expect(texts.join('\n')).toContain('our project');
        expect(texts.join('\n')).not.toContain('other project secret');
      } finally {
        store.close();
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('counts a chat from the table, one from composerData, and one from both once', async () => {
    const h = home();
    const uri = folderUri(h.project);
    writeCursorHome(h.user, {
      headers: [
        { composerId: 'from-table', workspaceId: 'w', lastUpdatedAt: 10 },
        { composerId: 'from-both', workspaceId: 'w', lastUpdatedAt: 12 },
      ],
      data: [
        composer('from-both', [{ bubbleId: 'u1', type: 1 }]),
        {
          composerId: 'from-data',
          raw: JSON.stringify({
            workspaceIdentifier: { id: 'w' },
            fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }],
          }),
        },
      ],
      extraKv: [
        bubble('from-table', 'u1', 'table only words', T1),
        bubble('from-data', 'u1', 'data only words', T1),
        bubble('from-both', 'u1', 'both sides words', T1),
        { key: 'agentKv:pad', value: JSON.stringify({ text: 'agent kv must not be read' }) },
      ],
      workspaces: [{ id: 'w', json: { folder: uri } }],
    });
    // from-table has a header but the helper also needs composer headers for its bubbles. Add them.
    const dbPath = join(h.user, 'globalStorage', 'state.vscdb');
    const db = new DatabaseSync(dbPath);
    db.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)').run(
      'composerData:from-table',
      Buffer.from(JSON.stringify({ fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })),
    );
    db.close();
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
    try {
      const cov = await sync(h);
      expect(cov.sessions.included).toBe(3);
      const ids = ['from-table', 'from-data', 'from-both'].map((id) => infoOf(h.db, id)?.info.sessionId);
      expect(ids).toEqual(['from-table', 'from-data', 'from-both']);
      const queries = prepare.mock.calls.map((call) => String(call[0]));
      expect(queries.join('\n')).not.toContain('agentKv');
      expect(textsOf(h.db).join('\n')).not.toContain('agent kv must not be read');
    } finally {
      prepare.mockRestore();
    }
  });

  it('excludes a chat by composer id and stores no documents', async () => {
    const h = home();
    writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-skip', workspaceId: 'w', lastUpdatedAt: 10 }],
      data: [composer('chat-skip', [{ bubbleId: 'u1', type: 1 }])],
      extraKv: [bubble('chat-skip', 'u1', 'excluded body', T1)],
      workspaces: [{ id: 'w', json: { folder: folderUri(h.project) } }],
    });
    const cov = await sync(h, { excludeSessions: ['chat-skip'] });
    expect(cov.excludedSessions.map((e) => e.reason)).toContain('excluded-by-user');
    expect(infoOf(h.db, 'chat-skip')?.info.reason).toBe('excluded-by-user');
    expect(textsOf(h.db).join('\n')).not.toContain('excluded body');
  });

  it('drops a Cursor chat the user excludes while parsing it throws', async () => {
    const h = home();
    writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-ex', workspaceId: 'w', lastUpdatedAt: 10 }],
      data: [composer('chat-ex', [{ bubbleId: 'u1', type: 1 }])],
      extraKv: [bubble('chat-ex', 'u1', 'keep until excluded', T1)],
      workspaces: [{ id: 'w', json: { folder: folderUri(h.project) } }],
    });
    await sync(h);
    expect(textsOf(h.db).join('\n')).toContain('keep until excluded');
    const spy = vi
      .spyOn(CursorSource.prototype, 'parse')
      .mockRejectedValue(Object.assign(new Error('database disk image is malformed'), { code: 'SQLITE_CORRUPT' }));
    try {
      await sync(h, { excludeSessions: ['chat-ex'] });
    } finally {
      spy.mockRestore();
    }
    expect(textsOf(h.db).join('\n')).not.toContain('keep until excluded');
    expect(infoOf(h.db, 'chat-ex')?.info.reason).toBe('excluded-by-user');
  });

  it('keeps the retry list per file so one failing chat does not re-parse the whole source', async () => {
    const h = home();
    claudeSession(h, 'c1', 'claude still here');
    const built = writeCursorHome(h.user, {
      headers: [
        { composerId: 'chat-retry', workspaceId: 'w', lastUpdatedAt: 10 },
        { composerId: 'chat-ok', workspaceId: 'w', lastUpdatedAt: 10 },
      ],
      data: [composer('chat-retry', [{ bubbleId: 'u1', type: 1 }]), composer('chat-ok', [{ bubbleId: 'u1', type: 1 }])],
      extraKv: [
        bubble('chat-retry', 'u1', 'retry this cursor chat', T1),
        bubble('chat-ok', 'u1', 'healthy cursor chat', T1),
      ],
      workspaces: [{ id: 'w', json: { folder: folderUri(h.project) } }],
    });
    await sync(h);
    const previous = join(h.scratch, 'old-place');
    mkdirSync(previous);
    const orig = CursorSource.prototype.parse;
    const spy = vi.spyOn(CursorSource.prototype, 'parse').mockImplementation(async function (
      this: CursorSource,
      ...args: Parameters<CursorSource['parse']>
    ) {
      if (args[0].sessionId === 'chat-retry') {
        throw Object.assign(
          new Error('C:\\Users\\someone\\AppData\\Roaming\\Cursor\\User\\globalStorage\\state.vscdb'),
          {
            code: 'SQLITE_CORRUPT',
          },
        );
      }
      return orig.apply(this, args);
    });
    try {
      await sync(h, { previousLocations: [previous] });
    } finally {
      spy.mockRestore();
    }
    expect(textsOf(h.db).join('\n')).toContain('retry this cursor chat');
    const meta = (() => {
      const store = new Store(h.db);
      try {
        return {
          incomplete: JSON.parse(store.meta.get('history-incomplete') ?? 'null') as unknown,
          retryFiles: JSON.parse(store.meta.get('history-retry-files') ?? '[]') as string[],
        };
      } finally {
        store.close();
      }
    })();
    expect(meta.incomplete).toEqual([]);
    expect(meta.retryFiles).toEqual([join(built.dbPath, 'chat-retry')]);
    const retried: string[] = [];
    const again = vi.spyOn(CursorSource.prototype, 'parse').mockImplementation(async function (
      this: CursorSource,
      ...args: Parameters<CursorSource['parse']>
    ) {
      retried.push(args[0].sessionId);
      return orig.apply(this, args);
    });
    try {
      await sync(h, { previousLocations: [previous] });
    } finally {
      again.mockRestore();
    }
    expect(retried).toEqual(['chat-retry']);
  });

  it('keeps a deleted chat by default and drops it when keepDeletedHistory is false', async () => {
    const h = home();
    const uri = folderUri(h.project);
    writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-keep', workspaceId: 'w', lastUpdatedAt: 10 }],
      data: [composer('chat-keep', [{ bubbleId: 'u1', type: 1 }])],
      extraKv: [bubble('chat-keep', 'u1', 'kept after delete', T1)],
      workspaces: [{ id: 'w', json: { folder: uri } }],
    });
    await sync(h);
    rmSync(join(h.user, 'globalStorage'), { recursive: true, force: true });
    writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-other', workspaceId: 'w', lastUpdatedAt: 11 }],
      data: [composer('chat-other', [{ bubbleId: 'u1', type: 1 }])],
      extraKv: [bubble('chat-other', 'u1', 'replacement chat', T1)],
      workspaces: [{ id: 'w', json: { folder: uri } }],
    });
    const kept = await sync(h);
    expect(kept.sessions.keptFromDeleted).toBe(1);
    expect(textsOf(h.db).join('\n')).toContain('kept after delete');
    const dropped = await sync(h, { keepDeletedHistory: false });
    expect(dropped.sessions.keptFromDeleted).toBe(0);
    expect(textsOf(h.db).join('\n')).not.toContain('kept after delete');
  });

  it('sets historyProblem for an unreadable Cursor database and leaves stored documents unchanged', async () => {
    const h = home();
    const built = writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-1', workspaceId: 'w', lastUpdatedAt: 10 }],
      data: [composer('chat-1', [{ bubbleId: 'u1', type: 1 }])],
      extraKv: [bubble('chat-1', 'u1', 'stored before the database broke', T1)],
      workspaces: [{ id: 'w', json: { folder: folderUri(h.project) } }],
    });
    await sync(h);
    writeFileSync(built.dbPath, 'not a database'.repeat(40));
    const cov = await sync(h, { keepDeletedHistory: false });
    expect(cov.historyProblem).toEqual(expect.any(String));
    expect(cov.historyProblem).not.toContain(built.dbPath);
    expect(cov.historyProblem).not.toContain('globalStorage');
    expect(textsOf(h.db).join('\n')).toContain('stored before the database broke');
  });

  it('redacts a secret in a stored Cursor document and exchange', async () => {
    const h = home();
    const secret = ['sk-', 'b'.repeat(24)].join('');
    writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-1', workspaceId: 'w', lastUpdatedAt: 10 }],
      data: [
        composer('chat-1', [
          { bubbleId: 'u1', type: 1 },
          { bubbleId: 'a1', type: 2 },
        ]),
      ],
      extraKv: [bubble('chat-1', 'u1', `use ${secret} for the call`, T1, 1), bubble('chat-1', 'a1', 'ok', T2, 2)],
      workspaces: [{ id: 'w', json: { folder: folderUri(h.project) } }],
    });
    await sync(h);
    const store = new Store(h.db);
    try {
      const row = infoOf(h.db, 'chat-1');
      const docs = store.docs
        .docsOf(row?.path ?? '')
        .map((d) => d.text)
        .join('\n');
      const exchange = store.history.exchangesOf('chat-1')[0];
      expect(docs).not.toContain(secret);
      expect(docs).toContain('[REDACTED:api-key]');
      expect(exchange?.userText).not.toContain(secret);
      expect(exchange?.userText).toContain('[REDACTED:api-key]');
    } finally {
      store.close();
    }
  });

  it('passes cursorDir from the index job into the sync', async () => {
    const h = home();
    writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-job', workspaceId: 'w', lastUpdatedAt: 10 }],
      data: [composer('chat-job', [{ bubbleId: 'u1', type: 1 }])],
      extraKv: [bubble('chat-job', 'u1', 'indexed by the job', T1)],
      workspaces: [{ id: 'w', json: { folder: folderUri(h.project) } }],
    });
    const messages: IndexJobMessage[] = [];
    await runIndexJob(
      {
        projectDir: h.project,
        dbPath: h.db,
        claudeDir: join(h.scratch, 'no-claude'),
        cursorDir: h.user,
        git: fakeGit({ files: () => ['src.ts'] }),
      },
      (message) => messages.push(message),
    );
    expect(messages.at(-1)).toMatchObject({ type: 'done', summary: { sessions: 1 } });
    expect(textsOf(h.db).join('\n')).toContain('indexed by the job');
  });

  it('includes a chat under a previous location only after it is confirmed', async () => {
    const h = home();
    const old = 'C:\\oldplace';
    writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-old', workspaceId: 'w', lastUpdatedAt: 10 }],
      data: [composer('chat-old', [{ bubbleId: 'u1', type: 1 }])],
      extraKv: [bubble('chat-old', 'u1', 'text from the old folder', T1)],
      workspaces: [{ id: 'w', json: { folder: folderUri(old) } }],
    });
    const before = await sync(h);
    expect(before.sessions.included).toBe(0);
    expect(textsOf(h.db).join('\n')).not.toContain('old folder');
    const after = await sync(h, { previousLocations: [old] });
    expect(after.sessions.included).toBe(1);
    expect(textsOf(h.db).join('\n')).toContain('old folder');
  });

  it('excludes a Cursor chat recorded in a nested git repository', async () => {
    const h = realHome();
    const nested = join(h.project, 'vendor');
    mkdirSync(join(nested, '.git'), { recursive: true });
    writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-nested', workspaceId: 'w', lastUpdatedAt: 10 }],
      data: [composer('chat-nested', [{ bubbleId: 'u1', type: 1 }])],
      extraKv: [bubble('chat-nested', 'u1', 'nested repo text', T1)],
      workspaces: [{ id: 'w', json: { folder: hostFolderUri(nested) } }],
    });
    const cov = await sync(h);
    expect(cov.sessions.included).toBe(0);
    expect(infoOf(h.db, 'chat-nested')?.info.reason).toBe('nested-repo');
    expect(textsOf(h.db).join('\n')).not.toContain('nested repo text');
  });

  it('includes a chat recorded for the real project folder and leaves out one for another folder', async () => {
    const h = realHome();
    const other = join(h.scratch, 'elsewhere');
    mkdirSync(other, { recursive: true });
    writeCursorHome(h.user, {
      headers: [
        { composerId: 'chat-here', workspaceId: 'w1', lastUpdatedAt: 10 },
        { composerId: 'chat-away', workspaceId: 'w2', lastUpdatedAt: 10 },
      ],
      data: [
        composer('chat-here', [{ bubbleId: 'u1', type: 1 }], undefined, 'w1'),
        composer('chat-away', [{ bubbleId: 'u1', type: 1 }], undefined, 'w2'),
      ],
      extraKv: [
        bubble('chat-here', 'u1', 'text from this project', T1),
        bubble('chat-away', 'u1', 'text from another folder', T1),
      ],
      workspaces: [
        { id: 'w1', json: { folder: hostFolderUri(h.project) } },
        { id: 'w2', json: { folder: hostFolderUri(other) } },
      ],
    });
    const cov = await sync(h);
    expect(cov.sessions.included).toBe(1);
    const texts = textsOf(h.db).join('\n');
    expect(texts).toContain('text from this project');
    expect(texts).not.toContain('text from another folder');
  });

  it('keeps a Cursor chat from a retired worktree and does not read its new text', async () => {
    const h = realHome();
    const wt = realpathSync(tempDir('cursor-wt-'));
    const nl = '\n';
    let listed = `worktree ${h.project}${nl}${nl}worktree ${wt}${nl}`;
    const git = fakeGit({ files: () => ['src.ts'], worktrees: () => listed });
    const built = writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-wt', workspaceId: 'w', lastUpdatedAt: 10 }],
      data: [composer('chat-wt', [{ bubbleId: 'u1', type: 1 }])],
      extraKv: [bubble('chat-wt', 'u1', 'old worktree text', T1)],
      workspaces: [{ id: 'w', json: { folder: hostFolderUri(wt) } }],
    });
    await syncProject({
      git,
      projectDir: h.project,
      dbPath: h.db,
      claudeDir: h.claude,
      cursorDir: h.user,
    });
    expect(textsOf(h.db).join('\n')).toContain('old worktree text');
    const db = new DatabaseSync(built.dbPath);
    db.prepare('UPDATE composerHeaders SET lastUpdatedAt = 80 WHERE composerId = ?').run('chat-wt');
    db.prepare('UPDATE cursorDiskKV SET value = ? WHERE key = ?').run(
      Buffer.from(JSON.stringify({ _v: 3, type: 1, text: 'new worktree text', createdAt: T1 })),
      'bubbleId:chat-wt:u1',
    );
    db.close();
    listed = `worktree ${h.project}${nl}`;
    await syncProject({
      git,
      projectDir: h.project,
      dbPath: h.db,
      claudeDir: h.claude,
      cursorDir: h.user,
    });
    const joined = textsOf(h.db).join('\n');
    expect(joined).toContain('old worktree text');
    expect(joined).not.toContain('new worktree text');
  });

  it('holds a permanently invalid Cursor chat per file, stores index-version, and does not re-parse healthy chats on the next sync', async () => {
    const h = home();
    const built = writeCursorHome(h.user, {
      headers: [
        { composerId: 'bad-chat', workspaceId: 'w', lastUpdatedAt: 10 },
        { composerId: 'good-chat', workspaceId: 'w', lastUpdatedAt: 10 },
      ],
      data: [
        composer(
          'good-chat',
          [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'a1', type: 2 },
          ],
          'Healthy choice',
        ),
      ],
      extraKv: [
        bubble('good-chat', 'u1', 'Why keep a retry list?', T1, 1),
        bubble('good-chat', 'a1', 'So healthy chats skip re-parsing.', T2, 2),
      ],
      workspaces: [{ id: 'w', json: { folder: folderUri(h.project) } }],
    });
    const parseSpy = vi.spyOn(CursorSource.prototype, 'parse');
    try {
      await sync(h);
      expect(parseSpy).toHaveBeenCalledTimes(1);
      const store = new Store(h.db);
      try {
        expect(store.meta.get('index-version')).toBe(String(PARSER_VERSION));
        expect(JSON.parse(store.meta.get('history-incomplete') ?? 'null')).toEqual([]);
        expect(JSON.parse(store.meta.get('history-retry-files') ?? '[]')).toEqual([join(built.dbPath, 'bad-chat')]);
      } finally {
        store.close();
      }
      await sync(h);
      expect(parseSpy).toHaveBeenCalledTimes(1);
      const after = new Store(h.db);
      try {
        expect(after.meta.get('index-version')).toBe(String(PARSER_VERSION));
      } finally {
        after.close();
      }
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('recovers when history-incomplete or history-retry-files metadata holds invalid JSON or wrong shape', async () => {
    const h = home();
    await sync(h);
    const store = new Store(h.db);
    store.meta.set('history-incomplete', '{not-json');
    store.meta.set('history-retry-files', '{"bad":1}');
    store.close();
    await expect(sync(h)).resolves.toBeTruthy();
    const after = new Store(h.db);
    try {
      expect(JSON.parse(after.meta.get('history-incomplete') ?? 'null')).toEqual([]);
      expect(JSON.parse(after.meta.get('history-retry-files') ?? 'null')).toEqual([]);
    } finally {
      after.close();
    }
  });

  it('scans Cursor composerHeaders only once per sync across readProblem and discover (including retired worktrees)', async () => {
    const h = home();
    const wt = 'C:\\wt-once';
    writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-once', workspaceId: 'w', lastUpdatedAt: 10 }],
      data: [composer('chat-once', [{ bubbleId: 'u1', type: 1 }])],
      extraKv: [bubble('chat-once', 'u1', 'Single index scan per sync.', T1)],
      workspaces: [{ id: 'w', json: { folder: folderUri(h.project) } }],
    });
    let worktrees = `worktree ${h.project}\n\nworktree ${wt}\n`;
    const git = fakeGit({ files: () => ['src.ts'], worktrees: () => worktrees });
    await syncProject({ git, projectDir: h.project, dbPath: h.db, claudeDir: h.claude, cursorDir: h.user });
    worktrees = `worktree ${h.project}\n`;

    let headerScans = 0;
    const orig = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (String(sql).includes('FROM composerHeaders')) headerScans += 1;
      return orig.call(this, sql);
    });
    try {
      await syncProject({ git, projectDir: h.project, dbPath: h.db, claudeDir: h.claude, cursorDir: h.user });
      expect(headerScans).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('does not report another folders Cursor chat in sharedHistoryWith', async () => {
    const h = home();
    writeCursorHome(h.user, {
      headers: [{ composerId: 'theirs', workspaceId: 'other', lastUpdatedAt: 11 }],
      data: [composer('theirs', [{ bubbleId: 'u1', type: 1 }], undefined, 'other')],
      extraKv: [bubble('theirs', 'u1', 'other project text', T1)],
      workspaces: [{ id: 'other', json: { folder: 'file:///c%3A/other' } }],
    });
    const cov = await sync(h);
    expect(cov.sharedHistoryWith ?? []).not.toContain('c:\\other');
    expect(textsOf(h.db).join('\n')).not.toContain('other project text');
  });

  it('has no settings key and no CLI switch for Cursor history', async () => {
    expect(settingsPatchSchema.safeParse({ cursorHistory: true }).success).toBe(false);
    const { spawnSync } = await import('node:child_process');
    const ran = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'src/main/brain/cli.ts', 'index', 'C:\\projectA', '--cursor-history'],
      { cwd: process.cwd(), encoding: 'utf8' },
    );
    expect(ran.status).not.toBe(0);
    expect(`${ran.stdout}\n${ran.stderr}`).not.toContain('cursorDir');
  });
});

describe('the one-time Cursor notice', () => {
  function ledgerChat(h: Home): void {
    writeCursorHome(h.user, {
      headers: [{ composerId: 'chat-ledger', workspaceId: 'w', lastUpdatedAt: 10 }],
      data: [
        composer(
          'chat-ledger',
          [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'a1', type: 2 },
          ],
          'Ledger choice',
        ),
      ],
      extraKv: [
        bubble('chat-ledger', 'u1', 'Why did the ledger need a local audit?', T1, 1),
        bubble('chat-ledger', 'a1', 'So the trail stays on this machine.', T2, 2),
      ],
      workspaces: [{ id: 'w', json: { folder: folderUri(h.project) } }],
    });
  }

  it('keeps the one-time notice in stored coverage across syncs until delivered, then drops it on the next sync', async () => {
    const h = home();
    claudeSession(h, 'claude-1', 'claude note about the queue');
    const first = await sync(h);
    expect(first.cursorNotice).toBeUndefined();
    // An index made before Cursor chats were read has no notice marker: take it off to stand for one.
    const store = new Store(h.db);
    store.meta.delete('cursor-notice');
    store.close();
    ledgerChat(h);
    const second = await sync(h);
    expect(second.cursorNotice).toBe(1);
    const summary = coverageSummary(second);
    expect(summary.notices).toHaveLength(1);
    expect(summary.notices?.[0]).toMatch(/\b1\b/);
    expect(summary.notices?.join('\n')).not.toContain(h.user);
    expect(summary.problems).toEqual([]);
    // Reading stored coverage without delivery or running a background sync keeps the notice stored.
    expect(storedCoverageSummary(h.db)?.notices).toEqual(summary.notices);
    const refreshedBeforeView = await sync(h);
    expect(refreshedBeforeView.cursorNotice).toBe(1);
    expect(storedCoverageSummary(h.db)?.notices).toEqual(summary.notices);
    // Marking the notice delivered keeps it visible until the next sync clears it.
    const markStore = new Store(h.db);
    try {
      markCursorNoticeDelivered(markStore);
    } finally {
      markStore.close();
    }
    expect(storedCoverageSummary(h.db)?.notices).toEqual(summary.notices);
    // The next sync after delivery clears it.
    const afterDelivery = await sync(h);
    expect(afterDelivery.cursorNotice).toBeUndefined();
    expect(coverageSummary(afterDelivery).notices).toBeUndefined();
    expect(storedCoverageSummary(h.db)?.notices).toBeUndefined();
  });

  it('shows no notice on a new index, whose prepare sheet already names Cursor', async () => {
    const h = home();
    ledgerChat(h);
    const cov = await sync(h);
    expect(cov.sessions.included).toBe(1);
    expect(cov.cursorNotice).toBeUndefined();
    expect(coverageSummary(cov).notices).toBeUndefined();
  });

  it('leaves an agreement on record as it was: reading Cursor chats asks for no new consent', async () => {
    const h = home();
    claudeSession(h, 'claude-1', 'claude note about the queue');
    await sync(h);
    const before = new Store(h.db);
    before.meta.delete('cursor-notice');
    before.meta.set('notes-consent', JSON.stringify({ on: true, history: true }));
    before.close();
    ledgerChat(h);
    const cov = await sync(h);
    expect(cov.cursorNotice).toBe(1);
    const after = new Store(h.db);
    try {
      expect(after.meta.get('notes-consent')).toBe(JSON.stringify({ on: true, history: true }));
      expect(readConsent(after)).toEqual({ on: true });
    } finally {
      after.close();
    }
  });
});
