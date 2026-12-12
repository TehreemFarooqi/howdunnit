import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { DocKind, NewDoc } from '../../types';
import { sessionTitleDoc } from '../doc-text';
import { encodeProjectPath, isInside, pathKey } from '../paths';
import { redactPatterns } from '../redact';
import { chunkText } from '../text';
import { restrictStoredDoc, stripNoise } from './claude-code';
import { ExchangeBuilder, feedPrompt, noDrops, stripNamedBlocks, unwrapNamedBlocks } from './exchanges';
import type { DiscoverResult, HistorySource, ParsedSession, SessionFile } from './types';

/** Blocks Cursor puts in a user bubble. Claude Code never passes these, so its prompts stay unchanged. */
const CURSOR_INJECTED = ['timestamp', 'system_notification'];
/** A tag Cursor wraps the real prompt in. The tags go; the text inside is the prompt. */
const CURSOR_UNWRAP = ['user_query'];

/**
 * Cursor keeps every project's chats in one global SQLite file and maps them to folders. Discovery reads the
 * `composerHeaders` table, the `composerData:` key range and each workspace's `workspace.json`. It never scans
 * `agentKv:`, `bubbleId:` or `checkpointId:`. Parsing one chat reads that chat's `composerData:<id>` row and its
 * `bubbleId:<id>:` range, then resolves the folder again with the same mapping.
 */
/** The stat call `CursorSource` makes when checking and opening the database. Only a test passes its own. */
export interface CursorFs {
  stat: typeof stat;
}

export class CursorSource implements HistorySource {
  readonly id = 'cursor';
  readonly userDir: string;
  private readonly fs: CursorFs;

  constructor(cursorUserDir?: string, fileSystem: CursorFs = { stat }) {
    this.fs = fileSystem;
    const base = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
    // Vitest sets HOWDUNNIT_CURSOR_DIR to an empty temp folder. A packaged app never reads it: the variable
    // is consulted only while Vitest is running, so it is not a user option.
    const isolated = process.env.VITEST ? process.env.HOWDUNNIT_CURSOR_DIR : undefined;
    this.userDir = cursorUserDir ?? isolated ?? join(base, 'Cursor', 'User');
  }

  /**
   * A missing folder or database means there is no history. A database that cannot be opened, is not Cursor's index,
   * or fails while its rows are read, is a problem. That last case is the same read `discover` does, so the two agree.
   */
  async readProblem(): Promise<string | undefined> {
    const loaded = await this.loadIndex();
    return loaded.problem;
  }

  async discover(roots: string[]): Promise<DiscoverResult> {
    const dbPath = this.dbPath();
    const loaded = await this.loadIndex();
    if (!loaded.chats) return loaded.problem ? { files: [], unreadable: [dbPath] } : { files: [], unreadable: [] };
    const unreadable: string[] = [];
    const cache: FolderCache = { found: new Map(), bad: new Set() };
    const files = await this.filesFor(loaded.chats, roots, unreadable, cache);
    // Session paths are `<state.vscdb>\<id>`. A workspace directory is not a parent of those paths, so sync's
    // isInside check only holds them when the database path itself is listed.
    if (unreadable.length > 0) markUnreadable(unreadable, dbPath);
    return { files, unreadable };
  }

  /** A stored session file belongs to this source when it sits under the Cursor user folder. */
  owns(path: string): boolean {
    return isInside(path, this.userDir);
  }

  /** Cursor has no memory folder. */
  async memoryDirs(_roots: string[]): Promise<string[]> {
    return [];
  }

