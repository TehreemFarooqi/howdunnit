import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { Store } from '../../../../../src/main/brain/index/store';
import type { HistorySource } from '../../../../../src/main/brain/index/sources/types';
import { syncProject } from '../../../../../src/main/brain/sync-project';
import { CursorSyncSource, cursorProject, writeCursorHome } from '../../../../helpers/cursor-db';
import { fakeGit } from '../../../../helpers/fake-git';

const T1 = '2026-03-01T12:00:00.000Z';
const T2 = '2026-03-01T12:00:05.000Z';

function home(
  userDir: string,
  folderUri: string,
  opts: { id?: string; last?: number; text?: string; name?: string; reply2?: string } = {},
) {
  const id = opts.id ?? 'chat-1';
  const headers = [
    { bubbleId: 'u1', type: 1 },
    { bubbleId: 'a1', type: 2 },
    ...(opts.reply2 ? [{ bubbleId: 'a2', type: 2 }] : []),
  ];
  return writeCursorHome(userDir, {
    headers: [{ composerId: id, workspaceId: 'w', lastUpdatedAt: opts.last ?? 100 }],
    data: [
      {
        composerId: id,
        raw: JSON.stringify({
          name: opts.name ?? 'Queue design',
          createdAt: 50,
          workspaceIdentifier: { id: 'w' },
          fullConversationHeadersOnly: headers,
        }),
      },
    ],
    extraKv: [
      {
        key: `bubbleId:${id}:u1`,
        value: JSON.stringify({
          _v: 3,
          type: 1,
          text: opts.text ?? 'Why do we use SKIP LOCKED for the queue?',
          createdAt: T1,
        }),
      },
      {
        key: `bubbleId:${id}:a1`,
        value: JSON.stringify({ _v: 3, type: 2, text: 'Because workers share Postgres.', createdAt: T2 }),
      },
      ...(opts.reply2
        ? [
            {
              key: `bubbleId:${id}:a2`,
              value: JSON.stringify({ _v: 3, type: 2, text: opts.reply2, createdAt: T2 }),
            },
          ]
        : []),
    ],
    workspaces: [{ id: 'w', json: { folder: folderUri } }],
  });
}

function replace(project: CursorProject, folderUri: string, opts: Parameters<typeof home>[2] = {}) {
  rmSync(project.userDir, { recursive: true, force: true });
  return home(project.userDir, folderUri, opts);
}

function open(project: CursorProject) {
  return new CursorSyncSource(project);
}

type CursorProject = ReturnType<typeof cursorProject>;

const sync = (project: CursorProject, src: HistorySource, extra: Record<string, unknown> = {}) =>
  syncProject({ git: fakeGit(), projectDir: project.project, dbPath: project.indexPath, sources: [src], ...extra });

function peek<T>(indexPath: string, read: (store: Store) => T): T {
  const store = new Store(indexPath);
  try {
    return read(store);
  } finally {
    store.close();
  }
}

