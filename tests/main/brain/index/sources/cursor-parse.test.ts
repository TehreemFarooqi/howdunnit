import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { syncProject } from '../../../../../src/main/brain/sync-project';
import { Store } from '../../../../../src/main/brain/index/store';
import { ClaudeCodeSource } from '../../../../../src/main/brain/index/sources/claude-code';
import { CursorSource } from '../../../../../src/main/brain/index/sources/cursor';
import type { ParsedSession, SessionFile } from '../../../../../src/main/brain/index/sources/types';
import { CursorSyncSource, cursorProject, writeCursorHome, type CursorData } from '../../../../helpers/cursor-db';
import { fakeGit } from '../../../../helpers/fake-git';
import { tempDir } from '../../../../helpers/temp';

const FOLDER = 'c:\\proj';
const FOLDER_URI = 'file:///c%3A/proj';
const ID = 'chat-1';

interface Turn {
  id: string;
  role: 'user' | 'assistant';
  /** Stored as the Claude content and the bubble `text`. A non-string is a wrong-typed field. */
  text: unknown;
  /** Bubble `createdAt` and the Claude record timestamp. Omit both when unset. */
  at?: string | number;
}

function strip(parsed: ParsedSession): unknown {
  const { docs, ...rest } = parsed;
  return { ...rest, docs: docs.map(({ source: _source, ...doc }) => doc) };
}

function claudeLine(turn: Turn): string {
  return JSON.stringify({
    type: turn.role,
    cwd: FOLDER,
    ...(turn.at !== undefined ? { timestamp: turn.at } : {}),
    uuid: turn.id,
    message: turn.role === 'user' ? { content: turn.text } : { content: [{ type: 'text', text: turn.text }] },
  });
}

/** The same conversation as a Claude Code jsonl and as Cursor 3.33 rows. */
function conversation(
  turns: Turn[],
  opts: { title?: string; mtimeMs?: number; composerCreatedAt?: number; id?: string } = {},
): { claude: SessionFile; cursor: SessionFile; userDir: string } {
  const id = opts.id ?? ID;
  const mtimeMs = opts.mtimeMs ?? 40;
  const dir = tempDir('cc-par-');
  const claudePath = join(dir, `${id}.jsonl`);
  const lines = turns.map(claudeLine);
  if (opts.title) lines.push(JSON.stringify({ type: 'custom-title', customTitle: opts.title }));
  writeFileSync(claudePath, lines.join('\n'));
  const body: Record<string, unknown> = {
    workspaceIdentifier: { id: 'w' },
    fullConversationHeadersOnly: turns.map((turn) => ({ bubbleId: turn.id, type: turn.role === 'user' ? 1 : 2 })),
  };
  if (opts.title) body.name = opts.title;
  if (opts.composerCreatedAt !== undefined) body.createdAt = opts.composerCreatedAt;
  const userDir = tempDir('cur-par-');
  const home = writeCursorHome(userDir, {
    headers: [{ composerId: id, workspaceId: 'w', lastUpdatedAt: mtimeMs }],
    data: [{ composerId: id, raw: JSON.stringify(body) }],
    extraKv: turns.map((turn) => ({
      key: `bubbleId:${id}:${turn.id}`,
      value: JSON.stringify({
        _v: 3,
        type: turn.role === 'user' ? 1 : 2,
        ...(turn.text !== undefined ? { text: turn.text } : {}),
        ...(turn.at !== undefined ? { createdAt: turn.at } : {}),
      }),
    })),
    workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
  });
  const file = (path: string): SessionFile => ({ path, sessionId: id, size: 0, mtimeMs, inProjectDir: true });
  return { claude: file(claudePath), cursor: file(join(home.dbPath, id)), userDir };
}

async function parseBoth(
  built: ReturnType<typeof conversation>,
): Promise<{ claude: ParsedSession; cursor: ParsedSession }> {
  const claude = await new ClaudeCodeSource(tempDir('cc-miss-')).parse(built.claude, [FOLDER]);
  const cursor = await new CursorSource(built.userDir).parse(built.cursor, [FOLDER]);
  return { claude, cursor };
}

async function expectSame(built: ReturnType<typeof conversation>): Promise<ParsedSession> {
  const { claude, cursor } = await parseBoth(built);
  expect(strip(cursor)).toEqual(strip(claude));
  expect(cursor.docs.map((doc) => doc.source)).toEqual(cursor.docs.map(() => built.cursor.path));
  if (cursor.docs.length > 0) expect(built.cursor.path).not.toBe(built.claude.path);
  return cursor;
}

const T1 = '2026-03-01T12:00:00.000Z';
const T2 = '2026-03-01T12:00:01.000Z';
const T3 = '2026-03-01T12:00:02.000Z';
const T4 = '2026-03-01T12:00:03.000Z';