  /**
   * One chat: message documents and exchanges, in header order, with the same prompt rules as Claude Code.
   * Tool calls are not read. A malformed bubble is skipped and counted; missing chat rows throw so sync keeps what it stored.
   */
  async parse(file: SessionFile, _roots: string[], _opts: { sharedNames?: string[] } = {}): Promise<ParsedSession> {
    // A colon or semicolon in an untrusted id would make the key range include another chat.
    if (!chatId(file.sessionId)) return emptySession(file, Object.create(null) as Record<string, number>);
    const dbPath = this.dbPath();
    // A database that disappeared after discovery must throw. An empty session would look like a chat with no
    // folder, and sync would delete the documents it already stored. The message names the user folder only.
    let before: FileStamp;
    try {
      before = await fileStamp(dbPath, this.fs.stat);
    } catch (err) {
      // eslint-disable-next-line preserve-caught-error -- cause is dropped so no raw database path travels on the error
      throw new Error(readFailure(this.userDir, err));
    }
    const readOnce = async (db: DatabaseSync): Promise<ParsedSession> => {
      try {
        return await this.readSession(db, file);
      } finally {
        db.close();
      }
    };
    let parsed: ParsedSession;
    try {
      parsed = await readOnce(await openReadOnly(dbPath, this.fs.stat));
    } catch (err) {
      if (before.wal || !(await stampChanged(before, dbPath, this.fs.stat))) {
        // eslint-disable-next-line preserve-caught-error -- cause is dropped so no raw database path travels on the error
        throw new Error(readFailure(this.userDir, err));
      }
      try {
        return await readOnce(openRetry(dbPath));
      } catch (again) {
        // eslint-disable-next-line preserve-caught-error -- cause is dropped so no raw database path travels on the error
        throw new Error(readFailure(this.userDir, again));
      }
    }
    // Same re-check as discovery: an immutable read misses a wal that appears while it runs.
    if (before.wal || !(await stampChanged(before, dbPath, this.fs.stat))) return parsed;
    try {
      return await readOnce(openRetry(dbPath));
    } catch (err) {
      // eslint-disable-next-line preserve-caught-error -- cause is dropped so no raw database path travels on the error
      throw new Error(readFailure(this.userDir, err));
    }
  }

  /** One chat from an already-open database. Missing rows or an unreadable workspace throw so stored history stays. */
  private async readSession(db: DatabaseSync, file: SessionFile): Promise<ParsedSession> {
    const parsed = emptySession(file, Object.create(null) as Record<string, number>);
    const folder = await this.folderForChat(db, file.sessionId);
    if (folder) parsed.cwds = [folder];
    if (!tableExists(db, 'cursorDiskKV')) throw new Error(readFailure(this.userDir));
    const composer = readComposer(db, file.sessionId);
    if (!composer.present) throw new Error(readFailure(this.userDir));
    if (composer.malformed) parsed.malformedLines++;
    const bubbles = readBubbles(db, file.sessionId);
    if (missingBubbleRows(composer.headers, bubbles)) throw new Error(readFailure(this.userDir));
    readChat(parsed, file, composer, bubbles);
    return parsed;
  }

  /** The folder for this composer id only: its header row, its composerData row, and that workspace file. */
  private async folderForChat(db: DatabaseSync, id: string): Promise<string | undefined> {
    const chat = readChatRow(db, id);
    const unreadable: string[] = [];
    const cache: FolderCache = { found: new Map(), bad: new Set() };
    const folder = await this.folderOf(chat, unreadable, cache);
    if (folder) return folder;
    if (unreadable.length) throw new Error(readFailure(this.userDir));
    return undefined;
  }

  restrictStored(doc: NewDoc, cwd: string, roots: string[], scope: { sharedNames?: string[] }): NewDoc | undefined {
    return restrictStoredDoc(doc, cwd, roots, scope);
  }

  private dbPath(): string {
    return join(this.userDir, 'globalStorage', 'state.vscdb');
  }

  private workspaceDir(id: string): string {
    return join(this.userDir, 'workspaceStorage', id);
  }