describe('Cursor chats through syncProject', () => {
  it('stores the message and title documents under the database path, dated from the bubbles', async () => {
    const project = cursorProject('cursor-sync-docs-');
    const built = home(project.userDir, project.folderUri);
    const src = open(project);
    const coverage = await sync(project, src);
    expect(coverage.sessions.included).toBe(1);
    expect(coverage.sessions.oldest).toBe(new Date(T1).toISOString());
    expect(coverage.sessions.newest).toBe(new Date(T2).toISOString());
    const path = join(built.dbPath, 'chat-1');
    peek(project.indexPath, (store) => {
      const texts = store.docs.docsOf(path).map((doc) => doc.text);
      expect(texts).toContain('User: Why do we use SKIP LOCKED for the queue?');
      expect(store.docs.sessionTitle(path)).toBe('Queue design');
      expect(store.docs.docsOf(path).find((doc) => doc.kind === 'message')?.ts).toBe(Date.parse(T1));
    });
  });

  it('stores the exchanges in order with composerId#bubbleId locators', async () => {
    const project = cursorProject('cursor-sync-ex-');
    const built = home(project.userDir, project.folderUri);
    await sync(project, open(project));
    const path = join(built.dbPath, 'chat-1');
    peek(project.indexPath, (store) => {
      const rows = store.history.exchangesOfSource(path);
      expect(rows).toHaveLength(1);
      expect(rows[0].userLocator).toBe('chat-1#u1');
      expect(rows[0].replyLocator).toBe('chat-1#a1');
      expect(rows[0].userText).toContain('SKIP LOCKED');
    });
  });

  it('redacts a secret in a stored exchange as well as in stored documents', async () => {
    const secret = ['sk-', 'b'.repeat(24)].join('');
    const project = cursorProject('cursor-sync-secret-');
    const built = home(project.userDir, project.folderUri, { text: `use ${secret} for the call` });
    await sync(project, open(project));
    peek(project.indexPath, (store) => {
      const path = join(built.dbPath, 'chat-1');
      const docs = store.docs
        .docsOf(path)
        .map((doc) => doc.text)
        .join('\n');
      const row = store.history.exchangesOfSource(path)[0];
      expect(docs).not.toContain(secret);
      expect(docs).toContain('[REDACTED:api-key]');
      expect(row.userText).not.toContain(secret);
      expect(row.userText).toContain('[REDACTED:api-key]');
    });
  });

  it('keeps stored documents when the database disappears while a chat is parsed', async () => {
    const project = cursorProject('cursor-sync-vanish-');
    const built = home(project.userDir, project.folderUri, { last: 100 });
    const src = open(project);
    await sync(project, src);
    const db = new DatabaseSync(built.dbPath);
    db.prepare('UPDATE composerHeaders SET lastUpdatedAt = 999').run();
    db.close();
    src.beforeParse = () => rmSync(built.dbPath);
    let thrown: unknown;
    try {
      await sync(project, src);
    } catch (err) {
      thrown = err;
    }
    const left = peek(project.indexPath, (store) => store.docs.docsOf(join(built.dbPath, 'chat-1')).length);
    // The parse still throws when the database vanishes. Sync catches that one chat, so the run finishes and the
    // stored documents stay.
    expect({ threw: Boolean(thrown), docsLeft: left > 0 }).toEqual({ threw: false, docsLeft: true });
  });

  const brokenChats: Array<{ name: string; corrupt: (db: DatabaseSync) => void }> = [
    {
      name: 'missing-data',
      corrupt: (db) => {
        db.prepare("DELETE FROM cursorDiskKV WHERE key = 'composerData:chat-1'").run();
      },
    },
    {
      name: 'missing-all-bubbles',
      corrupt: (db) => {
        db.prepare("DELETE FROM cursorDiskKV WHERE key LIKE 'bubbleId:chat-1:%'").run();
      },
    },
    {
      name: 'missing-some-bubbles',
      corrupt: (db) => {
        db.prepare("DELETE FROM cursorDiskKV WHERE key = 'bubbleId:chat-1:a1'").run();
      },
    },
    {
      name: 'invalid-composer-json',
      corrupt: (db) => {
        db.prepare("UPDATE cursorDiskKV SET value = ? WHERE key = 'composerData:chat-1'").run(Buffer.from('{bad'));
      },
    },
    {
      name: 'wrong-headers-type',
      corrupt: (db) => {
        db.prepare("UPDATE cursorDiskKV SET value = ? WHERE key = 'composerData:chat-1'").run(
          Buffer.from(
            JSON.stringify({
              name: 'Queue design',
              workspaceIdentifier: { id: 'w' },
              fullConversationHeadersOnly: 'bad',
            }),
          ),
        );
      },
    },
    {
      name: 'unusable-header-bubble-id',
      corrupt: (db) => {
        db.prepare("UPDATE cursorDiskKV SET value = ? WHERE key = 'composerData:chat-1'").run(
          Buffer.from(
            JSON.stringify({
              name: 'Queue design',
              workspaceIdentifier: { id: 'w' },
              fullConversationHeadersOnly: [{ type: 1 }, { bubbleId: 'a1', type: 2 }],
            }),
          ),
        );
      },
    },
  ];

  // One test per broken chat: each case runs two syncs, so the cases must not share one test's time budget.
  it.each(brokenChats)(
    'holds stored history and indexes healthy chats without failing sync when a chat is broken: $name',
    async (c) => {
      const project = cursorProject(`cursor-sync-${c.name}-`);
      const built = home(project.userDir, project.folderUri, { last: 100 });
      const src = open(project);
      await sync(project, src);
      const db = new DatabaseSync(built.dbPath);
      c.corrupt(db);
      // Add a healthy sibling chat in the same DB so we prove the refresh completes and indexes other chats.
      db.prepare(
        'INSERT INTO composerHeaders (composerId, workspaceId, createdAt, lastUpdatedAt) VALUES (?, ?, ?, ?)',
      ).run('chat-healthy', 'w', 50, 200);
      db.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)').run(
        'composerData:chat-healthy',
        Buffer.from(
          JSON.stringify({
            name: 'Healthy chat',
            createdAt: 50,
            workspaceIdentifier: { id: 'w' },
            fullConversationHeadersOnly: [{ bubbleId: 'h1', type: 1 }],
          }),
        ),
      );
      db.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)').run(
        'bubbleId:chat-healthy:h1',
        Buffer.from(JSON.stringify({ _v: 3, type: 1, text: 'Other healthy chat stays indexed.', createdAt: T1 })),
      );
      db.prepare("UPDATE composerHeaders SET lastUpdatedAt = 999 WHERE composerId = 'chat-1'").run();
      db.close();

      await expect(sync(project, src, { keepDeletedHistory: false })).resolves.toBeTruthy();

      const keptPath = join(built.dbPath, 'chat-1');
      const healthyPath = join(built.dbPath, 'chat-healthy');
      const state = peek(project.indexPath, (store) => ({
        messages: store.docs.docsOf(keptPath).filter((doc) => doc.kind === 'message').length,
        exchanges: store.history.exchangesOfSource(keptPath).length,
        healthyTexts: store.docs.docsOf(healthyPath).map((doc) => doc.text),
      }));
      expect({ case: c.name, messagesLeft: state.messages > 0, exchangesLeft: state.exchanges > 0 }).toEqual({
        case: c.name,
        messagesLeft: true,
        exchangesLeft: true,
      });
      expect(state.healthyTexts.join('\n')).toContain('Other healthy chat stays indexed.');
    },
  );

  it('does not parse an unchanged chat again on the next sync', async () => {
    const project = cursorProject('cursor-sync-stamp-');
    home(project.userDir, project.folderUri);
    const src = open(project);
    await sync(project, src);
    await sync(project, src);
    expect(src.parses).toBe(1);
  });

  it('parses a chat again and replaces its documents and exchanges when it gains bubbles', async () => {
    const project = cursorProject('cursor-sync-grow-');
    const built = home(project.userDir, project.folderUri);
    const src = open(project);
    await sync(project, src);
    replace(project, project.folderUri, { last: 200, reply2: 'The timeout is five seconds.' });
    await sync(project, src);
    expect(src.parses).toBe(2);
    const path = join(built.dbPath, 'chat-1');
    peek(project.indexPath, (store) => {
      const texts = store.docs
        .docsOf(path)
        .map((doc) => doc.text)
        .join('\n');
      expect(texts).toContain('The timeout is five seconds.');
      expect(
        store.history
          .exchangesOfSource(path)
          .map((row) => row.replyText)
          .join('\n'),
      ).toContain('The timeout is five seconds.');
    });
  });

  it('keeps a chat deleted in Cursor and counts it as kept from deleted', async () => {
    const project = cursorProject('cursor-sync-keep-');
    const built = home(project.userDir, project.folderUri);
    const src = open(project);
    await sync(project, src);
    replace(project, 'file:///c%3A/other', { id: 'chat-2' });
    const coverage = await sync(project, src);
    expect(coverage.sessions.keptFromDeleted).toBe(1);
    expect(peek(project.indexPath, (store) => store.docs.docsOf(join(built.dbPath, 'chat-1')).length)).toBeGreaterThan(
      0,
    );
  });

  it('drops a deleted chat when keepDeletedHistory is false', async () => {
    const project = cursorProject('cursor-sync-drop-');
    const built = home(project.userDir, project.folderUri);
    const src = open(project);
    await sync(project, src);
    replace(project, 'file:///c%3A/other', { id: 'chat-2' });
    const coverage = await sync(project, src, { keepDeletedHistory: false });
    expect(coverage.sessions.keptFromDeleted).toBe(0);
    expect(peek(project.indexPath, (store) => store.docs.docsOf(join(built.dbPath, 'chat-1')).length)).toBe(0);
  });

  it('holds stored chats and sets historyProblem when the database is corrupt', async () => {
    const project = cursorProject('cursor-sync-corrupt-');
    const built = home(project.userDir, project.folderUri);
    const src = open(project);
    await sync(project, src);
    writeFileSync(built.dbPath, 'not a database');
    const coverage = await sync(project, src, { keepDeletedHistory: false });
    expect(coverage.historyProblem).toBeTruthy();
    expect(peek(project.indexPath, (store) => store.docs.docsOf(join(built.dbPath, 'chat-1')).length)).toBeGreaterThan(
      0,
    );
  });

  it('holds stored chats when a workspace folder cannot be read', async () => {
    const project = cursorProject('cursor-sync-ws-');
    const built = home(project.userDir, project.folderUri);
    const src = open(project);
    await sync(project, src);
    const workspace = join(project.userDir, 'workspaceStorage', 'w', 'workspace.json');
    rmSync(workspace);
    mkdirSync(workspace);
    const coverage = await sync(project, src, { keepDeletedHistory: false });
    expect(coverage.historyProblem).toBeUndefined();
    expect(peek(project.indexPath, (store) => store.docs.docsOf(join(built.dbPath, 'chat-1')).length)).toBeGreaterThan(
      0,
    );
  });

  it('removes the stored documents of a chat the user excludes by composer id', async () => {
    const project = cursorProject('cursor-sync-exclude-');
    const built = home(project.userDir, project.folderUri);
    const src = open(project);
    await sync(project, src);
    await sync(project, src, { excludeSessions: ['chat-1'] });
    peek(project.indexPath, (store) => {
      const path = join(built.dbPath, 'chat-1');
      expect(store.docs.docsOf(path)).toHaveLength(0);
      const info = JSON.parse(store.files.get(path)?.info ?? '{}') as { reason?: string };
      expect(info.reason).toBe('excluded-by-user');
    });
  });

  it('ignores a chat of another folder without parsing or storing it', async () => {
    const project = cursorProject('cursor-sync-outside-');
    const built = home(project.userDir, 'file:///c%3A/other');
    const src = open(project);
    const coverage = await sync(project, src);
    expect(coverage.sessions.included).toBe(0);
    expect(src.parses).toBe(0);
    const path = join(built.dbPath, 'chat-1');
    peek(project.indexPath, (store) => {
      expect(store.docs.docsOf(path)).toHaveLength(0);
      expect(store.files.get(path)).toBeUndefined();
    });
  });
});
