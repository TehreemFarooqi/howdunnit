import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { isInside } from '../../../../../src/main/brain/index/paths';
import { CursorSource } from '../../../../../src/main/brain/index/sources/cursor';
import type { SessionFile } from '../../../../../src/main/brain/index/sources/types';
import { writeCursorHome } from '../../../../helpers/cursor-db';
import { tempDir } from '../../../../helpers/temp';

const PROJ = 'C:\\proj';
const PROJ_URI = 'file:///c%3A/proj';

function ids(files: SessionFile[]): string[] {
  return files.map((f) => f.sessionId).sort();
}

function file(files: SessionFile[], id: string): SessionFile {
  const found = files.find((f) => f.sessionId === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
}

describe('CursorSource.discover', () => {
  it('maps composerHeaders workspaceId through workspace.json and keeps only that project', async () => {
    const user = tempDir('cursor-headers-');
    const home = writeCursorHome(user, {
      headers: [
        {
          composerId: 'proj-chat',
          workspaceId: 'w-proj',
          lastUpdatedAt: 10,
          value: JSON.stringify({ fullConversationHeadersOnly: [{}, {}, {}] }),
        },
        { composerId: 'nested-chat', workspaceId: 'w-nested', lastUpdatedAt: 11 },
        { composerId: 'other-chat', workspaceId: 'w-other', lastUpdatedAt: 12 },
      ],
      workspaces: [
        { id: 'w-proj', json: { folder: PROJ_URI } },
        { id: 'w-nested', json: { folder: 'file:///c%3A/proj/pkg' } },
        { id: 'w-other', json: { folder: 'file:///c%3A/other' } },
      ],
    });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(ids(found.files)).toEqual(['nested-chat', 'proj-chat']);
    expect(found.unreadable).toEqual([]);
    const proj = file(found.files, 'proj-chat');
    expect(proj).toMatchObject({
      sessionId: 'proj-chat',
      path: join(home.dbPath, 'proj-chat'),
      inProjectDir: true,
      size: 0,
    });
    expect(file(found.files, 'nested-chat').inProjectDir).toBe(false);
  });

  it('does not return a sibling of the root in either direction', async () => {
    const user = tempDir('cursor-sibling-');
    writeCursorHome(user, {
      headers: [
        { composerId: 'proj-chat', workspaceId: 'w-proj' },
        { composerId: 'proj2-chat', workspaceId: 'w-proj2' },
      ],
      workspaces: [
        { id: 'w-proj', json: { folder: PROJ_URI } },
        { id: 'w-proj2', json: { folder: 'file:///c%3A/proj2' } },
      ],
    });
    const src = new CursorSource(user);
    expect(ids(await src.discover(['C:\\proj2']).then((r) => r.files))).toEqual(['proj2-chat']);
    expect(ids(await src.discover([PROJ]).then((r) => r.files))).toEqual(['proj-chat']);
  });

  it('maps composerData workspaceIdentifier.id through workspace.json', async () => {
    const user = tempDir('cursor-by-id-');
    const home = writeCursorHome(user, {
      headersTable: false,
      data: [
        { composerId: 'by-id', workspaceId: 'w-proj', headers: 3 },
        { composerId: 'by-id-other', workspaceId: 'w-other', headers: 1 },
      ],
      workspaces: [
        { id: 'w-proj', json: { folder: PROJ_URI } },
        { id: 'w-other', json: { folder: 'file:///c%3A/other' } },
      ],
    });
    const src = new CursorSource(user);
    expect(await src.readProblem()).toBeUndefined();
    const found = await src.discover([PROJ]);
    expect(ids(found.files)).toEqual(['by-id']);
    expect(file(found.files, 'by-id')).toMatchObject({
      path: join(home.dbPath, 'by-id'),
      inProjectDir: true,
      size: 3,
    });
  });

  it('maps composerData workspaceIdentifier.uri.fsPath with a lower-case drive letter', async () => {
    const user = tempDir('cursor-fs-');
    const home = writeCursorHome(user, {
      headersTable: false,
      data: [
        { composerId: 'by-path', fsPath: 'c:\\proj', headers: 4 },
        { composerId: 'by-path-other', fsPath: 'c:\\other', headers: 1 },
      ],
    });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(ids(found.files)).toEqual(['by-path']);
    expect(file(found.files, 'by-path')).toMatchObject({
      path: join(home.dbPath, 'by-path'),
      inProjectDir: true,
      size: 4,
    });
  });

  it('returns a chat found by more than one mapping once', async () => {
    const user = tempDir('cursor-once-');
    const home = writeCursorHome(user, {
      headers: [{ composerId: 'same', workspaceId: 'w', lastUpdatedAt: 9 }],
      data: [{ composerId: 'same', workspaceId: 'w', fsPath: 'c:\\proj', headers: 6, lastUpdatedAt: 8 }],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(found.files).toHaveLength(1);
    expect(file(found.files, 'same')).toMatchObject({ path: join(home.dbPath, 'same'), size: 6 });
  });

  it('drops a chat with no folder', async () => {
    const user = tempDir('cursor-nofolder-');
    writeCursorHome(user, {
      headers: [
        { composerId: 'kept', workspaceId: 'w-proj' },
        { composerId: 'empty-window', workspaceId: 'empty' },
        { composerId: 'numeric', workspaceId: 1775744516184 },
        { composerId: 'unknown', workspaceId: 'missing' },
        { composerId: 'climbs', workspaceId: '..' },
      ],
      data: [{ composerId: 'no-info', createdAt: 1 }],
      workspaces: [
        { id: 'w-proj', json: { folder: PROJ_URI } },
        { id: 'empty', json: {} },
        { id: '1775744516184', json: { folder: PROJ_URI } },
      ],
    });
    writeFileSync(join(user, 'workspace.json'), JSON.stringify({ folder: PROJ_URI }));
    const found = await new CursorSource(user).discover([PROJ]);
    expect(ids(found.files)).toEqual(['kept']);
    expect(found.unreadable).toEqual([]);
  });

  it('does not treat a bare drive as a project folder', async () => {
    const user = tempDir('cursor-bare-drive-');
    writeCursorHome(user, {
      headers: [{ composerId: 'bare', workspaceId: 'w' }],
      workspaces: [{ id: 'w', json: { folder: 'file:///c%3A' } }],
    });
    const found = await new CursorSource(user).discover(['c:']);
    expect(ids(found.files)).toEqual([]);
  });

  it('does not treat a query or a fragment as part of the folder', async () => {
    const user = tempDir('cursor-uri-extra-');
    writeCursorHome(user, {
      headers: [
        { composerId: 'query-only', workspaceId: 'qo' },
        { composerId: 'query-slash', workspaceId: 'qs' },
        { composerId: 'fragment-only', workspaceId: 'fo' },
        { composerId: 'fragment-slash', workspaceId: 'fs' },
      ],
      workspaces: [
        { id: 'qo', json: { folder: 'file:///c%3A/proj?windowId=1' } },
        { id: 'qs', json: { folder: 'file:///c%3A/proj/?windowId=1' } },
        { id: 'fo', json: { folder: 'file:///c%3A/proj#section' } },
        { id: 'fs', json: { folder: 'file:///c%3A/proj/#section' } },
      ],
    });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(ids(found.files)).toEqual([]);
  });

  it('keeps a folder whose name contains a hash that was percent-encoded', async () => {
    const user = tempDir('cursor-hash-name-');
    writeCursorHome(user, {
      headers: [{ composerId: 'sharp', workspaceId: 'w' }],
      workspaces: [{ id: 'w', json: { folder: 'file:///c%3A/C%23' } }],
    });
    const found = await new CursorSource(user).discover(['c:\\C#']);
    expect(ids(found.files)).toEqual(['sharp']);
  });

  it('does not accept a file URI with an authority', async () => {
    const user = tempDir('cursor-authority-');
    writeCursorHome(user, {
      headers: [{ composerId: 'auth', workspaceId: 'w' }],
      workspaces: [{ id: 'w', json: { folder: 'file://c%3A/proj' } }],
    });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(ids(found.files)).toEqual([]);
  });

  it('skips a multi-root workspace and a vscode-remote folder without calling them unreadable', async () => {
    const user = tempDir('cursor-skip-');
    writeCursorHome(user, {
      headers: [
        { composerId: 'kept', workspaceId: 'w-proj' },
        { composerId: 'multi', workspaceId: 'w-multi' },
        { composerId: 'remote', workspaceId: 'w-remote' },
      ],
      workspaces: [
        { id: 'w-proj', json: { folder: PROJ_URI } },
        { id: 'w-multi', json: { workspace: 'file:///c%3A/proj/app.code-workspace' } },
        { id: 'w-remote', json: { folder: 'vscode-remote://ssh-remote%2Bhost/home/proj' } },
      ],
    });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(ids(found.files)).toEqual(['kept']);
    expect(found.unreadable).toEqual([]);
  });

  it('reads the index again when the first immutable read throws and the file has changed', async () => {
    const user = tempDir('cursor-retry-index-');
    writeCursorHome(user, {
      headers: [{ composerId: 'kept', workspaceId: 'w', lastUpdatedAt: 3 }],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const dbPath = join(user, 'globalStorage', 'state.vscdb');
    let scans = 0;
    const orig = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (String(sql).includes("key >= 'composerData:'") && String(sql).includes('json_extract')) {
        scans += 1;
        if (scans === 1) {
          utimesSync(dbPath, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
          throw new Error('bad page');
        }
      }
      return orig.call(this, sql);
    });
    try {
      const found = await new CursorSource(user).discover([PROJ]);
      expect(ids(found.files)).toEqual(['kept']);
      expect(await new CursorSource(user).readProblem()).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('uses table lastUpdatedAt, then composerData lastUpdatedAt, then createdAt', async () => {
    const user = tempDir('cursor-mtime-');
    writeCursorHome(user, {
      headers: [
        { composerId: 'table-last', workspaceId: 'w', lastUpdatedAt: 500, createdAt: 1 },
        { composerId: 'data-last', workspaceId: 'w', createdAt: 10 },
        { composerId: 'table-created', workspaceId: 'w', createdAt: 30 },
        { composerId: 'strs', workspaceId: 'w', lastUpdatedAt: '123', createdAt: 77 },
        { composerId: 'none', workspaceId: 'w' },
      ],
      data: [
        { composerId: 'table-last', lastUpdatedAt: 100, createdAt: 1 },
        { composerId: 'data-last', lastUpdatedAt: 20, createdAt: 2 },
        { composerId: 'table-created', createdAt: 5 },
        { composerId: 'data-created', fsPath: 'c:\\proj', createdAt: 40 },
        {
          composerId: 'bad-stamp',
          fsPath: 'c:\\proj',
          lastUpdatedAt: 'nope' as unknown as number,
          createdAt: 'also' as unknown as number,
        },
      ],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(file(found.files, 'table-last').mtimeMs).toBe(500);
    expect(file(found.files, 'data-last').mtimeMs).toBe(20);
    expect(file(found.files, 'table-created').mtimeMs).toBe(30);
    expect(file(found.files, 'data-created').mtimeMs).toBe(40);
    expect(file(found.files, 'strs').mtimeMs).toBe(77);
    expect(file(found.files, 'none').mtimeMs).toBe(0);
    expect(file(found.files, 'bad-stamp').mtimeMs).toBe(0);
  });

  it('uses the newer of the header and composerData stamps', async () => {
    const user = tempDir('cursor-mtime-max-');
    writeCursorHome(user, {
      headers: [{ composerId: 'newer-data', workspaceId: 'w', lastUpdatedAt: 100 }],
      data: [{ composerId: 'newer-data', workspaceId: 'w', lastUpdatedAt: 900 }],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(file(found.files, 'newer-data').mtimeMs).toBe(900);
  });

  it('does not throw when a header timestamp is a 64-bit integer outside JS safe range', async () => {
    const user = tempDir('cursor-wide-header-');
    const home = writeCursorHome(user, {
      headers: [],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const db = new DatabaseSync(home.dbPath);
    try {
      db.prepare(
        'INSERT INTO composerHeaders (composerId, workspaceId, createdAt, lastUpdatedAt) VALUES (?, ?, ?, ?)',
      ).run('wide', 'w', 42, 1_700_000_000_000_000_000n);
    } finally {
      db.close();
    }
    const found = await new CursorSource(user).discover([PROJ]);
    expect(ids(found.files)).toEqual(['wide']);
    expect(file(found.files, 'wide').mtimeMs).toBe(42);
  });

  it('names the history folder after the project path', async () => {
    const user = tempDir('cursor-folder-name-');
    writeCursorHome(user, {
      headers: [{ composerId: 'kept', workspaceId: 'w' }],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(file(found.files, 'kept').folderName).toBe('c--proj');
  });

  it('does not discover a composer id that contains a hash', async () => {
    const user = tempDir('cursor-hash-id-');
    writeCursorHome(user, {
      headers: [
        { composerId: 'kept', workspaceId: 'w' },
        { composerId: 'bad#id', workspaceId: 'w' },
      ],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(ids(found.files)).toEqual(['kept']);
  });

  it('searches the composerData key range and does not load other prefixes', async () => {
    const user = tempDir('cursor-scan-');
    const home = writeCursorHome(user, {
      headers: [{ composerId: 'proj-chat', workspaceId: 'w', value: 'x'.repeat(50_000) }],
      data: [{ composerId: 'proj-chat', workspaceId: 'w', headers: 1 }],
      extraKv: [
        { key: 'agentKv:pad', value: 'x'.repeat(100_000) },
        { key: 'bubbleId:proj-chat:b', value: 'message text' },
        { key: 'checkpointId:proj-chat:c', value: 'diff' },
      ],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
    const exec = vi.spyOn(DatabaseSync.prototype, 'exec');
    try {
      const found = await new CursorSource(user).discover([PROJ]);
      expect(ids(found.files)).toEqual(['proj-chat']);
      const queries = [...prepare.mock.calls, ...exec.mock.calls].map((call) => String(call[0]));
      expect(queries.join('\n')).not.toMatch(/agentKv|bubbleId|checkpointId/);
      const kv = queries.filter((q) => q.includes('cursorDiskKV') && !/explain/i.test(q));
      expect(kv.length).toBeGreaterThan(0);
      expect(kv.some((q) => q.includes('json_extract') && q.includes('json_valid'))).toBe(true);
      const explain = new DatabaseSync(home.dbPath, { readOnly: true });
      try {
        for (const sql of kv) {
          const detail = explain
            .prepare(`EXPLAIN QUERY PLAN ${sql}`)
            .all()
            .map((row) => String(row.detail))
            .join(' ');
          // AND keeps one index search. OR is a multi-index read of every key, and no WHERE is a scan.
          expect(detail).toContain('key>? AND key<?');
          expect(detail).not.toMatch(/SCAN/);
        }
      } finally {
        explain.close();
      }
    } finally {
      prepare.mockRestore();
      exec.mockRestore();
    }
  });

  it('lists a workspace folder it cannot read and still returns the others', async () => {
    const user = tempDir('cursor-unreadable-');
    const home = writeCursorHome(user, {
      headers: [
        { composerId: 'good', workspaceId: 'good' },
        { composerId: 'hidden', workspaceId: 'bad' },
      ],
      workspaces: [{ id: 'good', json: { folder: PROJ_URI } }],
    });
    mkdirSync(join(user, 'workspaceStorage', 'bad', 'workspace.json'), { recursive: true });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(ids(found.files)).toEqual(['good']);
    const badDir = join(user, 'workspaceStorage', 'bad');
    const stored = join(home.dbPath, 'hidden');
    expect(found.unreadable).toContain(badDir);
    expect(found.unreadable).toContain(home.dbPath);
    // sync holds a stored session when its path is inside an unreadable directory. The workspace folder is not.
    expect(isInside(stored, badDir)).toBe(false);
    expect(found.unreadable.some((dir) => isInside(stored, dir))).toBe(true);
  });

  it('skips a composerData value that is not JSON and still returns the rest', async () => {
    const user = tempDir('cursor-badjson-');
    writeCursorHome(user, {
      headersTable: false,
      data: [
        { composerId: 'broken', raw: 'not-json' },
        { composerId: 'kept', fsPath: 'c:\\proj', headers: 1 },
      ],
    });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(ids(found.files)).toEqual(['kept']);
  });

  it('keeps the table folder when composerData names a different fsPath', async () => {
    const user = tempDir('cursor-conflict-');
    writeCursorHome(user, {
      headers: [
        { composerId: 'from-table', workspaceId: 'w-other' },
        { composerId: 'from-path', workspaceId: 'empty' },
      ],
      data: [
        { composerId: 'from-table', fsPath: 'c:\\proj' },
        { composerId: 'from-path', fsPath: 'c:\\proj' },
      ],
      workspaces: [
        { id: 'w-other', json: { folder: 'file:///c%3A/other' } },
        { id: 'empty', json: {} },
      ],
    });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(ids(found.files)).toEqual(['from-path']);
  });

  it('drops a slash in a composer id, a bad drive, a bad escape, and a non-windows fsPath', async () => {
    const user = tempDir('cursor-shape-');
    writeCursorHome(user, {
      headers: [
        { composerId: 'kept', workspaceId: 'w' },
        { composerId: 'a/b', workspaceId: 'w' },
        { composerId: 'bad-escape', workspaceId: 'bad-esc' },
        { composerId: 'no-drive', workspaceId: 'no-drive' },
      ],
      data: [
        { composerId: 'kept', headers: 1 },
        { composerId: 'plain-path', fsPath: 'proj' },
        { composerId: 'drive-path', fsPath: 'c:\\proj', headers: 1 },
      ],
      workspaces: [
        { id: 'w', json: { folder: PROJ_URI } },
        { id: 'bad-esc', json: { folder: 'file:///C:/proj%ZZ' } },
        { id: 'no-drive', json: { folder: 'file:///proj' } },
      ],
    });
    const found = await new CursorSource(user).discover([PROJ]);
    expect(ids(found.files)).toEqual(['drive-path', 'kept']);
    expect(ids(await new CursorSource(user).discover(['C:\\proj%ZZ']).then((r) => r.files))).toEqual([]);
    expect(ids(await new CursorSource(user).discover(['proj']).then((r) => r.files))).toEqual([]);
  });

  it('agrees when a data page in the middle of the database is corrupt', async () => {
    const user = tempDir('cursor-pages-');
    const data = Array.from({ length: 400 }, (_, i) => ({
      composerId: `c${i}`,
      raw: JSON.stringify({ workspaceIdentifier: { uri: { fsPath: 'c:\\proj' } }, pad: 'p'.repeat(32) }),
    }));
    const home = writeCursorHome(user, {
      headers: [{ composerId: 'h1', workspaceId: 'w' }],
      data,
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const size = statSync(home.dbPath).size;
    const fd = openSync(home.dbPath, 'r+');
    // One page in the middle, not the header. A zero page is not a btree page, so the read fails at once.
    const at = Math.max(4096, Math.floor(size / 2 / 4096) * 4096);
    writeSync(fd, Buffer.alloc(4096), 0, 4096, at);
    closeSync(fd);
    const src = new CursorSource(user);
    const problem = await src.readProblem();
    expect(problem).toEqual(expect.any(String));
    expect(problem).not.toContain(home.dbPath);
    const found = await src.discover([PROJ]);
    expect(found.files).toEqual([]);
    expect(found.unreadable).toEqual([home.dbPath]);
    expect(isInside(join(home.dbPath, 'c0'), home.dbPath)).toBe(true);
  });

  it('leaves the database and its wal unchanged while a writer is connected', async () => {
    const user = tempDir('cursor-wal-live-');
    const home = writeCursorHome(user, {
      headers: [{ composerId: 'wal-chat', workspaceId: 'w', lastUpdatedAt: 2 }],
      data: [
        {
          composerId: 'wal-chat',
          raw: JSON.stringify({
            fullConversationHeadersOnly: [{ bubbleId: 'u1', type: 1 }],
            workspaceIdentifier: { id: 'w' },
          }),
        },
      ],
      extraKv: [
        {
          key: 'bubbleId:wal-chat:u1',
          value: JSON.stringify({ _v: 3, type: 1, text: 'already stored', createdAt: '2026-09-15T10:00:00.000Z' }),
        },
      ],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const writer = new DatabaseSync(home.dbPath);
    writer.exec('PRAGMA journal_mode=WAL');
    writer.exec('PRAGMA wal_autocheckpoint=0');
    writer.exec('BEGIN');
    writer
      .prepare('INSERT INTO composerHeaders (composerId, workspaceId, createdAt, lastUpdatedAt) VALUES (?, ?, ?, ?)')
      .run('extra', 'w', 3, 4);
    writer.exec('COMMIT');
    const stamp = (path: string): { size: number; mtimeMs: number } => ({
      size: statSync(path).size,
      mtimeMs: statSync(path).mtimeMs,
    });
    const before = { db: stamp(home.dbPath), wal: stamp(`${home.dbPath}-wal`) };
    const seen = new WeakSet<object>();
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
      return orig.call(this, sql);
    });
    try {
      const src = new CursorSource(user);
      const found = await src.discover([PROJ]);
      const chat = found.files.find((f) => f.sessionId === 'wal-chat');
      expect(chat).toBeDefined();
      await src.parse(chat!, [PROJ]);
      const after = { db: stamp(home.dbPath), wal: stamp(`${home.dbPath}-wal`) };
      expect(after).toEqual(before);
    } finally {
      spy.mockRestore();
      writer.close();
    }
  });

  it('refuses a write on a live wal database', async () => {
    const user = tempDir('cursor-wal-ro-');
    const home = writeCursorHome(user, {
      headers: [],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const writer = new DatabaseSync(home.dbPath);
    writer.exec('PRAGMA journal_mode=WAL');
    writer.exec('PRAGMA wal_autocheckpoint=0');
    writer.exec('BEGIN');
    writer
      .prepare('INSERT INTO composerHeaders (composerId, workspaceId, createdAt, lastUpdatedAt) VALUES (?, ?, ?, ?)')
      .run('wal-chat', 'w', 1, 2);
    writer.exec('COMMIT');
    expect(existsSync(`${home.dbPath}-wal`)).toBe(true);
    const seen = new WeakSet<object>();
    let handles = 0;
    const orig = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (!seen.has(this)) {
        seen.add(this);
        handles += 1;
        let writeError: unknown;
        try {
          this.exec('CREATE TABLE write_probe (id)');
        } catch (err) {
          writeError = err;
        }
        expect((writeError as { errcode?: number } | undefined)?.errcode).toBe(8);
      }
      return orig.call(this, sql);
    });
    try {
      expect(ids(await new CursorSource(user).discover([PROJ]).then((r) => r.files))).toEqual(['wal-chat']);
      expect(handles).toBeGreaterThanOrEqual(1);
    } finally {
      spy.mockRestore();
      writer.close();
    }
  });

  it('rereads with a normal read-only open when a wal appears during the immutable read', async () => {
    const user = tempDir('cursor-race-');
    const home = writeCursorHome(user, {
      headers: [{ composerId: 'kept', workspaceId: 'w' }],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    expect(existsSync(`${home.dbPath}-wal`)).toBe(false);
    const seen = new WeakSet<object>();
    let handles = 0;
    const writers: DatabaseSync[] = [];
    let injected = false;
    let injecting = false;
    const orig = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (!injecting && !seen.has(this)) {
        seen.add(this);
        handles += 1;
        let writeError: unknown;
        try {
          this.exec('CREATE TABLE write_probe (id)');
        } catch (err) {
          writeError = err;
        }
        expect((writeError as { errcode?: number } | undefined)?.errcode).toBe(8);
      }
      if (!injecting && !injected && String(sql).includes('composerHeaders')) {
        injected = true;
        injecting = true;
        try {
          const writer = new DatabaseSync(home.dbPath);
          writer.exec('PRAGMA journal_mode=WAL');
          writer.exec('PRAGMA wal_autocheckpoint=0');
          writer.exec('BEGIN');
          writer
            .prepare(
              'INSERT INTO composerHeaders (composerId, workspaceId, createdAt, lastUpdatedAt) VALUES (?, ?, ?, ?)',
            )
            .run('during', 'w', 1, 3);
          writer.exec('COMMIT');
          writers.push(writer);
        } finally {
          injecting = false;
        }
      }
      return orig.call(this, sql);
    });
    try {
      const found = await new CursorSource(user).discover([PROJ]);
      expect(ids(found.files)).toEqual(['during', 'kept']);
      expect(found.unreadable).toEqual([]);
      expect(handles).toBeGreaterThanOrEqual(2);
    } finally {
      spy.mockRestore();
      for (const writer of writers) writer.close();
    }
  });

  it('waits out a brief exclusive lock held by another process via busy timeout', async () => {
    const user = tempDir('cursor-busy-child-');
    const home = writeCursorHome(user, {
      headers: [{ composerId: 'before', workspaceId: 'w', lastUpdatedAt: 1 }],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const script = [
      "const { DatabaseSync } = require('node:sqlite');",
      'const db = new DatabaseSync(process.argv[1]);',
      "db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA locking_mode=EXCLUSIVE;');",
      // An initial committed WAL write ensures state.vscdb-wal exists on disk before discover() runs.
      "db.exec(\"BEGIN EXCLUSIVE; INSERT INTO composerHeaders (composerId, workspaceId, createdAt, lastUpdatedAt) VALUES ('warm', 'w', 1, 1); COMMIT;\");",
      "db.exec('BEGIN EXCLUSIVE');",
      "db.exec(\"INSERT INTO composerHeaders (composerId, workspaceId, createdAt, lastUpdatedAt) VALUES ('after-lock', 'w', 1, 2);\");",
      "process.stdout.write('locked\\n');",
      "setTimeout(() => { db.exec('COMMIT'); db.close(); }, 350);",
    ].join(' ');
    const child = spawn(process.execPath, ['-e', script, home.dbPath], {
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    await new Promise<void>((resolveReady, rejectReady) => {
      let out = '';
      child.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString();
        if (out.includes('locked')) resolveReady();
      });
      child.once('error', rejectReady);
      child.once('exit', (code) => {
        if (!out.includes('locked')) rejectReady(new Error(`lock holder exited (${code}): ${stderr}`));
      });
    });
    const exited = new Promise<number | null>((resolveExit) => {
      child.once('exit', (code) => resolveExit(code));
    });
    try {
      expect(existsSync(`${home.dbPath}-wal`)).toBe(true);
      const found = await new CursorSource(user).discover([PROJ]);
      expect(ids(found.files)).toEqual(['after-lock', 'before', 'warm']);
      expect(found.unreadable).toEqual([]);
    } finally {
      expect(await exited).toBe(0);
    }
  });

  it('lists the database when the reread after a wal appears cannot finish', async () => {
    const user = tempDir('cursor-race-fail-');
    const home = writeCursorHome(user, {
      headers: [{ composerId: 'kept', workspaceId: 'w' }],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const writers: DatabaseSync[] = [];
    let injected = false;
    let injecting = false;
    const orig = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (!injecting && !injected && String(sql).includes('composerHeaders')) {
        injected = true;
        injecting = true;
        try {
          const writer = new DatabaseSync(home.dbPath);
          writer.exec('PRAGMA journal_mode=WAL');
          writer.exec('PRAGMA locking_mode=EXCLUSIVE');
          writer.exec('BEGIN EXCLUSIVE');
          writers.push(writer);
        } finally {
          injecting = false;
        }
      }
      return orig.call(this, sql);
    });
    try {
      const src = new CursorSource(user);
      const found = await src.discover([PROJ]);
      expect(found.files).toEqual([]);
      expect(found.unreadable).toEqual([home.dbPath]);
      const problem = await src.readProblem();
      expect(problem).toEqual(expect.any(String));
      expect(problem).not.toContain(home.dbPath);
    } finally {
      spy.mockRestore();
      for (const writer of writers) {
        try {
          writer.exec('ROLLBACK');
        } catch {
          // the lock is already ending
        }
        writer.close();
      }
    }
  });

  it('refuses a write on every database it opens', async () => {
    const user = tempDir('cursor-readonly-');
    writeCursorHome(user, {
      headers: [{ composerId: 'proj-chat', workspaceId: 'w' }],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const seen = new WeakSet<object>();
    let handles = 0;
    const orig = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (!seen.has(this)) {
        seen.add(this);
        handles += 1;
        let writeError: unknown;
        try {
          this.exec('CREATE TABLE write_probe (id)');
        } catch (err) {
          writeError = err;
        }
        expect((writeError as { errcode?: number } | undefined)?.errcode).toBe(8);
      }
      return orig.call(this, sql);
    });
    try {
      expect(ids(await new CursorSource(user).discover([PROJ]).then((r) => r.files))).toEqual(['proj-chat']);
      expect(handles).toBeGreaterThanOrEqual(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('does not create wal files when none exist, and reads a wal that does', async () => {
    const quiet = tempDir('cursor-nowal-');
    const quietHome = writeCursorHome(quiet, {
      headers: [{ composerId: 'kept', workspaceId: 'w' }],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const mode = new DatabaseSync(quietHome.dbPath);
    mode.exec('PRAGMA journal_mode=WAL');
    mode.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    mode.close();
    expect(existsSync(`${quietHome.dbPath}-wal`)).toBe(false);
    const quietFound = await new CursorSource(quiet).discover([PROJ]);
    expect(ids(quietFound.files)).toEqual(['kept']);
    expect(existsSync(`${quietHome.dbPath}-wal`)).toBe(false);
    expect(existsSync(`${quietHome.dbPath}-shm`)).toBe(false);

    const live = tempDir('cursor-wal-');
    const liveHome = writeCursorHome(live, { headers: [], workspaces: [{ id: 'w', json: { folder: PROJ_URI } }] });
    const writer = new DatabaseSync(liveHome.dbPath);
    writer.exec('PRAGMA journal_mode=WAL');
    writer.exec('PRAGMA wal_autocheckpoint=0');
    writer
      .prepare('INSERT INTO composerHeaders (composerId, workspaceId, createdAt, lastUpdatedAt) VALUES (?, ?, ?, ?)')
      .run('wal-chat', 'w', 1, 2);
    expect(existsSync(`${liveHome.dbPath}-wal`)).toBe(true);
    try {
      expect(ids(await new CursorSource(live).discover([PROJ]).then((r) => r.files))).toEqual(['wal-chat']);
    } finally {
      writer.close();
    }
  });

  it('does not change the database bytes or mtime', async () => {
    const user = tempDir('cursor-ro-');
    const home = writeCursorHome(user, {
      headers: [{ composerId: 'proj-chat', workspaceId: 'w', lastUpdatedAt: 3 }],
      data: [{ composerId: 'proj-chat', workspaceId: 'w', headers: 1 }],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const before = readFileSync(home.dbPath);
    const mtime = statSync(home.dbPath).mtimeMs;
    const src = new CursorSource(user);
    await src.readProblem();
    await src.discover([PROJ]);
    expect(readFileSync(home.dbPath).equals(before)).toBe(true);
    expect(statSync(home.dbPath).mtimeMs).toBe(mtime);
    expect(existsSync(`${home.dbPath}-wal`)).toBe(false);
    expect(existsSync(`${home.dbPath}-shm`)).toBe(false);
  });
});

describe('CursorSource.readProblem', () => {
  it('is undefined when the Cursor folder is missing, and discover is empty', async () => {
    const src = new CursorSource(join(tempDir('cursor-miss-'), 'absent'));
    expect(await src.readProblem()).toBeUndefined();
    expect(await src.discover([PROJ])).toEqual({ files: [], unreadable: [] });
  });

  it('is undefined when the database file is missing, and does not create it', async () => {
    const user = tempDir('cursor-nodb-');
    const src = new CursorSource(user);
    expect(await src.readProblem()).toBeUndefined();
    expect(existsSync(join(user, 'globalStorage', 'state.vscdb'))).toBe(false);
    expect(await src.discover([PROJ])).toEqual({ files: [], unreadable: [] });
  });

  it('is undefined when the database path is through a file, and discover is empty', async () => {
    const user = tempDir('cursor-enotdir-');
    writeFileSync(join(user, 'globalStorage'), 'not-a-directory');
    const src = new CursorSource(user);
    expect(await src.readProblem()).toBeUndefined();
    expect(await src.discover([PROJ])).toEqual({ files: [], unreadable: [] });
  });

  it('names a corrupt database without a path beyond the folder, and does not throw', async () => {
    const user = tempDir('cursor-corrupt-');
    const dbPath = join(user, 'globalStorage', 'state.vscdb');
    mkdirSync(join(user, 'globalStorage'), { recursive: true });
    writeFileSync(dbPath, 'not a database');
    const src = new CursorSource(user);
    const problem = await src.readProblem();
    expect(problem).toEqual(expect.any(String));
    expect(problem).not.toBe('');
    expect(problem).not.toContain(dbPath);
    expect(problem).not.toContain('state.vscdb');
    await expect(src.discover([PROJ])).resolves.toEqual({ files: [], unreadable: [dbPath] });
  });

  it('names a locked database without a path beyond the folder, and does not throw', async () => {
    const user = tempDir('cursor-lock-');
    const dbPath = join(user, 'globalStorage', 'state.vscdb');
    mkdirSync(join(user, 'globalStorage'), { recursive: true });
    const holder = new DatabaseSync(dbPath);
    // A -wal file selects the plain read-only open, which is the path that still sees a lock.
    holder.exec('PRAGMA journal_mode=WAL');
    holder.exec('PRAGMA locking_mode=EXCLUSIVE');
    holder.exec('CREATE TABLE composerHeaders (composerId TEXT, workspaceId, createdAt, lastUpdatedAt)');
    holder.exec('BEGIN EXCLUSIVE');
    try {
      const src = new CursorSource(user);
      const problem = await src.readProblem();
      expect(problem).toEqual(expect.any(String));
      expect(problem).not.toBe('');
      expect(problem).not.toContain(dbPath);
      expect(problem).not.toContain('state.vscdb');
      await expect(src.discover([PROJ])).resolves.toEqual({ files: [], unreadable: [dbPath] });
    } finally {
      holder.exec('ROLLBACK');
      holder.close();
    }
  });

  it('names a database with neither composerHeaders nor composerData rows', async () => {
    const user = tempDir('cursor-empty-schema-');
    const home = writeCursorHome(user, { headersTable: false, kvTable: false });
    const src = new CursorSource(user);
    const problem = await src.readProblem();
    expect(problem).toEqual(expect.any(String));
    expect(problem).not.toBe('');
    expect(problem).not.toContain('state.vscdb');
    await expect(src.discover([PROJ])).resolves.toEqual({ files: [], unreadable: [home.dbPath] });
  });

  it('is undefined when composerHeaders exists and is empty', async () => {
    const user = tempDir('cursor-empty-headers-');
    writeCursorHome(user, { headers: [], kvTable: false });
    const src = new CursorSource(user);
    expect(await src.readProblem()).toBeUndefined();
    expect(await src.discover([PROJ])).toEqual({ files: [], unreadable: [] });
  });

  it('returns a problem instead of rejecting when the database disappears right after the initial stat', async () => {
    const user = tempDir('cursor-vanish-after-stat-');
    const makeSource = (): { src: CursorSource; dbPath: string } => {
      const home = writeCursorHome(user, {
        headers: [{ composerId: 'kept', workspaceId: 'w' }],
        workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
      });
      let seenDb = 0;
      const droppingStat = (async (path, opts) => {
        const info = await stat(path, opts as never);
        if (String(path) === home.dbPath) {
          seenDb += 1;
          if (seenDb === 1) rmSync(home.dbPath);
        }
        return info;
      }) as typeof stat;
      return { src: new CursorSource(user, { stat: droppingStat }), dbPath: home.dbPath };
    };
    const first = makeSource();
    const problem = await first.src.readProblem();
    expect(problem).toEqual(expect.any(String));
    expect(problem).not.toBe('');
    expect(problem).not.toContain(first.dbPath);
    expect(problem).not.toContain('state.vscdb');

    const second = makeSource();
    await expect(second.src.discover([PROJ])).resolves.toEqual({ files: [], unreadable: [second.dbPath] });
  });

  it('names a database that has only agentKv rows and no composer index', async () => {
    const user = tempDir('cursor-agentkv-');
    const home = writeCursorHome(user, {
      headersTable: false,
      extraKv: [{ key: 'agentKv:pad', value: 'x'.repeat(1000) }],
    });
    const src = new CursorSource(user);
    const problem = await src.readProblem();
    expect(problem).toEqual(expect.any(String));
    expect(problem).not.toContain(home.dbPath);
    await expect(src.discover([PROJ])).resolves.toEqual({ files: [], unreadable: [home.dbPath] });
  });
});

describe('CursorSource surface', () => {
  it('owns a discovered chat and nothing outside the Cursor user folder', async () => {
    const user = tempDir('cursor-owns-');
    const home = writeCursorHome(user, {
      headers: [{ composerId: 'proj-chat', workspaceId: 'w' }],
      workspaces: [{ id: 'w', json: { folder: PROJ_URI } }],
    });
    const src = new CursorSource(user);
    const found = await src.discover([PROJ]);
    expect(src.owns(file(found.files, 'proj-chat').path)).toBe(true);
    expect(src.owns(home.dbPath)).toBe(true);
    expect(src.owns(join(tempDir('cursor-other-'), 'state.vscdb', 'proj-chat'))).toBe(false);
  });
});
