import type { StoreCore } from './core';
import type { CommentRange } from './types';
import type { SymbolKind, SymbolRef, SymbolRow } from './types';

/** The symbols of every file and the comment spans of its parse. */
export class SymbolRepo {
  constructor(private readonly core: StoreCore) {}

  /** Every function and method of the code files, with its file. */
  codeFunctions(): Array<{ id: number; name: string; startLine: number; endLine: number; rel: string }> {
    return (
      this.core
        .st(
          "SELECT s.id AS id, s.name AS name, s.start_line AS start_line, s.end_line AS end_line, f.rel AS rel FROM symbols s JOIN file_index f ON f.id = s.file_id WHERE s.kind IN ('function', 'method') AND f.role = 'code'",
        )
        .all() as Array<{ id: number; name: string; start_line: number; end_line: number; rel: string }>
    ).map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
      rel: String(r.rel),
    }));
  }

  /** The name and depth of every symbol, file by file, top-level names first. */
  namesByFile(): Array<{ fileId: number; name: string; depth: number }> {
    return (
      this.core.st('SELECT file_id, name, depth FROM symbols ORDER BY file_id, depth, start_line, id').all() as Array<{
        file_id: number;
        name: string;
        depth: number;
      }>
    ).map((s) => ({
      fileId: Number(s.file_id),
      name: String(s.name),
      depth: Number(s.depth),
    }));
  }

  /** Symbols whose lower-cased name without `_` and `$` equals `norm`; the caller checks the exact spelling. Headings and keys are not symbols here. */
  symbolsByNorm(norm: string, limit: number): { fileId: number; name: string; startLine: number; endLine: number }[] {
    return (
      this.core
        .st(
          "SELECT file_id, name, start_line, end_line FROM symbols WHERE norm = ? AND kind NOT IN ('heading', 'key') ORDER BY file_id, start_line LIMIT ?",
        )
        .all(norm, limit) as Record<string, unknown>[]
    ).map((r) => ({
      fileId: Number(r.file_id),
      name: String(r.name),
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
    }));
  }

  /**
   * The symbols a name points at, with their ids and kinds, in one query: those spelt exactly as `name` when any is, else those whose
   * lower-cased name without `_` and `$` equals `norm`. Headings and keys are not symbols here.
   */
  symbolRefsNamed(name: string, norm: string, limit: number): SymbolRef[] {
    const cols =
      "SELECT id, file_id, name, kind, start_line, end_line FROM symbols WHERE kind NOT IN ('heading', 'key')";
    const rows = (sql: string, key: string): Record<string, unknown>[] =>
      this.core.st(`${cols} AND ${sql} ORDER BY file_id, start_line LIMIT ?`).all(key, limit) as Record<
        string,
        unknown
      >[];
    let found = rows('name = ?', name);
    if (found.length === 0) found = rows('norm = ?', norm);
    return found.map((r) => ({
      id: Number(r.id),
      fileId: Number(r.file_id),
      name: String(r.name),
      kind: r.kind as SymbolKind,
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
    }));
  }

  symbolsOfFile(id: number): SymbolRow[] {
    return (
      this.core
        .st('SELECT name, kind, start_line, end_line, depth FROM symbols WHERE file_id = ? ORDER BY start_line, id')
        .all(id) as Record<string, unknown>[]
    ).map((r) => ({
      name: String(r.name),
      kind: r.kind as SymbolKind,
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
      depth: Number(r.depth),
    }));
  }

  /** Every symbol of every file, with its id, for resolving names. */
  allSymbolRefs(): (SymbolRef & { depth: number })[] {
    return (
      this.core
        .st('SELECT id, file_id, name, kind, start_line, end_line, depth FROM symbols ORDER BY id')
        .all() as Record<string, unknown>[]
    ).map((r) => ({
      id: Number(r.id),
      fileId: Number(r.file_id),
      name: String(r.name),
      kind: r.kind as SymbolKind,
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
      depth: Number(r.depth),
    }));
  }

  /** The symbols of one file with their ids. */
  symbolRefsOfFile(fileId: number): Omit<SymbolRef, 'fileId'>[] {
    return (
      this.core
        .st('SELECT id, name, kind, start_line, end_line FROM symbols WHERE file_id = ? ORDER BY start_line, id')
        .all(fileId) as Record<string, unknown>[]
    ).map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      kind: r.kind as SymbolKind,
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
    }));
  }

  /** The stored comment spans of a file, in source order; empty when none were kept. */
  commentRangesOf(fileId: number): CommentRange[] {
    return (
      this.core
        .st(
          'SELECT start_row, start_col, end_row, end_col FROM comment_ranges WHERE file_id = ? ORDER BY start_row, start_col',
        )
        .all(fileId) as Record<string, unknown>[]
    ).map((r) => ({
      startRow: Number(r.start_row),
      startCol: Number(r.start_col),
      endRow: Number(r.end_row),
      endCol: Number(r.end_col),
    }));
  }

  /** The next four are parts of replacing or deleting a file: the caller supplies the transaction and the order. */
  deleteSymbolsOfFile(fileId: number): void {
    this.core.st('DELETE FROM symbols WHERE file_id = ?').run(fileId);
  }

  deleteCommentRangesOfFile(fileId: number): void {
    this.core.st('DELETE FROM comment_ranges WHERE file_id = ?').run(fileId);
  }

  insertCommentRanges(fileId: number, comments: CommentRange[]): void {
    const cr = this.core.st(
      'INSERT INTO comment_ranges (file_id, start_row, start_col, end_row, end_col) VALUES (?, ?, ?, ?, ?)',
    );
    for (const c of comments) cr.run(fileId, c.startRow, c.startCol, c.endRow, c.endCol);
  }

  /** Symbol ids come from insert order. */
  insertSymbols(fileId: number, symbols: SymbolRow[]): void {
    const sym = this.core.st(
      'INSERT INTO symbols (file_id, name, norm, kind, start_line, end_line, depth) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    for (const s of symbols)
      sym.run(fileId, s.name, s.name.toLowerCase().replace(/[_$]/g, ''), s.kind, s.startLine, s.endLine, s.depth);
  }

  /** Every symbol name, for the leak audit. */
  *symbolTexts(): Generator<{ path: string; text: string }> {
    for (const r of this.core
      .st('SELECT f.path AS path, s.name AS text FROM symbols s JOIN file_index f ON f.id = s.file_id')
      .iterate() as Iterable<Record<string, unknown>>) {
      yield { path: String(r.path), text: String(r.text) };
    }
  }
}