  /**
   * Reads the global index. An immutable open is checked again afterwards: if a `-wal` file appeared, or the database
   * file's size or mtime changed, the read is repeated once with a normal read-only open. A failed repeat is a problem,
   * same as a database that cannot be opened.
   */
  private async loadIndex(): Promise<{ chats?: Map<string, Chat>; problem?: string }> {
    try {
      const info = await this.fs.stat(this.userDir);
      if (!info.isDirectory()) return {};
    } catch (err) {
      if (isGone(err)) return {};
      return { problem: readFailure(this.userDir, err) };
    }
    const dbPath = this.dbPath();
    try {
      await this.fs.stat(dbPath);
    } catch (err) {
      if (isGone(err)) return {};
      return { problem: readFailure(this.userDir, err) };
    }
    let before: FileStamp;
    let db: DatabaseSync;
    try {
      before = await fileStamp(dbPath, this.fs.stat);
      db = await openReadOnly(dbPath, this.fs.stat);
    } catch (err) {
      return { problem: readFailure(this.userDir, err) };
    }
    let first: ReturnType<typeof scanIndex> | undefined;
    let failed: unknown;
    try {
      first = scanIndex(db, this.userDir);
    } catch (err) {
      failed = err;
    } finally {
      db.close();
    }
    const changed = !before.wal && (await stampChanged(before, dbPath, this.fs.stat));
    if (!changed) return failed ? { problem: readFailure(this.userDir, failed) } : first!;
    let again: DatabaseSync | undefined;
    try {
      again = openRetry(dbPath);
      return scanIndex(again, this.userDir);
    } catch (err) {
      return { problem: readFailure(this.userDir, err) };
    } finally {
      again?.close();
    }
  }

  private async filesFor(
    chats: Map<string, Chat>,
    roots: string[],
    unreadable: string[],
    cache: FolderCache,
  ): Promise<SessionFile[]> {
    const dbPath = this.dbPath();
    const files: SessionFile[] = [];
    for (const chat of chats.values()) {
      if (chat.skip) continue;
      const folder = await this.folderOf(chat, unreadable, cache);
      // Another folder is dropped here, before sync classifies. Its messages are never read.
      if (!folder || !roots.some((root) => isInside(folder, root))) continue;
      files.push({
        path: join(dbPath, chat.id),
        sessionId: chat.id,
        inProjectDir: roots.some((root) => pathKey(root) === pathKey(folder)),
        folderName: encodeProjectPath(folder),
        size: chat.data?.headers ?? 0,
        mtimeMs: mtimeOf(chat),
      });
    }
    return files;
  }

  /** Table workspace, then composerData's workspace id, then its `fsPath`. The first folder wins. */
  private async folderOf(chat: Chat, unreadable: string[], cache: FolderCache): Promise<string | undefined> {
    const fromTable = typeof chat.table?.workspaceId === 'string' ? chat.table.workspaceId : undefined;
    if (fromTable) {
      const folder = await this.folderFor(fromTable, unreadable, cache);
      if (folder) return folder;
    }
    if (chat.data?.workspaceId) {
      const folder = await this.folderFor(chat.data.workspaceId, unreadable, cache);
      if (folder) return folder;
    }
    return chat.data?.fsPath;
  }

  /**
   * The folder a workspace id names, or undefined when it has none. A `workspace` (multi-root) or `vscode-remote://`
   * entry is skipped. A folder that exists but cannot be read is listed in `unreadable`.
   */
  private async folderFor(id: string, unreadable: string[], cache: FolderCache): Promise<string | undefined> {
    if (!safeSegment(id)) return undefined;
    if (cache.bad.has(id)) return undefined;
    if (cache.found.has(id)) return cache.found.get(id);
    const dir = this.workspaceDir(id);
    let text: string;
    try {
      text = await readFile(join(dir, 'workspace.json'), 'utf8');
    } catch (err) {
      if (isGone(err)) {
        cache.found.set(id, undefined);
        return undefined;
      }
      cache.bad.add(id);
      markUnreadable(unreadable, dir);
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      cache.found.set(id, undefined);
      return undefined;
    }
    const folder = isBag(parsed) && typeof parsed.folder === 'string' ? folderFromUri(parsed.folder) : undefined;
    cache.found.set(id, folder);
    return folder;
  }
}

interface Chat {
  id: string;
  /** Header said this row is a subagent. The parent id is not in the database, so the chat is left out. */
  skip?: boolean;
  table?: { workspaceId: unknown; createdAt: unknown; lastUpdatedAt: unknown };
  data?: DataFields;
}

interface DataFields {
  workspaceId?: string;
  fsPath?: string;
  createdAt?: number;
  lastUpdatedAt?: number;
  headers: number;
}

interface FolderCache {
  found: Map<string, string | undefined>;
  bad: Set<string>;
}

/** A JSON number comes back as REAL, so a 64-bit integer never reaches node:sqlite as an out-of-range int. Text stays text. */
const jsonTime = (path: string): string =>
  `CASE WHEN json_type(value, '${path}') IN ('integer', 'real') THEN CAST(json_extract(value, '${path}') AS REAL) ELSE json_extract(value, '${path}') END`;

