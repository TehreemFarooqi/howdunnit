import type { StoreCore } from './core';
import type { MetaRepo } from './meta';
import type { DocRepo } from './docs';
import type { SymbolRepo } from './symbols';
import type { ImportRepo } from './imports';
import type { CallRepo } from './calls';
import type { PieceRepo } from './pieces';
import type { EntryRepo } from './entries';
import type { LineCommitRepo } from './line-commits';
import { REPO_SCHEMA } from './schema';
import { touchLookup } from './stamp';
import type { FileIndexInput, FileIndexRow } from './types';

function toFileIndexRow(r: Record<string, unknown>): FileIndexRow {
  return {
    id: Number(r.id),
    path: String(r.path),
    rel: String(r.rel),
    stem: String(r.stem),
    lang: String(r.lang),
    role: String(r.role),
    method: String(r.method),
    lines: Number(r.lines),
    summary: String(r.summary),
    rank: Number(r.rank),
  };
}

/** Lower-case base name without the last extension ("src/Foo.test.ts" gives "foo.test"). */
function stemOf(rel: string): string {
  const base = rel.slice(rel.lastIndexOf('/') + 1).toLowerCase();
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

const FILE_COLS = 'id, path, rel, stem, lang, role, method, lines, summary, rank';

/** The file table. It also decides the order in which a file's symbols, imports, call data and pieces are replaced or removed. */
export class FileTableRepo {
  constructor(
    private readonly core: StoreCore,
    private readonly docs: DocRepo,
    private readonly meta: MetaRepo,
    private readonly symbols: SymbolRepo,
    private readonly imports: ImportRepo,
    private readonly calls: CallRepo,
    private readonly pieces: PieceRepo,
    private readonly entries: EntryRepo,
    private readonly lineCommits: LineCommitRepo,
  ) {}

  /** True when a project-relative path is in the file table (compared without regard to case). */
  hasIndexedPath(rel: string): boolean {
    return (
      this.core
        .st('SELECT 1 AS x FROM file_index WHERE rel_lower = ? LIMIT 1')
        .get(rel.replaceAll('\\', '/').toLowerCase()) !== undefined
    );
  }

  /** The indexed file's own relative path for a path written in any case, or undefined when it is not in the file table. */
  indexedPath(rel: string): string | undefined {
    const r = this.core
      .st('SELECT rel FROM file_index WHERE rel_lower = ? ORDER BY rel LIMIT 1')
      .get(rel.replaceAll('\\', '/').toLowerCase()) as { rel: string } | undefined;
    return r === undefined ? undefined : String(r.rel);
  }

  /** Insert or update one file's row (id stays stable; summary and rank are kept) and replace its symbols, imports and pieces. */
  /** The id of the file indexed under exactly this path. */
  fileIndexId(rel: string): number | undefined {
    const r = this.core.st('SELECT id FROM file_index WHERE rel = ?').get(rel) as { id: number } | undefined;
    return r && Number(r.id);
  }

  replaceFileIndex(f: FileIndexInput): number {
    let id = 0;
    this.core.tx(() => {
      const row = this.core
        .st(
          `INSERT INTO file_index (path, rel, rel_lower, stem, lang, role, method, lines, path_tokens, symbol_tokens)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET rel = excluded.rel, rel_lower = excluded.rel_lower, stem = excluded.stem,
           lang = excluded.lang, role = excluded.role, method = excluded.method, lines = excluded.lines,
           path_tokens = excluded.path_tokens, symbol_tokens = excluded.symbol_tokens
         RETURNING id`,
        )
        .get(
          f.path,
          f.rel,
          f.rel.toLowerCase(),
          stemOf(f.rel),
          f.lang,
          f.role,
          f.method,
          f.lines,
          f.pathTokens,
          f.symbolTokens,
        ) as { id: number };
      id = Number(row.id);
      this.calls.clearCallRows(id); // before the symbols go: the edges are found through them
      this.symbols.deleteSymbolsOfFile(id);
      this.imports.deleteImportsOfFile(id);
      this.symbols.deleteCommentRangesOfFile(id);
      this.symbols.insertCommentRanges(id, f.comments ?? []);
      this.symbols.insertSymbols(id, f.symbols);
      this.imports.insertImports(id, f.imports);
      this.calls.insertCallData(id, f);
      this.pieces.replaceOfFile(id, f.rel, f.pieces ?? []);
    });
    return id;
  }

  /** Remove a file's row with its symbols, imports, pieces and every edge that touches it, and what was written about its lines. */
  deleteFileIndex(path: string): void {
    this.core.tx(() => this.removeFileIndexRows(path));
  }

  /** The deletes behind deleteFileIndex; the caller supplies the transaction. */
  removeFileIndexRows(path: string): void {
    const r = this.core.st('SELECT id, rel FROM file_index WHERE path = ?').get(path) as
      { id: number; rel: string } | undefined;
    if (!r) return;
    const id = Number(r.id);
    this.imports.deleteEdgesOfFile(id);
    this.calls.clearCallRows(id);
    this.symbols.deleteSymbolsOfFile(id);
    this.imports.deleteImportsOfFile(id);
    this.symbols.deleteCommentRangesOfFile(id);
    this.pieces.deleteOfFile(id);
    this.core.st('DELETE FROM file_index WHERE id = ?').run(id);
    // Also for a file with nothing to look up: a lookup in memory asks about removed files only when the stamp moved.
    touchLookup(this.core);
    // Sentences and line commits are filed under the project-relative path: they stay while another row still holds it
    // (a project that moved is stored under the new full path before the old one is removed).
    if (this.core.st('SELECT 1 AS x FROM file_index WHERE rel = ? LIMIT 1').get(r.rel) !== undefined) return;
    this.entries.removeOfFile(r.rel);
    this.lineCommits.removeOfFile(r.rel);
  }

  /** One indexed file, for what only needs to know where the project lies; undefined when none is indexed. */
  anyFile(): { path: string; rel: string } | undefined {
    return this.core.st('SELECT path, rel FROM file_index LIMIT 1').get() as { path: string; rel: string } | undefined;
  }

  fileIndexRows(): FileIndexRow[] {
    return (this.core.st(`SELECT ${FILE_COLS} FROM file_index ORDER BY rel`).all() as Record<string, unknown>[]).map(
      toFileIndexRow,
    );
  }

  /**
   * `fileIndexRows` one at a time, read a page at a time: the whole table of a large project read in one go holds the main
   * process.
   */
  *eachFileIndexRow(): Generator<FileIndexRow> {
    const page = this.core.st(`SELECT ${FILE_COLS} FROM file_index WHERE rel > ? ORDER BY rel LIMIT 500`);
    for (let after = ''; ;) {
      const rows = (page.all(after) as Record<string, unknown>[]).map(toFileIndexRow);
      if (rows.length === 0) return;
      after = rows[rows.length - 1].rel;
      yield* rows;
    }
  }

  /** Every indexed file's path with the hash of its content ('' when it has none). */
  contentHashes(): Array<{ rel: string; hash: string }> {
    return (
      this.core
        .st(
          'SELECT i.rel, f.content_hash AS hash FROM file_index i LEFT JOIN files f ON f.path = i.path ORDER BY i.rel',
        )
        .all() as Record<string, unknown>[]
    ).map((r) => ({ rel: String(r.rel), hash: String(r.hash ?? '') }));
  }

  /**
   * One indexed file as the index stores it: its row, and its lines from the stored chunks (line 1 is `lines[0]`; a line no
   * chunk holds, such as a blank one at a chunk edge, is an empty string), and the newest chunk time. Opens no file. Undefined
   * when the file is not in the index.
   */
  indexedFile(rel: string): { row: FileIndexRow; lines: string[]; ts: number } | undefined {
    const r = this.core.st(`SELECT ${FILE_COLS} FROM file_index WHERE rel = ?`).get(rel.replaceAll('\\', '/')) as
      Record<string, unknown> | undefined;
    if (!r) return undefined;
    const row = toFileIndexRow(r);
    const lines: string[] = [];
    let ts = 0;
    for (const c of this.docs.chunksOf(row.path)) {
      const m = /^L(\d+)-(\d+)$/.exec(c.locator);
      if (!m) continue;
      const [a, b] = [Number(m[1]), Number(m[2])];
      ts = Math.max(ts, c.ts);
      // A chunk is one header line ("File: ... (lines a-b)") then lines a..b.
      const body = c.text.split('\n').slice(1);
      for (let i = 0; i < body.length && a + i <= b; i++) lines[a + i - 1] = body[i];
    }
    for (let i = 0; i < lines.length; i++) lines[i] ??= '';
    return { row, lines, ts };
  }

  fileIndexRow(path: string): FileIndexRow | undefined {
    const r = this.core.st(`SELECT ${FILE_COLS} FROM file_index WHERE path = ?`).get(path) as
      Record<string, unknown> | undefined;
    return r ? toFileIndexRow(r) : undefined;
  }

  /** Files whose relative path equals `relLower` or ends with it on a segment boundary (lower-case, forward slashes). */
  filesByRelSuffix(relLower: string, limit: number): FileIndexRow[] {
    const like = `%/${relLower.replace(/[\\%_]/g, (c) => `\\${c}`)}`;
    return (
      this.core
        .st(
          `SELECT ${FILE_COLS} FROM file_index WHERE rel_lower = ? OR rel_lower LIKE ? ESCAPE '\\' ORDER BY rel LIMIT ?`,
        )
        .all(relLower, like, limit) as Record<string, unknown>[]
    ).map(toFileIndexRow);
  }

  filesByStem(stem: string, limit: number): FileIndexRow[] {
    return (
      this.core
        .st(`SELECT ${FILE_COLS} FROM file_index WHERE stem = ? ORDER BY rel LIMIT ?`)
        .all(stem, limit) as Record<string, unknown>[]
    ).map(toFileIndexRow);
  }

  fileIndexRowById(id: number): FileIndexRow | undefined {
    const r = this.core.st(`SELECT ${FILE_COLS} FROM file_index WHERE id = ?`).get(id) as
      Record<string, unknown> | undefined;
    return r ? toFileIndexRow(r) : undefined;
  }

  setRanks(ranks: Map<number, number>): void {
    this.core.tx(() => {
      const upd = this.core.st('UPDATE file_index SET rank = ? WHERE id = ?');
      for (const [id, rank] of ranks) upd.run(rank, id);
    });
  }

  /** True once a full repo pass has finished under the current schema; until then the stored layout stamp is not the current one and the file table is not used. */
  hasCurrentFileIndex(): boolean {
    return this.meta.get('repo-schema') === String(REPO_SCHEMA);
  }

  /** Path tokens, symbol tokens and summary of every file row, for the leak audit. */
  *allFileTexts(): Generator<{ path: string; text: string }> {
    for (const r of this.core
      .st('SELECT path, path_tokens, symbol_tokens, summary FROM file_index')
      .iterate() as Iterable<Record<string, unknown>>) {
      yield {
        path: String(r.path),
        text: `${String(r.path_tokens)}\n${String(r.symbol_tokens)}\n${String(r.summary)}`,
      };
    }
  }

  /** Every symbol name and import spec, then the call data, for the leak audit. */
  *allSymbolTexts(): Generator<{ path: string; text: string }> {
    yield* this.symbols.symbolTexts();
    yield* this.imports.importTexts();
    yield* this.calls.callTexts();
  }

  /**
   * The lines of the repository's files that were read, and their characters as counted when each was read; no total of
   * characters when the index lacks those of a file.
   */
  readTotals(): { lines: number; characters?: number } {
    const r = this.core
      .st(
        `SELECT COALESCE(SUM(i.lines), 0) AS lines, COALESCE(SUM(json_extract(f.info, '$.chars')), 0) AS characters,
           COUNT(*) - COUNT(json_extract(f.info, '$.chars')) AS uncounted
         FROM file_index i JOIN files f ON f.path = i.path WHERE f.kind = 'repo'`,
      )
      .get() as { lines: number | bigint; characters: number | bigint; uncounted: number | bigint };
    return { lines: Number(r.lines), ...(Number(r.uncounted) === 0 ? { characters: Number(r.characters) } : {}) };
  }

  /** How many indexed files have this role. */
  countFilesWithRole(role: 'code' | 'config' | 'other'): number {
    const r = this.core.st('SELECT COUNT(*) AS n FROM file_index WHERE role = ?').get(role) as { n: number | bigint };
    return Number(r.n);
  }

  methodCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.core.st('SELECT method, COUNT(*) AS n FROM file_index GROUP BY method').all() as Record<
      string,
      unknown
    >[])
      out[String(r.method)] = Number(r.n);
    return out;
  }
}