describe('CursorSource.parse', () => {
  it('matches the Claude parse of the same conversation except each document source', async () => {
    const built = conversation(
      [
        { id: 'u1', role: 'user', text: 'Where is the parser?', at: T1 },
        { id: 'a1', role: 'assistant', text: 'It lives in sources.', at: T2 },
        { id: 'u2', role: 'user', text: 'And the tests?', at: T3 },
        { id: 'a2', role: 'assistant', text: 'Beside them.', at: T4 },
      ],
      { title: 'Parser notes', mtimeMs: 50, composerCreatedAt: 999 },
    );
    const cursor = await expectSame(built);
    expect(cursor.exchanges).toHaveLength(2);
    expect(cursor.exchanges[0]).toMatchObject({ userText: 'Where is the parser?', replyText: 'It lives in sources.' });
    expect(cursor.exchanges[1]).toMatchObject({ userText: 'And the tests?', replyText: 'Beside them.' });
    expect(cursor.docs.map((doc) => doc.ts)).toEqual([
      Date.parse(T1),
      Date.parse(T2),
      Date.parse(T3),
      Date.parse(T4),
      Date.parse(T4),
    ]);
    expect(cursor.firstTs).toBe(Date.parse(T1));
    expect(cursor.lastTs).toBe(Date.parse(T4));
    expect(cursor.title).toBe('Parser notes');
  });

  it('follows Claude for an empty reply, an injected prompt, an interruption and a one-shot session', async () => {
    await expectSame(
      conversation([
        { id: 'u1', role: 'user', text: 'First question', at: T1 },
        { id: 'a1', role: 'assistant', text: '', at: T2 },
        { id: 'u2', role: 'user', text: 'Second question', at: T3 },
        { id: 'a2', role: 'assistant', text: 'A real reply', at: T4 },
      ]),
    );
    await expectSame(
      conversation(
        [
          { id: 'u1', role: 'user', text: '<system-reminder>hidden</system-reminder>', at: T1 },
          { id: 'a1', role: 'assistant', text: 'nothing to answer', at: T2 },
          { id: 'u2', role: 'user', text: 'hello <system-reminder>noise</system-reminder>', at: T3 },
          { id: 'a2', role: 'assistant', text: 'hello back', at: T4 },
        ],
        { id: 'chat-injected' },
      ),
    );
    await expectSame(
      conversation(
        [
          { id: 'u1', role: 'user', text: 'hold on', at: T1 },
          { id: 'u2', role: 'user', text: '[Request interrupted by user]', at: T2 },
          { id: 'a1', role: 'assistant', text: 'stopped', at: T3 },
        ],
        { id: 'chat-cut' },
      ),
    );
    const once = await expectSame(
      conversation([{ id: 'u1', role: 'user', text: 'ship it', at: T1 }], { id: 'chat-once', title: 'One shot' }),
    );
    expect(once.exchanges).toEqual([]);
    expect(once.exchangeDrops?.automated).toBe(1);
  });

  it('follows Claude when a timestamp is missing or unparseable, or a field has the wrong type', async () => {
    await expectSame(
      conversation(
        [
          { id: 'u1', role: 'user', text: 'timed', at: T1 },
          { id: 'a1', role: 'assistant', text: 'untimed' },
        ],
        { id: 'chat-gap', mtimeMs: 80 },
      ),
    );
    await expectSame(
      conversation([{ id: 'u1', role: 'user', text: 'bad clock', at: 'not-a-time' }], {
        id: 'chat-bad-clock',
        mtimeMs: 80,
      }),
    );
    await expectSame(conversation([{ id: 'u1', role: 'user', text: 12, at: T1 }], { id: 'chat-wrong', mtimeMs: 80 }));
    const untitled = await expectSame(
      conversation(
        [
          { id: 'u1', role: 'user', text: 'no name', at: T1 },
          { id: 'a1', role: 'assistant', text: 'still here', at: T2 },
        ],
        { id: 'chat-noname' },
      ),
    );
    expect(untitled.title).toBeUndefined();
    expect(untitled.docs.some((doc) => doc.kind === 'title')).toBe(false);
  });

  it('accepts a finite createdAt as epoch milliseconds and uses composer createdAt when no bubble time parses', async () => {
    const userDir = tempDir('cur-epoch-');
    const epoch = 1_700_000_000_000;
    const home = writeCursorHome(userDir, {
      headers: [
        { composerId: 'epoch', workspaceId: 'w', lastUpdatedAt: 80 },
        { composerId: 'none', workspaceId: 'w', lastUpdatedAt: 80 },
      ],
      data: [
        composer('epoch', {
          fullConversationHeadersOnly: [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'a1', type: 2 },
          ],
        }),
        composer('none', {
          name: 'Undated',
          createdAt: epoch,
          fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }],
        }),
      ],
      extraKv: [
        bubble('epoch', 'u1', { text: 'from a number', createdAt: epoch }),
        bubble('epoch', 'a1', { text: 'then words', createdAt: T2 }),
        bubble('none', 'u1', { text: 'no clock', createdAt: true }),
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const src = new CursorSource(userDir);
    const numbered = await src.parse(session(home.dbPath, 'epoch', 80), [FOLDER]);
    expect(numbered.malformedLines).toBe(0);
    expect(numbered.docs.map((doc) => doc.ts)).toEqual([epoch, Date.parse(T2)]);
    expect(numbered.firstTs).toBe(epoch);
    expect(numbered.lastTs).toBe(Date.parse(T2));
    const undated = await src.parse(session(home.dbPath, 'none', 80), [FOLDER]);
    expect(undated.malformedLines).toBe(1);
    expect(undated.docs.filter((doc) => doc.kind === 'message').map((doc) => doc.ts)).toEqual([80]);
    expect(undated.firstTs).toBe(epoch);
    expect(undated.lastTs).toBe(epoch);
    expect(undated.docs.find((doc) => doc.kind === 'title')).toMatchObject({
      text: 'Session: Undated',
      ts: epoch,
    });
  });

  it('skips an invalid bubble and a missing bubble row, and does not throw', async () => {
    const userDir = tempDir('cur-bad-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [
        composer(ID, {
          fullConversationHeadersOnly: [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'bad', type: 2 },
            { bubbleId: 'gone', type: 1 },
            { bubbleId: 'a1', type: 2 },
          ],
        }),
      ],
      extraKv: [
        bubble(ID, 'u1', { text: 'keep', createdAt: T1 }),
        { key: `bubbleId:${ID}:bad`, value: '{' },
        bubble(ID, 'a1', { text: 'kept too', createdAt: T2 }),
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID, 10), [FOLDER]);
    expect(parsed.malformedLines).toBe(2);
    expect(parsed.docs.map((doc) => doc.text)).toEqual(['User: keep', 'Assistant: kept too']);
  });

  it('returns no documents for a chat with no bubble rows', async () => {
    const userDir = tempDir('cur-empty-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [composer(ID, { createdAt: 5, fullConversationHeadersOnly: [] })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    expect(parsed.docs).toEqual([]);
    expect(parsed.exchanges).toEqual([]);
    expect(parsed.cwds).toEqual([FOLDER]);
    expect(parsed.malformedLines).toBe(0);
  });

  it('reads only that chat composerData and bubble rows', async () => {
    const userDir = tempDir('cur-scope-');
    const home = writeCursorHome(userDir, {
      headers: [
        { composerId: 'chat-a', workspaceId: 'w' },
        { composerId: 'chat-b', workspaceId: 'w' },
      ],
      data: [
        composer('chat-a', {
          conversationMap: { '0': { text: 'from-map' } },
          fullConversationHeadersOnly: [{ bubbleId: 'b1', type: 1 }],
        }),
        composer('chat-b', {
          fullConversationHeadersOnly: [{ bubbleId: 'b1', type: 1 }],
        }),
      ],
      extraKv: [
        bubble('chat-a', 'b1', { text: 'our-text', createdAt: T1 }),
        bubble('chat-a', 'extra', { text: 'not-in-headers', createdAt: T1 }),
        bubble('chat-b', 'b1', { text: 'other-chat', createdAt: T1 }),
        { key: 'agentKv:chat-a:row', value: JSON.stringify({ text: 'agent-row' }) },
        { key: 'bubbleId:chat-b:bad', value: '{' },
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, 'chat-a'), [FOLDER]);
    const text = parsed.docs.map((doc) => doc.text).join('\n');
    expect(text).toContain('our-text');
    expect(text).not.toContain('other-chat');
    expect(text).not.toContain('from-map');
    expect(text).not.toContain('not-in-headers');
    expect(text).not.toContain('agent-row');
    expect(parsed.malformedLines).toBe(0);
  });

  it('does not coerce a header type that is not a number', async () => {
    const userDir = tempDir('cur-type-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [composer(ID, { fullConversationHeadersOnly: [{ bubbleId: 'u1', type: '1' }] })],
      extraKv: [bubble(ID, 'u1', { text: 'hello', createdAt: T1 })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    expect(parsed.docs.filter((doc) => doc.kind === 'message')).toEqual([]);
    expect(parsed.malformedLines).toBe(1);
    expect(JSON.stringify(parsed.docs)).not.toContain('hello');
  });

  it('redacts a synthetic key in a stored Cursor message', async () => {
    const secret = ['sk-', 'a'.repeat(20)].join('');
    const project = tempDir('cursor-redact-');
    const drive = /^[A-Za-z]:\\/.test(project);
    const folder = drive ? project : FOLDER;
    const userDir = tempDir('cursor-redact-user-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, lastUpdatedAt: 3 }],
      data: [
        composer(ID, {
          createdAt: 3,
          workspaceIdentifier: drive ? { uri: { fsPath: project } } : { id: 'w' },
          fullConversationHeadersOnly: [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'a1', type: 2 },
          ],
        }),
      ],
      extraKv: [
        bubble(ID, 'u1', { text: `token ${secret}`, createdAt: T1 }),
        bubble(ID, 'a1', { text: 'ok', createdAt: T2 }),
      ],
      workspaces: drive ? [] : [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const file = session(home.dbPath, ID, 3);
    const parsed = await new CursorSource(userDir).parse(file, [folder]);
    const parsedText = parsed.docs.map((doc) => doc.text).join('\n');
    expect(parsedText).not.toContain(secret);
    expect(parsedText).toContain('[REDACTED:api-key]');
    const located = cursorProject('cursor-redact-sync-');
    const synced = writeCursorHome(located.userDir, {
      headers: [{ composerId: ID, workspaceId: 'w', lastUpdatedAt: 3 }],
      data: [
        composer(ID, {
          createdAt: 3,
          workspaceIdentifier: { id: 'w' },
          fullConversationHeadersOnly: [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'a1', type: 2 },
          ],
        }),
      ],
      extraKv: [
        bubble(ID, 'u1', { text: `token ${secret}`, createdAt: T1 }),
        bubble(ID, 'a1', { text: 'ok', createdAt: T2 }),
      ],
      workspaces: [{ id: 'w', json: { folder: located.folderUri } }],
    });
    await syncProject({
      git: fakeGit(),
      projectDir: located.project,
      dbPath: located.indexPath,
      sources: [new CursorSyncSource(located)],
    });
    const store = new Store(located.indexPath);
    try {
      const stored = store.docs
        .docsOf(join(synced.dbPath, ID))
        .map((doc) => doc.text)
        .join('\n');
      expect(stored).not.toContain(secret);
      expect(stored).toContain('[REDACTED:api-key]');
    } finally {
      store.close();
    }
  });

  it('follows Claude when bubble times are out of header order', async () => {
    const parsed = await expectSame(
      conversation(
        [
          { id: 'u1', role: 'user', text: 'later prompt', at: T4 },
          { id: 'a1', role: 'assistant', text: 'earlier reply', at: T1 },
        ],
        { id: 'chat-order' },
      ),
    );
    expect(parsed.firstTs).toBe(Date.parse(T1));
    expect(parsed.lastTs).toBe(Date.parse(T4));
    expect(parsed.docs.filter((doc) => doc.kind === 'message').map((doc) => doc.ts)).toEqual([
      Date.parse(T4),
      Date.parse(T1),
    ]);
  });

  it('redacts a key that would be split by a chunk boundary', async () => {
    const secret = ['sk-', 'b'.repeat(20)].join('');
    const userDir = tempDir('cur-chunk-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [composer(ID, { fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })],
      extraKv: [bubble(ID, 'u1', { text: `${'m'.repeat(1983)}!${secret}`, createdAt: T1 })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    const text = parsed.docs.map((doc) => doc.text).join('\n');
    expect(text).not.toContain(secret);
    expect(text).not.toContain('sk-');
    expect(text.replaceAll('\n', '')).toContain('[REDACTED:api-key]');
  });

  it('counts an invalid composer row and does not throw', async () => {
    const userDir = tempDir('cur-bad-composer-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [{ composerId: ID, raw: '{not json' }],
      extraKv: [bubble(ID, 'u1', { text: 'kept', createdAt: T1 })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    expect(parsed.malformedLines).toBe(1);
    expect(parsed.docs).toEqual([]);
    expect(parsed.cwds).toEqual([FOLDER]);
  });

  it('drops a wrong-typed composer name and a header without a bubble id', async () => {
    const userDir = tempDir('cur-bad-fields-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [
        composer(ID, {
          name: 12,
          fullConversationHeadersOnly: [{ type: 1 }, { bubbleId: 'u1', type: 1 }, { bubbleId: 'a1', type: 3 }],
        }),
      ],
      extraKv: [
        bubble(ID, 'u1', { text: 'kept', createdAt: T1 }),
        bubble(ID, 'a1', { text: 'not a role', createdAt: T2 }),
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID, 80), [FOLDER]);
    expect(parsed.docs.map((doc) => doc.text)).toEqual(['User: kept']);
    expect(parsed.title).toBeUndefined();
    expect(parsed.malformedLines).toBeGreaterThanOrEqual(2);
    expect(parsed.unknownTypes['3']).toBe(1);
    expect(JSON.stringify(parsed)).not.toContain('Session: 12');
  });

  it('treats a numeric string createdAt as missing', async () => {
    const userDir = tempDir('cur-numstr-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [composer(ID, { fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })],
      extraKv: [bubble(ID, 'u1', { text: 'digits', createdAt: '1700000000000' })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID, 80), [FOLDER]);
    expect(parsed.docs.map((doc) => doc.ts)).toEqual([80]);
    expect(parsed.firstTs).toBeUndefined();
    expect(parsed.lastTs).toBeUndefined();
  });

  it('does not read a widened bubble range or the whole composer index', async () => {
    const userDir = tempDir('cur-range-');
    const home = writeCursorHome(userDir, {
      headers: [
        { composerId: 'chat-a', workspaceId: 'w' },
        { composerId: 'chat-ab', workspaceId: 'w' },
      ],
      data: [
        composer('chat-a', { fullConversationHeadersOnly: [{ bubbleId: 'b1', type: 1 }] }),
        composer('chat-ab', { fullConversationHeadersOnly: [{ bubbleId: 'b1', type: 1 }] }),
      ],
      extraKv: [
        bubble('chat-a', 'b1', { text: 'our-text', createdAt: T1 }),
        bubble('chat-ab', 'b1', { text: 'wider-chat', createdAt: T1 }),
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
    try {
      const parsed = await new CursorSource(userDir).parse(session(home.dbPath, 'chat-a'), [FOLDER]);
      const text = parsed.docs.map((doc) => doc.text).join('\n');
      expect(text).toContain('our-text');
      expect(text).not.toContain('wider-chat');
      const queries = prepare.mock.calls.map((call) => String(call[0]));
      expect(queries.some((sql) => sql.includes('composerData;'))).toBe(false);
      expect(queries.some((sql) => sql.includes('composer.composerData'))).toBe(false);
      const bubbleSql = queries.find((sql) => sql.includes('$.text'));
      expect(bubbleSql).toBeTruthy();
      const explain = new DatabaseSync(home.dbPath, { readOnly: true });
      try {
        const detail = explain
          .prepare(`EXPLAIN QUERY PLAN ${bubbleSql}`)
          .all()
          .map((row) => String(row.detail))
          .join(' ');
        expect(detail).toContain('key>? AND key<?');
        expect(detail).not.toMatch(/SCAN/);
      } finally {
        explain.close();
      }
    } finally {
      prepare.mockRestore();
    }
  });

  it('does not parse an id that would widen the key range, and discover skips it', async () => {
    const userDir = tempDir('cur-id-');
    const home = writeCursorHome(userDir, {
      headers: [
        { composerId: 'chat-a', workspaceId: 'w' },
        { composerId: 'chat-a:x', workspaceId: 'w' },
        { composerId: 'chat-a;', workspaceId: 'w' },
        { composerId: '..', workspaceId: 'w' },
      ],
      data: [
        composer('chat-a', { fullConversationHeadersOnly: [{ bubbleId: 'b1', type: 1 }] }),
        composer('chat-a:x', { fullConversationHeadersOnly: [{ bubbleId: 'b1', type: 1 }] }),
        composer('..', { fullConversationHeadersOnly: [{ bubbleId: 'b1', type: 1 }] }),
      ],
      extraKv: [
        bubble('chat-a', 'b1', { text: 'ours', createdAt: T1 }),
        bubble('chat-a:x', 'b1', { text: 'colon-id', createdAt: T1 }),
        bubble('..', 'b1', { text: 'climbed', createdAt: T1 }),
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const src = new CursorSource(userDir);
    const found = await src.discover([FOLDER]);
    expect(found.files.map((file) => file.sessionId).sort()).toEqual(['chat-a']);
    for (const id of ['chat-a:x', 'chat-a;', '..']) {
      const parsed = await src.parse(session(home.dbPath, id), [FOLDER]);
      expect(parsed.docs).toEqual([]);
      expect(JSON.stringify(parsed)).not.toContain('colon-id');
      expect(JSON.stringify(parsed)).not.toContain('climbed');
    }
  });

  it('refuses a write while it parses', async () => {
    const userDir = tempDir('cur-parse-ro-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [composer(ID, { fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })],
      extraKv: [bubble(ID, 'u1', { text: 'kept', createdAt: T1 })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const seen = new WeakSet<object>();
    let writes = 0;
    const orig = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (!seen.has(this)) {
        seen.add(this);
        let writeError: unknown;
        try {
          this.exec('CREATE TABLE write_probe (id)');
        } catch (err) {
          writeError = err;
        }
        writes += 1;
        expect((writeError as { errcode?: number } | undefined)?.errcode).toBe(8);
      }
      return orig.call(this, sql);
    });
    try {
      const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
      expect(parsed.docs.map((doc) => doc.text)).toEqual(['User: kept']);
      expect(writes).toBeGreaterThanOrEqual(1);
      expect(existsSync(`${home.dbPath}-wal`)).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('throws when the workspace folder cannot be read, instead of returning no folder', async () => {
    const userDir = tempDir('cur-unreadable-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'ws-hidden' }],
      data: [composer(ID, { fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })],
      extraKv: [bubble(ID, 'u1', { text: 'kept', createdAt: T1 })],
    });
    mkdirSync(join(userDir, 'workspaceStorage', 'ws-hidden', 'workspace.json'), { recursive: true });
    await expect(new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER])).rejects.toThrow(
      expect.objectContaining({ message: expect.stringContaining(userDir) as string }),
    );
    try {
      await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      expect(message).toContain(userDir);
      expect(message).not.toContain('workspaceStorage');
      expect(message).not.toContain('ws-hidden');
    }
  });

  it('uses the header workspace id as the chat folder', async () => {
    const userDir = tempDir('cur-cwd-header-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [composer(ID, { fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })],
      extraKv: [bubble(ID, 'u1', { text: 'kept', createdAt: T1 })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    expect(parsed.cwds).toEqual([FOLDER]);
  });

  it('uses the composerData workspace id as the chat folder when the header has none', async () => {
    const userDir = tempDir('cur-cwd-data-');
    const home = writeCursorHome(userDir, {
      headersTable: false,
      data: [{ composerId: ID, workspaceId: 'w', raw: undefined, headers: 0 }],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    expect(parsed.cwds).toEqual([FOLDER]);
  });

  it('uses the composerData fsPath as the chat folder when there is no workspace id', async () => {
    const userDir = tempDir('cur-cwd-path-');
    const home = writeCursorHome(userDir, {
      headersTable: false,
      data: [{ composerId: ID, fsPath: 'c:\\proj' }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    expect(parsed.cwds).toEqual([FOLDER]);
  });

  it('throws when the database file is a directory, instead of returning an empty session', async () => {
    const userDir = tempDir('cur-dir-db-');
    const dbPath = join(userDir, 'globalStorage', 'state.vscdb');
    mkdirSync(dbPath, { recursive: true });
    await expect(new CursorSource(userDir).parse(session(dbPath, ID), [FOLDER])).rejects.toThrow();
  });

  it('treats ENOENT and ENOTDIR on the database path the same way', async () => {
    const missing = tempDir('cur-enoent-');
    mkdirSync(join(missing, 'globalStorage'), { recursive: true });
    const missingDb = join(missing, 'globalStorage', 'state.vscdb');
    await expect(new CursorSource(missing).parse(session(missingDb, ID), [FOLDER])).rejects.toThrow();

    const blocked = tempDir('cur-enotdir-');
    writeFileSync(join(blocked, 'globalStorage'), 'not-a-directory');
    const blockedDb = join(blocked, 'globalStorage', 'state.vscdb');
    await expect(new CursorSource(blocked).parse(session(blockedDb, ID), [FOLDER])).rejects.toThrow();
  });

  it('throws when the database path cannot be stated, instead of returning an empty session', async () => {
    const userDir = tempDir('cur-stat-');
    writeFileSync(join(userDir, 'globalStorage'), 'not-a-directory');
    const dbPath = join(userDir, 'globalStorage', 'state.vscdb');
    await expect(new CursorSource(userDir).parse(session(dbPath, ID), [FOLDER])).rejects.toThrow();
  });

  it('names only the user folder when a database read fails', async () => {
    const missing = tempDir('cur-sanitise-');
    mkdirSync(join(missing, 'globalStorage'), { recursive: true });
    const missingDb = join(missing, 'globalStorage', 'state.vscdb');
    await expect(new CursorSource(missing).parse(session(missingDb, ID), [FOLDER])).rejects.toThrow(missing);
    await expect(new CursorSource(missing).parse(session(missingDb, ID), [FOLDER])).rejects.not.toThrow(
      /state\.vscdb|globalStorage/,
    );

    const garbage = tempDir('cur-garbage-');
    const home = writeCursorHome(garbage, { headers: [], kvTable: false });
    writeFileSync(home.dbPath, 'not a database');
    await expect(new CursorSource(garbage).parse(session(home.dbPath, ID), [FOLDER])).rejects.toThrow(garbage);
    await expect(new CursorSource(garbage).parse(session(home.dbPath, ID), [FOLDER])).rejects.not.toThrow(
      /state\.vscdb|globalStorage/,
    );
  });

  it('retries an immutable read that throws once the database has changed', async () => {
    const userDir = tempDir('cur-retry-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [composer(ID, { fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })],
      extraKv: [bubble(ID, 'u1', { text: 'kept', createdAt: T1 })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    let reads = 0;
    const orig = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (String(sql).includes('$.text')) {
        reads += 1;
        if (reads === 1) {
          utimesSync(home.dbPath, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
          throw new Error('bad page');
        }
      }
      return orig.call(this, sql);
    });
    try {
      const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
      expect(parsed.docs.map((doc) => doc.text)).toEqual(['User: kept']);
      expect(reads).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('drops the raw error and cause without leaking the database path when a retry fails', async () => {
    for (const firstFails of [true, false]) {
      const userDir = tempDir('cur-retry-err-');
      const home = writeCursorHome(userDir, {
        headers: [{ composerId: ID, workspaceId: 'w' }],
        data: [composer(ID, { fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })],
        extraKv: [bubble(ID, 'u1', { text: 'kept', createdAt: T1 })],
        workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
      });
      let reads = 0;
      const orig = DatabaseSync.prototype.prepare;
      const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
        this: DatabaseSync,
        sql: string,
      ) {
        if (String(sql).includes('$.text')) {
          reads += 1;
          if (reads === 1) {
            utimesSync(home.dbPath, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
            if (firstFails) throw Object.assign(new Error(`bad page in ${home.dbPath}`), { code: 'EIO' });
          } else {
            throw Object.assign(new Error(`raw sqlite failure on ${home.dbPath}`), { code: 'EIO' });
          }
        }
        return orig.call(this, sql);
      });
      try {
        let thrown: Error | undefined;
        try {
          await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
        } catch (err) {
          thrown = err as Error;
        }
        expect(thrown).toBeInstanceOf(Error);
        expect(thrown?.message).toContain(userDir);
        expect(thrown?.message).not.toContain(home.dbPath);
        expect(thrown?.message).not.toContain('state.vscdb');
        expect(thrown?.message).not.toContain('raw sqlite failure');
        expect(thrown?.cause).toBeUndefined();
      } finally {
        spy.mockRestore();
      }
    }
  });

  it('does not reread when a rollback journal is already present', async () => {
    const userDir = tempDir('cur-journal-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [composer(ID, { fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })],
      extraKv: [bubble(ID, 'u1', { text: 'kept', createdAt: T1 })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    writeFileSync(`${home.dbPath}-journal`, '');
    let reads = 0;
    const orig = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (String(sql).includes('$.text')) {
        reads += 1;
        if (reads === 1) utimesSync(home.dbPath, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
      }
      return orig.call(this, sql);
    });
    try {
      const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
      expect(parsed.docs.map((doc) => doc.text)).toEqual(['User: kept']);
      expect(reads).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('ignores a bubble time outside the date range', async () => {
    const userDir = tempDir('cur-huge-time-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [composer(ID, { createdAt: 1e20, fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })],
      extraKv: [bubble(ID, 'u1', { text: 'kept', createdAt: 1e20 })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID, 80), [FOLDER]);
    expect(parsed.firstTs).toBeUndefined();
    expect(parsed.docs.find((doc) => doc.kind === 'message')?.ts).toBe(80);
  });

  it('does not throw when a bubble time is a 64-bit integer', async () => {
    const userDir = tempDir('cur-wide-int-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [composer(ID, { fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })],
      extraKv: [
        {
          key: `bubbleId:${ID}:u1`,
          value: '{"_v":3,"type":1,"text":"kept","createdAt":1700000000000000000}',
        },
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID, 80), [FOLDER]);
    expect(parsed.docs.map((doc) => doc.text)).toEqual(['User: kept']);
    expect(parsed.firstTs).toBeUndefined();
    expect(parsed.docs[0]?.ts).toBe(80);
  });

  it('counts a bubble whose JSON value is an array or a number', async () => {
    const userDir = tempDir('cur-nonobj-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [
        composer(ID, {
          fullConversationHeadersOnly: [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'arr', type: 1 },
            { bubbleId: 'num', type: 1 },
          ],
        }),
      ],
      extraKv: [
        bubble(ID, 'u1', { text: 'kept', createdAt: T1 }),
        { key: `bubbleId:${ID}:arr`, value: '[]' },
        { key: `bubbleId:${ID}:num`, value: '5' },
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    expect(parsed.docs.map((doc) => doc.text)).toEqual(['User: kept']);
    expect(parsed.malformedLines).toBe(2);
  });

  it('counts a bad bubble a header points to and ignores an orphan bad row', async () => {
    const userDir = tempDir('cur-orphan-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [
        composer(ID, {
          fullConversationHeadersOnly: [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'bad', type: 1 },
          ],
        }),
      ],
      extraKv: [
        bubble(ID, 'u1', { text: 'kept', createdAt: T1 }),
        { key: `bubbleId:${ID}:bad`, value: '{not json' },
        { key: `bubbleId:${ID}:orphan`, value: '[]' },
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    expect(parsed.docs.map((doc) => doc.text)).toEqual(['User: kept']);
    expect(parsed.malformedLines).toBe(1);
  });

  it('strips a timestamp wrapper and keeps the prompt', async () => {
    const userDir = tempDir('cur-stamp-wrap-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [
        composer(ID, {
          fullConversationHeadersOnly: [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'a1', type: 2 },
          ],
        }),
      ],
      extraKv: [
        bubble(ID, 'u1', {
          text: '<timestamp>Saturday, Mar 1, 2026, 12:00 PM (UTC)</timestamp>\nWhy do we use SKIP LOCKED for the queue?',
          createdAt: T1,
        }),
        bubble(ID, 'a1', { text: 'Because workers share Postgres.', createdAt: T2 }),
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    const shown = [...parsed.docs.map((doc) => doc.text), ...parsed.exchanges.map((row) => row.userText)].join('\n');
    expect(shown).toContain('Why do we use SKIP LOCKED for the queue?');
    expect(shown).not.toContain('<timestamp>');
  });

  it('does not start an exchange from a notification-only bubble', async () => {
    const userDir = tempDir('cur-notice-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [
        composer(ID, {
          fullConversationHeadersOnly: [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'a1', type: 2 },
          ],
        }),
      ],
      extraKv: [
        bubble(ID, 'u1', {
          text: '<system_notification>The user switched files.</system_notification>',
          createdAt: T1,
        }),
        bubble(ID, 'a1', { text: 'Nothing was asked.', createdAt: T2 }),
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    expect(parsed.exchanges).toHaveLength(0);
    expect(parsed.docs.map((doc) => doc.text).join('\n')).not.toContain('system_notification');
    expect(parsed.exchangeDrops?.injected).toBe(1);
  });

  it('does not attach the reply after a mid-session notification to the earlier exchange', async () => {
    const userDir = tempDir('cur-notice-mid-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [
        composer(ID, {
          fullConversationHeadersOnly: [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'a1', type: 2 },
            { bubbleId: 'u2', type: 1 },
            { bubbleId: 'a2', type: 2 },
          ],
        }),
      ],
      extraKv: [
        bubble(ID, 'u1', { text: 'Why do we use SKIP LOCKED for the queue?', createdAt: T1 }),
        bubble(ID, 'a1', { text: 'Because workers share Postgres.', createdAt: T2 }),
        bubble(ID, 'u2', {
          text: '<system_notification>The user switched files.</system_notification>',
          createdAt: T1,
        }),
        bubble(ID, 'a2', { text: 'Noted the switch.', createdAt: T2 }),
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    expect(parsed.exchanges).toHaveLength(1);
    expect(parsed.exchanges[0]?.replyText).toBe('Because workers share Postgres.');
    expect(parsed.exchanges[0]?.replyLocator).toBe(`${ID}#a1`);
    expect(parsed.exchangeDrops?.injected).toBe(1);
  });

  it('leaves a prompt that only mentions the word timestamp unchanged', async () => {
    const userDir = tempDir('cur-word-stamp-');
    const text = 'Please check the timestamp field before the call.';
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [
        composer(ID, {
          fullConversationHeadersOnly: [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'a1', type: 2 },
          ],
        }),
      ],
      extraKv: [bubble(ID, 'u1', { text, createdAt: T1 }), bubble(ID, 'a1', { text: 'Checked.', createdAt: T2 })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
    expect(parsed.exchanges[0]?.userText).toBe(text);
    expect(parsed.docs.map((doc) => doc.text)).toContain(`User: ${text}`);
  });

  it('keeps a tag pair named inside a sentence', async () => {
    const text =
      'Explain what <timestamp>2026-01-01</timestamp> means in our log format, and what <system_notification>ping</system_notification> is.';
    const parsed = await cursorPrompt(text);
    expect(parsed.exchanges[0]?.userText).toBe(text);
    expect(parsed.docs.map((doc) => doc.text).join('\n')).toContain(text);
  });

  it('keeps a fenced paste that contains the tag', async () => {
    const text = [
      'See the sample:',
      '```',
      '<log><timestamp>2026-01-01</timestamp></log>',
      '```',
      'Why do we use SKIP LOCKED for the queue?',
    ].join('\n');
    const parsed = await cursorPrompt(text);
    const stored = [parsed.exchanges[0]?.userText, ...parsed.docs.map((doc) => doc.text)].join('\n');
    expect(stored).toContain('<log><timestamp>2026-01-01</timestamp></log>');
    expect(stored).toContain('Why do we use SKIP LOCKED for the queue?');
  });

  it('removes two separate wrappers without touching the text between them', async () => {
    const text = [
      '<timestamp>Saturday, Mar 1, 2026, 12:00 PM (UTC)</timestamp>',
      'Why do we use SKIP LOCKED for the queue?',
      '<system_notification>The user switched files.</system_notification>',
      '<timestamp>Monday, Mar 2, 2026, 9:00 AM (UTC)</timestamp>',
      'The timeout is five seconds.',
    ].join('\n');
    const parsed = await cursorPrompt(text);
    const stored = [parsed.exchanges[0]?.userText, ...parsed.docs.map((doc) => doc.text)].join('\n');
    expect(stored).toContain('Why do we use SKIP LOCKED for the queue?');
    expect(stored).toContain('The timeout is five seconds.');
    expect(stored).not.toContain('<timestamp>');
    expect(stored).not.toContain('<system_notification>');
  });

  it('leaves a stray closing tag when wrappers are nested', async () => {
    // Nesting is not parsed: a line-start wrapper ends at the first closing tag, and a later closer stays.
    const text = '<timestamp><timestamp>inner</timestamp>REAL</timestamp> after the wrapper';
    const parsed = await cursorPrompt(text);
    const stored = [parsed.exchanges[0]?.userText, ...parsed.docs.map((doc) => doc.text)].join('\n');
    expect(stored).toContain('REAL</timestamp> after the wrapper');
    expect(stored).not.toContain('inner');
  });

  it('keeps a look-alike tag and an upper-case tag', async () => {
    const text = [
      '<timestamped>2026-01-01</timestamped>',
      '<TIMESTAMP>noon</TIMESTAMP>',
      'The field stays in the log.',
    ].join('\n');
    const parsed = await cursorPrompt(text);
    expect(parsed.exchanges[0]?.userText).toBe(text);
    expect(parsed.docs.map((doc) => doc.text).join('\n')).toContain('<timestamped>2026-01-01</timestamped>');
    expect(parsed.docs.map((doc) => doc.text).join('\n')).toContain('<TIMESTAMP>noon</TIMESTAMP>');
  });

  it('keeps a tag that is not a Cursor wrapper', async () => {
    const text = ['<file>queue.ts</file>', 'Open it before the call.'].join('\n');
    const parsed = await cursorPrompt(text);
    expect(parsed.exchanges[0]?.userText).toBe(text);
    expect(parsed.docs.map((doc) => doc.text).join('\n')).toContain('<file>queue.ts</file>');
  });

  it('stores a user_query wrapper as its inner text', async () => {
    const parsed = await cursorPrompt('<user_query>\nWhy do we use SKIP LOCKED for the queue?\n</user_query>');
    const stored = [parsed.exchanges[0]?.userText, ...parsed.docs.map((doc) => doc.text)].join('\n');
    expect(parsed.exchanges[0]?.userText).toBe('Why do we use SKIP LOCKED for the queue?');
    expect(stored).toContain('User: Why do we use SKIP LOCKED for the queue?');
    expect(stored).not.toContain('<user_query>');
    expect(stored).not.toContain('</user_query>');
  });

  it('keeps a user_query tag named inside a sentence', async () => {
    const text = 'Explain what <user_query> means in the log format.';
    const parsed = await cursorPrompt(text);
    expect(parsed.exchanges[0]?.userText).toBe(text);
    expect(parsed.docs.map((doc) => doc.text).join('\n')).toContain(text);
  });

  it('keeps a user_query pair named inside a sentence', async () => {
    const text = 'Explain what <user_query>the inner words</user_query> means in the log format.';
    const parsed = await cursorPrompt(text);
    expect(parsed.exchanges[0]?.userText).toBe(text);
    expect(parsed.docs.map((doc) => doc.text).join('\n')).toContain(text);
  });

  it('unwraps two user_query wrappers and keeps the text between them', async () => {
    const text = [
      '<user_query>First question.</user_query>',
      'Why do we use SKIP LOCKED for the queue?',
      '<user_query>Second question.</user_query>',
    ].join('\n');
    const parsed = await cursorPrompt(text);
    const stored = parsed.exchanges[0]?.userText;
    expect(stored).toBe(['First question.', 'Why do we use SKIP LOCKED for the queue?', 'Second question.'].join('\n'));
    expect(stored).not.toContain('<user_query>');
    expect(parsed.docs.map((doc) => doc.text).join('\n')).toContain('Why do we use SKIP LOCKED for the queue?');
  });

  it('keeps an upper-case USER_QUERY tag as is', async () => {
    const text = '<USER_QUERY>Why do we use SKIP LOCKED for the queue?</USER_QUERY>';
    const parsed = await cursorPrompt(text);
    expect(parsed.exchanges[0]?.userText).toBe(text);
    expect(parsed.docs.map((doc) => doc.text).join('\n')).toContain(text);
  });

  it('unwraps a user_query tag that has attributes', async () => {
    const parsed = await cursorPrompt('<user_query id="q1">Why do we use SKIP LOCKED for the queue?</user_query>');
    const stored = [parsed.exchanges[0]?.userText, ...parsed.docs.map((doc) => doc.text)].join('\n');
    expect(parsed.exchanges[0]?.userText).toBe('Why do we use SKIP LOCKED for the queue?');
    expect(stored).not.toContain('<user_query');
    expect(stored).not.toContain('id="q1"');
  });

  it('strips a timestamp wrapper that has attributes', async () => {
    const parsed = await cursorPrompt(
      '<timestamp tz="utc">Saturday, Mar 1, 2026, 12:00 PM (UTC)</timestamp>\nWhy do we use SKIP LOCKED for the queue?',
    );
    const stored = [parsed.exchanges[0]?.userText, ...parsed.docs.map((doc) => doc.text)].join('\n');
    expect(parsed.exchanges[0]?.userText).toBe('Why do we use SKIP LOCKED for the queue?');
    expect(stored).not.toContain('<timestamp');
    expect(stored).not.toContain('tz="utc"');
  });

  it('removes a leading timestamp wrapper and keeps the user_query text', async () => {
    const text = [
      '<timestamp>Saturday, Mar 1, 2026, 12:00 PM (UTC)</timestamp>',
      '<user_query>',
      'Why do we use SKIP LOCKED for the queue?',
      '</user_query>',
    ].join('\n');
    const parsed = await cursorPrompt(text);
    const stored = [parsed.exchanges[0]?.userText, ...parsed.docs.map((doc) => doc.text)].join('\n');
    expect(parsed.exchanges[0]?.userText).toBe('Why do we use SKIP LOCKED for the queue?');
    expect(stored).toContain('User: Why do we use SKIP LOCKED for the queue?');
    expect(stored).not.toContain('<timestamp>');
    expect(stored).not.toContain('<user_query>');
  });

  it('cleans a 260 KB user bubble of unclosed wrapper tags without going quadratic', async () => {
    const unclosed = ' <timestamp tz="utc">\n'.repeat(13_000);
    const text = `<timestamp>noon</timestamp>\n<user_query>Why SKIP LOCKED?</user_query>\n${unclosed}`;
    expect(text.length).toBeGreaterThan(260_000);
    const start = performance.now();
    const parsed = await cursorPrompt(text);
    const elapsedMs = performance.now() - start;
    expect(parsed.exchanges[0]?.userText).toContain('Why SKIP LOCKED?');
    expect(parsed.docs[0]?.text).toContain('Why SKIP LOCKED?');
    expect(parsed.docs[0]?.text).not.toContain('noon');
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('does not discover a colon id that is only in composerData', async () => {
    const userDir = tempDir('cur-colon-data-');
    writeCursorHome(userDir, {
      headersTable: false,
      data: [
        { composerId: 'good-chat', workspaceId: 'w', headers: 1 },
        { composerId: 'bad:chat', workspaceId: 'w', headers: 1 },
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const found = await new CursorSource(userDir).discover([FOLDER]);
    expect(found.files.map((file) => file.sessionId)).toEqual(['good-chat']);
  });

  it('throws when a listed chat is missing cursorDiskKV, composerData or bubbleId rows', async () => {
    const noKv = tempDir('cur-no-kv-');
    const noKvHome = writeCursorHome(noKv, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      kvTable: false,
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    await expect(new CursorSource(noKv).parse(session(noKvHome.dbPath, ID), [FOLDER])).rejects.toThrow(noKv);
    await expect(new CursorSource(noKv).parse(session(noKvHome.dbPath, ID), [FOLDER])).rejects.not.toThrow(
      /state\.vscdb|globalStorage/,
    );

    const noData = tempDir('cur-no-data-');
    const noDataHome = writeCursorHome(noData, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    await expect(new CursorSource(noData).parse(session(noDataHome.dbPath, ID), [FOLDER])).rejects.toThrow(noData);

    const noBubbles = tempDir('cur-no-bubbles-');
    const noBubblesHome = writeCursorHome(noBubbles, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [
        composer(ID, {
          name: 'Dropped messages',
          fullConversationHeadersOnly: [
            { bubbleId: 'u1', type: 1 },
            { bubbleId: 'a1', type: 2 },
          ],
        }),
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    await expect(new CursorSource(noBubbles).parse(session(noBubblesHome.dbPath, ID), [FOLDER])).rejects.toThrow(
      noBubbles,
    );
  });

  it('asks the bubble query for this id up to the semicolon bound', async () => {
    const userDir = tempDir('cur-bound-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: 'chat-a', workspaceId: 'w' }],
      data: [composer('chat-a', { fullConversationHeadersOnly: [{ bubbleId: 'b1', type: 1 }] })],
      extraKv: [
        bubble('chat-a', 'b1', { text: 'our-text', createdAt: T1 }),
        { key: 'bubbleId:chat-ab:b1', value: JSON.stringify({ _v: 3, text: 'wider-chat', createdAt: T1 }) },
      ],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const bounds: unknown[][] = [];
    const orig = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      const stmt = orig.call(this, sql);
      if (String(sql).includes('$.text')) {
        const iterate = stmt.iterate.bind(stmt);
        stmt.iterate = ((...args: Parameters<typeof stmt.iterate>) => {
          bounds.push(args);
          return iterate(...args);
        }) as typeof stmt.iterate;
      }
      return stmt;
    });
    try {
      const parsed = await new CursorSource(userDir).parse(session(home.dbPath, 'chat-a'), [FOLDER]);
      expect(parsed.docs.map((doc) => doc.text)).toEqual(['User: our-text']);
      expect(bounds).toEqual([['bubbleId:chat-a:', 'bubbleId:chat-a;']]);
    } finally {
      spy.mockRestore();
    }
  });

  it('rereads when the database time changes and keeps that open read-only', async () => {
    const userDir = tempDir('cur-mtime-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [composer(ID, { fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })],
      extraKv: [bubble(ID, 'u1', { text: 'kept', createdAt: T1 })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const seen = new WeakSet<object>();
    let bubbleReads = 0;
    const orig = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (!seen.has(this)) {
        seen.add(this);
        let writeError: unknown;
        try {
          this.exec('CREATE TABLE write_probe (id)');
        } catch (err) {
          writeError = err;
        }
        expect((writeError as { errcode?: number } | undefined)?.errcode).toBe(8);
      }
      if (String(sql).includes('$.text')) {
        bubbleReads += 1;
        if (bubbleReads === 1)
          utimesSync(home.dbPath, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
      }
      return orig.call(this, sql);
    });
    try {
      const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
      expect(parsed.docs.map((doc) => doc.text)).toEqual(['User: kept']);
      expect(bubbleReads).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('throws when the database cannot be opened', async () => {
    const userDir = tempDir('cur-locked-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [composer(ID, { fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })],
      extraKv: [bubble(ID, 'u1', { text: 'kept', createdAt: T1 })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    const holder = new DatabaseSync(home.dbPath);
    holder.exec('PRAGMA journal_mode=WAL');
    holder.exec('PRAGMA locking_mode=EXCLUSIVE');
    holder.exec('BEGIN EXCLUSIVE');
    try {
      let thrown: Error | undefined;
      try {
        await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
      } catch (err) {
        thrown = err as Error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown?.message).not.toContain('state.vscdb');
      expect(thrown?.cause).toBeUndefined();
    } finally {
      holder.exec('ROLLBACK');
      holder.close();
    }
  });

  it('rereads the bubbles when a wal appears during the immutable read', async () => {
    const userDir = tempDir('cur-wal-');
    const home = writeCursorHome(userDir, {
      headers: [{ composerId: ID, workspaceId: 'w' }],
      data: [composer(ID, { fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }] })],
      extraKv: [bubble(ID, 'u1', { text: 'old question', createdAt: T1 })],
      workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
    });
    expect(existsSync(`${home.dbPath}-wal`)).toBe(false);
    const writers: DatabaseSync[] = [];
    let injected = false;
    let injecting = false;
    const orig = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (!injecting && !injected && String(sql).includes('$.text')) {
        injected = true;
        injecting = true;
        try {
          const writer = new DatabaseSync(home.dbPath);
          writer.exec('PRAGMA journal_mode=WAL');
          writer.exec('PRAGMA wal_autocheckpoint=0');
          writer.exec('BEGIN');
          writer
            .prepare('UPDATE cursorDiskKV SET value = ? WHERE key = ?')
            .run(Buffer.from(JSON.stringify({ _v: 3, text: 'NEW answer', createdAt: T1 })), `bubbleId:${ID}:u1`);
          writer.exec('COMMIT');
          writers.push(writer);
        } finally {
          injecting = false;
        }
      }
      return orig.call(this, sql);
    });
    try {
      const parsed = await new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
      expect(parsed.docs.map((doc) => doc.text)).toEqual(['User: NEW answer']);
    } finally {
      spy.mockRestore();
      for (const writer of writers) writer.close();
    }
  });

  it('applies the shared rule to a stored document', () => {
    const src = new CursorSource(tempDir('cursor-restrict-'));
    const message = { kind: 'message' as const, source: 's', locator: 'chat-1#u1', ts: 1, text: 'User: hello' };
    expect(src.restrictStored(message, FOLDER, [FOLDER], {})).toEqual(message);
    const action = {
      kind: 'action' as const,
      source: 's',
      locator: 'chat-1#a1',
      ts: 1,
      text: 'Read\nfile: D:\\other\\notes.txt\n→ secret body',
    };
    const kept = src.restrictStored(action, FOLDER, [FOLDER], {});
    expect(kept?.text).toContain('[outside this project: not indexed]');
    expect(kept?.text).not.toContain('secret body');
  });
});

async function cursorPrompt(text: string): Promise<ParsedSession> {
  const userDir = tempDir('cur-wrap-');
  const home = writeCursorHome(userDir, {
    headers: [{ composerId: ID, workspaceId: 'w' }],
    data: [
      composer(ID, {
        fullConversationHeadersOnly: [
          { bubbleId: 'u1', type: 1 },
          { bubbleId: 'a1', type: 2 },
        ],
      }),
    ],
    extraKv: [bubble(ID, 'u1', { text, createdAt: T1 }), bubble(ID, 'a1', { text: 'Noted.', createdAt: T2 })],
    workspaces: [{ id: 'w', json: { folder: FOLDER_URI } }],
  });
  return new CursorSource(userDir).parse(session(home.dbPath, ID), [FOLDER]);
}

function session(dbPath: string, id: string, mtimeMs = 0): SessionFile {
  return { path: join(dbPath, id), sessionId: id, size: 0, mtimeMs, inProjectDir: true };
}

function composer(id: string, body: Record<string, unknown>): CursorData {
  return { composerId: id, raw: JSON.stringify(body) };
}

function bubble(id: string, bubbleId: string, body: Record<string, unknown>): { key: string; value: string } {
  return { key: `bubbleId:${id}:${bubbleId}`, value: JSON.stringify({ _v: 3, ...body }) };
}