const columnTime = (column: string): string =>
  `CASE WHEN typeof(${column}) IN ('integer', 'real') THEN CAST(${column} AS REAL) ELSE ${column} END AS ${column}`;

// The character after ':' keeps the range to this prefix and skips `agentKv:`, `bubbleId:` and `checkpointId:`.
// SQLite still reads and parses each `composerData:` value in full; `json_extract` only avoids copying the whole JSON into JS.
const DATA_ROWS = `SELECT key,
    json_extract(value, '$.workspaceIdentifier.id') AS workspaceId,
    json_extract(value, '$.workspaceIdentifier.uri.fsPath') AS fsPath,
    ${jsonTime('$.createdAt')} AS createdAt,
    ${jsonTime('$.lastUpdatedAt')} AS lastUpdatedAt,
    json_array_length(value, '$.fullConversationHeadersOnly') AS headers
  FROM cursorDiskKV
  WHERE key >= 'composerData:' AND key < 'composerData;' AND json_valid(value)`;
const DATA_EXISTS =
  "SELECT 1 AS present FROM cursorDiskKV WHERE key >= 'composerData:' AND key < 'composerData;' LIMIT 1";
const HEADER_ROWS = `SELECT composerId, workspaceId, ${columnTime('createdAt')}, ${columnTime('lastUpdatedAt')} FROM composerHeaders`;
const HEADER_ROWS_SUB = `SELECT composerId, workspaceId, ${columnTime('createdAt')}, ${columnTime('lastUpdatedAt')}, isSubagent FROM composerHeaders`;
const TABLE_SQL = 'SELECT 1 AS present FROM sqlite_master WHERE type = ? AND name = ?';
const DATA_PREFIX = 'composerData:';

type Bag = Record<string, unknown>;
const isBag = (v: unknown): v is Bag => typeof v === 'object' && v !== null && !Array.isArray(v);
const isGone = (err: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '');

/** A single path segment. A workspace id or composer id from the database is untrusted and must not climb out. */
function safeSegment(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id !== '.' && id !== '..' && !/[\\/]/.test(id);
}

