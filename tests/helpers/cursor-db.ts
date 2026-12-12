import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync as SqliteDatabase } from 'node:sqlite';
import { isInside } from '../../src/main/brain/index/paths';
import { CursorSource } from '../../src/main/brain/index/sources/cursor';
import type { HistorySource, ParsedSession, SessionFile } from '../../src/main/brain/index/sources/types';
import { tempDir } from './temp';

// Playwright cannot import node:sqlite statically. The built-in is taken from the process; the type stays type-only.
const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as {
  DatabaseSync: new (location: string, options?: { readOnly?: boolean }) => SqliteDatabase;
};

/** A row of the global `composerHeaders` table (Cursor 3.33). `value` is stored and must not be selected. */
export interface CursorHeader {
  composerId: string;
  workspaceId?: string | number | null;
  createdAt?: number | string | null;
  lastUpdatedAt?: number | string | null;
  value?: string | null;
}

/** A `composerData:<id>` row. `raw`, when set, is stored instead of the built JSON. */
export interface CursorData {
  composerId: string;
  workspaceId?: string;
  fsPath?: string;
  createdAt?: number | null;
  lastUpdatedAt?: number | null;
  /** Length of `fullConversationHeadersOnly`. */
  headers?: number;
  raw?: string;
}

export interface CursorWorkspace {
  id: string;
  /** Written as `workspace.json`. Omit the file by leaving this unset. */
  json?: unknown;
}

export interface CursorHome {
  userDir: string;
  dbPath: string;
}

/**
 * A temp project and a Cursor user folder for a sync test. On a drive-path host the project path is what Cursor
 * records. Elsewhere Cursor still records `c:\\project-A`, and the caller maps that folder onto `project` so
 * `resolve()` can name the project.
 */
export function cursorProject(prefix: string): {
  project: string;
  userDir: string;
  indexPath: string;
  cursorFolder: string;
  folderUri: string;
  samePath: boolean;
} {
  const base = tempDir(prefix);
  const project = join(base, 'project-A');
  mkdirSync(project, { recursive: true });
  const samePath = /^[A-Za-z]:\\/.test(project);
  const cursorFolder = samePath ? project : 'c:\\project-A';
  const folderUri = samePath ? `file:///${project.replace(/\\/g, '/').replace(':', '%3A')}` : 'file:///c%3A/project-A';
  return {
    project,
    userDir: join(base, 'cursor-user'),
    indexPath: join(base, 'index.db'),
    cursorFolder,
    folderUri,
    samePath,
  };
}

/**
 * The real Cursor source, aimed at `cursorProject()`. On a host whose temp folder is not a drive path, discovery
 * uses the drive-letter folder the fixture records, and a folder inside that root is reported as the temp project.
 * An empty working-folder list is left empty.
 */
export class CursorSyncSource implements HistorySource {
  readonly id = 'cursor';
  readonly real: CursorSource;
  parses = 0;
  beforeParse?: () => void;
  constructor(private readonly located: ReturnType<typeof cursorProject>) {
    this.real = new CursorSource(located.userDir);
  }
  discover = (roots: string[]) => this.real.discover(this.located.samePath ? roots : [this.located.cursorFolder]);
  parse = async (file: SessionFile, roots: string[], opts?: { sharedNames?: string[] }): Promise<ParsedSession> => {
    this.parses += 1;
    this.beforeParse?.();
    const parsed = await this.real.parse(file, this.located.samePath ? roots : [this.located.cursorFolder], opts);
    if (this.located.samePath || parsed.cwds.length === 0) return parsed;
    return {
      ...parsed,
      cwds: parsed.cwds.map((cwd) => (isInside(cwd, this.located.cursorFolder) ? this.located.project : cwd)),
    };
  };
  memoryDirs = async () => [];
  readProblem = () => this.real.readProblem();
  owns = (path: string) => this.real.owns(path);
  restrictStored = (
    ...args: Parameters<HistorySource['restrictStored']>
  ): ReturnType<HistorySource['restrictStored']> => this.real.restrictStored(...args);
}

/**
 * A tiny Cursor user directory: global `state.vscdb` plus `workspaceStorage/<id>/workspace.json`.
 * The caller passes a `tempDir()` folder. Nothing here is a real transcript.
 */
export function writeCursorHome(
  userDir: string,
  opts: {
    headers?: CursorHeader[];
    data?: CursorData[];
    extraKv?: { key: string; value: string }[];
    /** Default true. Set false when the install has no `composerHeaders` table. */
    headersTable?: boolean;
    /** Default true. Set false when the install has no `cursorDiskKV` table. */
    kvTable?: boolean;
    workspaces?: CursorWorkspace[];
  } = {},
): CursorHome {
  const dbPath = join(userDir, 'globalStorage', 'state.vscdb');
  mkdirSync(join(userDir, 'globalStorage'), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('BEGIN');
    if (opts.headersTable !== false) {
      db.exec('CREATE TABLE composerHeaders (composerId TEXT, workspaceId, createdAt, lastUpdatedAt, value)');
      const insert = db.prepare(
        'INSERT INTO composerHeaders (composerId, workspaceId, createdAt, lastUpdatedAt, value) VALUES (?, ?, ?, ?, ?)',
      );
      for (const row of opts.headers ?? []) {
        insert.run(
          row.composerId,
          row.workspaceId ?? null,
          row.createdAt ?? null,
          row.lastUpdatedAt ?? null,
          row.value ?? null,
        );
      }
    }
    if (opts.kvTable !== false) {
      // The real global table indexes `key`, so a range read is a search. Without it, SQLite scans every row.
      db.exec('CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
      const insert = db.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)');
      // Cursor stores these values as BLOBs. node:sqlite then returns a Uint8Array, which is what discovery has to decode.
      for (const row of opts.data ?? []) insert.run(`composerData:${row.composerId}`, Buffer.from(dataValue(row)));
      for (const row of opts.extraKv ?? []) insert.run(row.key, Buffer.from(row.value));
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  for (const ws of opts.workspaces ?? []) writeWorkspace(userDir, ws);
  return { userDir, dbPath };
}

function dataValue(row: CursorData): string {
  if (row.raw !== undefined) return row.raw;
  const body: Record<string, unknown> = {};
  if (row.workspaceId !== undefined || row.fsPath !== undefined) {
    const ident: Record<string, unknown> = {};
    if (row.workspaceId !== undefined) ident.id = row.workspaceId;
    if (row.fsPath !== undefined) ident.uri = { fsPath: row.fsPath };
    body.workspaceIdentifier = ident;
  }
  if (row.createdAt !== undefined) body.createdAt = row.createdAt;
  if (row.lastUpdatedAt !== undefined) body.lastUpdatedAt = row.lastUpdatedAt;
  if (row.headers !== undefined) {
    body.fullConversationHeadersOnly = Array.from({ length: row.headers }, () => ({ bubbleId: 'b', type: 1 }));
  }
  return JSON.stringify(body);
}

function writeWorkspace(userDir: string, ws: CursorWorkspace): void {
  const dir = join(userDir, 'workspaceStorage', ws.id);
  mkdirSync(dir, { recursive: true });
  if (ws.json !== undefined) writeFileSync(join(dir, 'workspace.json'), JSON.stringify(ws.json));
}