/** A composer id safe to put between `bubbleId:` and the next character of the key range. */
function chatId(id: unknown): id is string {
  return safeSegment(id) && !/[:;#]/.test(id);
}

function markUnreadable(unreadable: string[], dir: string): void {
  if (!unreadable.includes(dir)) unreadable.push(dir);
}

/**
 * The sqlite message is left out: it can name the database file, and a problem may name the user folder only.
 * The code is kept when it is not itself a path.
 */
function readFailure(dir: string, err?: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  const detail = code && !/[\\/]/.test(code) ? code : 'unreadable';
  return `could not read Cursor history in ${dir} (${detail})`;
}

function scanIndex(db: DatabaseSync, userDir: string): { chats?: Map<string, Chat>; problem?: string } {
  const headers = tableExists(db, 'composerHeaders');
  const kv = tableExists(db, 'cursorDiskKV');
  const data = kv ? hasComposerData(db) : false;
  if (!headers && !data) return { problem: readFailure(userDir) };
  return { chats: readIndex(db, headers, kv) };
}

interface FileStamp {
  size: number;
  mtimeMs: number;
  wal: boolean;
}

async function fileStamp(dbPath: string, statFn: typeof stat = stat): Promise<FileStamp> {
  const info = await statFn(dbPath);
  return { size: info.size, mtimeMs: info.mtimeMs, wal: await hotJournal(dbPath, statFn) };
}

async function hotJournal(dbPath: string, statFn: typeof stat = stat): Promise<boolean> {
  for (const suffix of ['-wal', '-journal']) {
    try {
      await statFn(`${dbPath}${suffix}`);
      return true;
    } catch (err) {
      if (!isGone(err)) return true;
    }
  }
  return false;
}

/** True when a writer started during an immutable read: a side file appeared, or the database file itself moved. */
async function stampChanged(before: FileStamp, dbPath: string, statFn: typeof stat = stat): Promise<boolean> {
  let after: FileStamp;
  try {
    after = await fileStamp(dbPath, statFn);
  } catch {
    return true;
  }
  return before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.wal !== after.wal;
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return db.prepare(TABLE_SQL).get('table', name) !== undefined;
}

function hasComposerData(db: DatabaseSync): boolean {
  return db.prepare(DATA_EXISTS).get() !== undefined;
}

/** True when the header table has the subagent flag. Older fixtures and databases do not. */
function hasSubagentColumn(db: DatabaseSync): boolean {
  return (
    db.prepare("SELECT 1 AS present FROM pragma_table_info('composerHeaders') WHERE name = 'isSubagent'").get() !==
    undefined
  );
}

/** 1 or true. Anything else, including a missing column, is a normal chat. The parent id is not known. */
function markedSubagent(value: unknown): boolean {
  return value === 1 || value === true;
}

function readIndex(db: DatabaseSync, headers: boolean, kv: boolean): Map<string, Chat> {
  const chats = new Map<string, Chat>();
  if (headers) {
    const sql = hasSubagentColumn(db) ? HEADER_ROWS_SUB : HEADER_ROWS;
    for (const row of db.prepare(sql).all()) {
      if (!chatId(row.composerId)) continue;
      if (markedSubagent(row.isSubagent)) {
        chats.set(row.composerId, { id: row.composerId, skip: true });
        continue;
      }
      chats.set(row.composerId, {
        id: row.composerId,
        table: { workspaceId: row.workspaceId, createdAt: row.createdAt, lastUpdatedAt: row.lastUpdatedAt },
      });
    }
  }
  if (!kv) return chats;
  for (const row of db.prepare(DATA_ROWS).iterate()) {
    if (typeof row.key !== 'string' || !row.key.startsWith(DATA_PREFIX)) continue;
    const id = row.key.slice(DATA_PREFIX.length);
    if (!chatId(id) || chats.get(id)?.skip) continue;
    const chat = chats.get(id) ?? { id };
    chat.data = {
      workspaceId: typeof row.workspaceId === 'string' ? row.workspaceId : undefined,
      fsPath: typeof row.fsPath === 'string' ? windowsPath(row.fsPath) : undefined,
      createdAt: epoch(row.createdAt),
      lastUpdatedAt: epoch(row.lastUpdatedAt),
      headers: typeof row.headers === 'number' && Number.isFinite(row.headers) ? row.headers : 0,
    };
    chats.set(id, chat);
  }
  return chats;
}

/** Matches the index connection in `store/schema.ts`. A non-immutable open waits out a short lock. */
const BUSY_MS = 2000;

/**
 * Read-only. `immutable=1` when no `-wal` or `-journal` file is present, so opening a checkpointed database does not
 * create side files beside Cursor's file. A side file that is already there is opened with a normal read-only
 * connection, because immutable ignores it.
 */
async function openReadOnly(dbPath: string, statFn: typeof stat = stat): Promise<DatabaseSync> {
  if (await hotJournal(dbPath, statFn)) return openRetry(dbPath);
  const uri = pathToFileURL(dbPath);
  uri.searchParams.set('mode', 'ro');
  uri.searchParams.set('immutable', '1');
  return new DatabaseSync(uri.href, { readOnly: true });
}

function openRetry(dbPath: string): DatabaseSync {
  return new DatabaseSync(dbPath, { readOnly: true, timeout: BUSY_MS });
}

/** The range `Date` accepts, in milliseconds. A wider finite number throws when formatted. */
const DATE_RANGE_MS = 8_640_000_000_000_000;

function epoch(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= DATE_RANGE_MS ? value : undefined;
}

/**
 * `file:///c%3A/...` to a Windows path. Skipped, not reported: a UNC `file://server/...`, `file://localhost/...`,
 * a bare drive (`file:///c%3A` with no slash), a `?query` or `#fragment` in the URI text, a non-empty authority
 * (`file://c%3A/...`), and any scheme other than `file://`. A `%23` in the path is a hash in the folder name.
 * A malformed `%` escape is skipped too.
 */
function folderFromUri(uri: string): string | undefined {
  if (!uri.toLowerCase().startsWith('file://')) return undefined;
  // Before decoding, so a query or fragment is not part of the path and `%23` can still be a folder name.
  if (uri.includes('?') || uri.includes('#')) return undefined;
  const rest = uri.slice('file://'.length);
  if (!rest.startsWith('/')) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rest.replace(/^\/+/, ''));
  } catch {
    return undefined;
  }
  return windowsPath(decoded);
}

function windowsPath(p: string): string | undefined {
  const s = p.replace(/\//g, '\\');
  return /^[A-Za-z]:\\/.test(s) ? s : undefined;
}

/** The newest finite `lastUpdatedAt`, or else the newest finite `createdAt`. */
function mtimeOf(chat: Chat): number {
  const latest = (values: unknown[]): number | undefined => {
    const nums = values.map(epoch).filter((n): n is number => n !== undefined);
    return nums.length ? Math.max(...nums) : undefined;
  };
  return (
    latest([chat.table?.lastUpdatedAt, chat.data?.lastUpdatedAt]) ??
    latest([chat.table?.createdAt, chat.data?.createdAt]) ??
    0
  );
}

// json_extract throws "malformed JSON" unless json_valid gates it. The check has to be in the SQL.
const COMPOSER_SQL = `SELECT json_valid(value) AS ok,
  CASE WHEN json_valid(value) THEN json_type(value, '$.name') END AS nameType,
  CASE WHEN json_valid(value) THEN json_extract(value, '$.name') END AS name,
  CASE WHEN json_valid(value) THEN json_type(value, '$.createdAt') END AS createdType,
  CASE WHEN json_valid(value) THEN ${jsonTime('$.createdAt')} END AS createdAt,
  CASE WHEN json_valid(value) THEN json_type(value, '$.fullConversationHeadersOnly') END AS headersType,
  CASE WHEN json_valid(value) THEN json_extract(value, '$.fullConversationHeadersOnly') END AS headers
  FROM cursorDiskKV WHERE key = ?`;
const COMPOSER_FIELDS = `SELECT json_valid(value) AS ok,
  CASE WHEN json_valid(value) THEN json_extract(value, '$.workspaceIdentifier.id') END AS workspaceId,
  CASE WHEN json_valid(value) THEN json_extract(value, '$.workspaceIdentifier.uri.fsPath') END AS fsPath,
  CASE WHEN json_valid(value) THEN ${jsonTime('$.createdAt')} END AS createdAt,
  CASE WHEN json_valid(value) THEN ${jsonTime('$.lastUpdatedAt')} END AS lastUpdatedAt
  FROM cursorDiskKV WHERE key = ?`;
const BUBBLE_SQL = `SELECT key,
  json_valid(value) AS ok,
  CASE WHEN json_valid(value) THEN json_type(value) END AS valueType,
  CASE WHEN json_valid(value) THEN json_type(value, '$.text') END AS textType,
  CASE WHEN json_valid(value) THEN json_extract(value, '$.text') END AS text,
  CASE WHEN json_valid(value) THEN json_type(value, '$.createdAt') END AS createdType,
  CASE WHEN json_valid(value) THEN ${jsonTime('$.createdAt')} END AS createdAt
  FROM cursorDiskKV WHERE key >= ? AND key < ?`;
const ONE_HEADER = `SELECT workspaceId, ${columnTime('createdAt')}, ${columnTime('lastUpdatedAt')} FROM composerHeaders WHERE composerId = ?`;

interface ComposerRow {
  present: boolean;
  name?: string;
  createdAt?: number;
  headers: ChatHeader[];
  malformed: boolean;
}

interface ChatHeader {
  id?: string;
  type?: number;
  dropped: boolean;
}

interface BubbleRow {
  text?: string;
  createdAt?: string | number;
  dropped: boolean;
}

interface BubbleRows {
  byId: Map<string, BubbleRow>;
  /** Bubble ids a header may point to whose row was not a usable object. Orphans are not counted. */
  bad: Set<string>;
}

function emptySession(file: SessionFile, unknownTypes: Record<string, number>): ParsedSession {
  return {
    sessionId: file.sessionId,
    docs: [],
    cwds: [],
    firstTs: undefined,
    lastTs: undefined,
    title: undefined,
    unknownTypes,
    malformedLines: 0,
    exchanges: [],
    exchangeDrops: noDrops(),
  };
}

/** A JSON type that is present and is not null. Missing and JSON null are absent fields, not wrong ones. */
function wrongType(type: unknown, ...ok: string[]): boolean {
  return typeof type === 'string' && type !== 'null' && !ok.includes(type);
}

function readComposer(db: DatabaseSync, id: string): ComposerRow {
  const row = db.prepare(COMPOSER_SQL).get(`composerData:${id}`);
  if (!row) return { present: false, headers: [], malformed: false };
  if (row.ok !== 1) return { present: true, headers: [], malformed: true };
  let malformed = false;
  let name: string | undefined;
  if (row.nameType === 'text' && typeof row.name === 'string') {
    if (row.name) name = row.name;
  } else if (wrongType(row.nameType, 'text')) malformed = true;
  let createdAt: number | undefined;
  if ((row.createdType === 'integer' || row.createdType === 'real') && typeof row.createdAt === 'number') {
    createdAt = epoch(row.createdAt);
  } else if (wrongType(row.createdType, 'integer', 'real')) malformed = true;
  const headers = headerList(row.headersType, row.headers);
  if (headers.malformed) malformed = true;
  return { present: true, name, createdAt, headers: headers.headers, malformed };
}

function missingBubbleRows(headers: ChatHeader[], bubbles: BubbleRows): boolean {
  const ids = headers.map((h) => h.id).filter((id): id is string => id !== undefined);
  return ids.length > 0 && !ids.some((id) => bubbles.byId.has(id) || bubbles.bad.has(id));
}

function headerList(type: unknown, value: unknown): { headers: ChatHeader[]; malformed: boolean } {
  if (type == null || type === 'null') return { headers: [], malformed: false };
  if (type !== 'array') return { headers: [], malformed: true };
  let raw: unknown = value;
  if (typeof value === 'string') {
    try {
      raw = JSON.parse(value) as unknown;
    } catch {
      return { headers: [], malformed: true };
    }
  }
  if (!Array.isArray(raw)) return { headers: [], malformed: true };
  return { headers: raw.map(narrowHeader), malformed: false };
}

function narrowHeader(raw: unknown): ChatHeader {
  if (!isBag(raw)) return { dropped: true };
  let dropped = false;
  const id = typeof raw.bubbleId === 'string' && raw.bubbleId ? raw.bubbleId : undefined;
  if (raw.bubbleId != null && id === undefined) dropped = true;
  const type = typeof raw.type === 'number' && Number.isFinite(raw.type) ? raw.type : undefined;
  if (raw.type != null && type === undefined) dropped = true;
  if (!id) dropped = true;
  return { id, type, dropped };
}

function readChatRow(db: DatabaseSync, id: string): Chat {
  const chat: Chat = { id };
  if (tableExists(db, 'composerHeaders')) {
    const row = db.prepare(ONE_HEADER).get(id);
    if (row) chat.table = { workspaceId: row.workspaceId, createdAt: row.createdAt, lastUpdatedAt: row.lastUpdatedAt };
  }
  if (!tableExists(db, 'cursorDiskKV')) return chat;
  const row = db.prepare(COMPOSER_FIELDS).get(`composerData:${id}`);
  if (!row || row.ok !== 1) return chat;
  chat.data = {
    workspaceId: typeof row.workspaceId === 'string' ? row.workspaceId : undefined,
    fsPath: typeof row.fsPath === 'string' ? windowsPath(row.fsPath) : undefined,
    createdAt: epoch(row.createdAt),
    lastUpdatedAt: epoch(row.lastUpdatedAt),
    headers: 0,
  };
  return chat;
}

function readBubbles(db: DatabaseSync, id: string): BubbleRows {
  const prefix = `bubbleId:${id}:`;
  const byId = new Map<string, BubbleRow>();
  const bad = new Set<string>();
  for (const row of db.prepare(BUBBLE_SQL).iterate(prefix, `bubbleId:${id};`)) {
    if (typeof row.key !== 'string' || !row.key.startsWith(prefix)) continue;
    const bubbleId = row.key.slice(prefix.length);
    const bubble = row.ok === 1 && row.valueType === 'object' ? bubbleFromColumns(row) : null;
    if (!bubbleId || !bubble) {
      if (bubbleId) bad.add(bubbleId);
      continue;
    }
    byId.set(bubbleId, bubble);
  }
  return { byId, bad };
}

function bubbleFromColumns(row: object): BubbleRow {
  const rec = row as Record<string, unknown>;
  let dropped = false;
  const text = rec.textType === 'text' && typeof rec.text === 'string' ? rec.text : undefined;
  if (rec.textType != null && rec.textType !== 'null' && text === undefined) dropped = true;
  let createdAt: string | number | undefined;
  if (rec.createdType === 'text' && typeof rec.createdAt === 'string') createdAt = rec.createdAt;
  else if (
    (rec.createdType === 'integer' || rec.createdType === 'real') &&
    typeof rec.createdAt === 'number' &&
    Number.isFinite(rec.createdAt)
  ) {
    createdAt = rec.createdAt;
  } else if (rec.createdType != null && rec.createdType !== 'null') dropped = true;
  return { text, createdAt, dropped };
}

/** ISO-8601 via `Date.parse`, or a finite number of epoch milliseconds. Anything else is missing. */
function bubbleTime(value: string | number | undefined): number | undefined {
  if (typeof value === 'number') return epoch(value);
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Message documents and exchanges in header order. A bubble with no usable time keeps the Claude fallback (the previous
 * time, or the file time). Composer `createdAt` dates the session only when no bubble time parsed; those documents
 * already took the file time.
 */
function readChat(parsed: ParsedSession, file: SessionFile, composer: ComposerRow, bubbles: BubbleRows): void {
  const builder = file.subagentOf ? undefined : new ExchangeBuilder();
  let firstTs: number | undefined;
  let lastTs: number | undefined;
  const prefix = file.subagentOf ? `${file.subagentOf}/${file.sessionId}` : file.sessionId;
  const push = (kind: DocKind, text: string, ts: number, locator: string): void => {
    for (const part of chunkText(redactPatterns(text)))
      parsed.docs.push({ kind, source: file.path, locator, ts, text: part });
  };
  for (const header of composer.headers) {
    if (!header.id) {
      parsed.malformedLines++;
      continue;
    }
    if (bubbles.bad.has(header.id)) {
      parsed.malformedLines++;
      continue;
    }
    const bubble = bubbles.byId.get(header.id);
    if (!bubble) {
      parsed.malformedLines++;
      continue;
    }
    if (header.dropped || bubble.dropped) parsed.malformedLines++;
    const stamp = bubbleTime(bubble.createdAt);
    if (stamp !== undefined) {
      firstTs = Math.min(firstTs ?? stamp, stamp);
      lastTs = Math.max(lastTs ?? stamp, stamp);
    }
    const ts = stamp ?? lastTs ?? file.mtimeMs;
    const loc = `${prefix}#${header.id}`;
    if (header.type === 1 && typeof bubble.text === 'string') {
      const text = unwrapNamedBlocks(bubble.text, CURSOR_UNWRAP);
      const shown = stripNoise(stripNamedBlocks(text, CURSOR_INJECTED).text);
      if (shown) push('message', `User: ${shown}`, ts, loc);
      feedPrompt(builder, [text], loc, ts, true, CURSOR_INJECTED);
    } else if (header.type === 2 && bubble.text) {
      push('message', `Assistant: ${bubble.text}`, ts, loc);
      builder?.assistantText(bubble.text, loc, ts);
    } else if (header.type !== 1 && header.type !== 2) {
      const label = header.type === undefined ? '(none)' : String(header.type);
      parsed.unknownTypes[label] = (parsed.unknownTypes[label] ?? 0) + 1;
    }
  }
  if (firstTs === undefined && composer.createdAt !== undefined) {
    firstTs = composer.createdAt;
    lastTs = composer.createdAt;
  }
  if (composer.name)
    parsed.docs.push({
      kind: 'title',
      source: file.path,
      ...sessionTitleDoc(prefix, composer.name),
      ts: lastTs ?? file.mtimeMs,
    });
  parsed.firstTs = firstTs;
  parsed.lastTs = lastTs;
  parsed.title = composer.name;
  parsed.exchanges = builder?.finish() ?? [];
  parsed.exchangeDrops = builder ? { ...builder.drops } : undefined;
}
