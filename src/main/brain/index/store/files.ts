import type { StoreCore } from './core';
import type { FileTableRepo } from './file-table';
import type { FileChange, FileKind, FileRow } from './types';

const skippedInfo = (info: string): boolean => info.includes('"skipped"');

function toFileRow(r: Record<string, unknown>): FileRow {
  return {
    path: String(r.path),
    kind: r.kind as FileKind,
    size: Number(r.size),
    mtimeMs: Number(r.mtime_ms),
    present: Number(r.present) === 1,
    info: String(r.info),
  };
}

/** The files table: what was read from disk, and the log of changes since the last clear. */
export class FileRepo {
  constructor(
    private readonly core: StoreCore,
    private readonly fileIndex: FileTableRepo,
  ) {}

  get(path: string): FileRow | undefined {
    const r = this.core.st('SELECT path, kind, size, mtime_ms, present, info FROM files WHERE path = ?').get(path) as
      Record<string, unknown> | undefined;
    return r ? toFileRow(r) : undefined;
  }

  all(kind: FileKind): FileRow[] {
    return (
      this.core.st('SELECT path, kind, size, mtime_ms, present, info FROM files WHERE kind = ?').all(kind) as Record<
        string,
        unknown
      >[]
    ).map(toFileRow);
  }

  putFile(f: FileRow): void {
    this.core
      .st(
        `INSERT INTO files (path, kind, size, mtime_ms, present, info) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET kind = excluded.kind, size = excluded.size, mtime_ms = excluded.mtime_ms,
         present = excluded.present, info = excluded.info`,
      )
      .run(f.path, f.kind, f.size, Math.trunc(f.mtimeMs), f.present ? 1 : 0, f.info);
  }

  /**
   * Write a repo file's row after a read and log what that read means for it, in one transaction. `hash` is null when
   * the file is not indexed (skipped, binary, blank). Change log: not indexed before and indexed now is `added`; a
   * different hash is `changed`; the same hash is nothing (a touch, a checkout); indexed before and skipped now is
   * `deleted`. A row with no stored hash has nothing to compare, so it counts as changed.
   */
  putRepoFile(f: FileRow, rel: string, hash: string | null): void {
    this.core.tx(() => {
      const prev = this.get(f.path);
      const wasIndexed = !!prev && !skippedInfo(prev.info);
      const stored = prev ? this.hashOfPath(f.path) : '';
      if (hash === null) {
        if (wasIndexed) this.logChange(rel, 'deleted');
      } else if (!wasIndexed) this.logChange(rel, 'added');
      else {
        // A whole read and a windowed read redact alike except at the 1 MiB threshold, where a file crossing it may log one extra 'changed' (harmless).
        if (stored !== hash) this.logChange(rel, 'changed');
      }
      this.putFile(f);
      this.core.st('UPDATE files SET content_hash = ? WHERE path = ?').run(hash ?? '', f.path);
    });
  }

  /** A repo file that is no longer listed: log it as deleted when it was indexed, then forget it. */
  removeRepoFile(path: string): void {
    this.core.tx(() => {
      const prev = this.get(path);
      const rel = this.fileIndex.fileIndexRow(path)?.rel;
      if (prev && rel && !skippedInfo(prev.info)) this.logChange(rel, 'deleted');
      this.fileIndex.removeFileIndexRows(path);
      this.core.st('DELETE FROM files WHERE path = ?').run(path);
    });
  }

  private hashOfPath(path: string): string {
    return String(
      (this.core.st('SELECT content_hash AS h FROM files WHERE path = ?').get(path) as { h: string } | undefined)?.h ??
        '',
    );
  }

  /** Merge one change into the pending entry for the same path (added then changed stays added; added then deleted cancels out; deleted then added is changed). */
  private logChange(rel: string, change: FileChange): void {
    const old = (
      this.core.st('SELECT change FROM file_changes WHERE rel = ?').get(rel) as { change: FileChange } | undefined
    )?.change;
    let next: FileChange | null = change;
    if (old === 'added' && change === 'changed') next = 'added';
    else if (old === 'added' && change === 'deleted') next = null;
    else if (old === 'deleted' && change === 'added') next = 'changed';
    if (next === null) this.core.st('DELETE FROM file_changes WHERE rel = ?').run(rel);
    else
      this.core
        .st(
          'INSERT INTO file_changes (rel, change, at) VALUES (?, ?, ?) ON CONFLICT(rel) DO UPDATE SET change = excluded.change, at = excluded.at',
        )
        .run(rel, next, Date.now());
  }

  /** The content hash of an indexed file (by project-relative path), or null when it is not indexed. */
  fileHash(rel: string): string | null {
    const r = this.core
      .st('SELECT f.content_hash AS h FROM file_index i JOIN files f ON f.path = i.path WHERE i.rel = ?')
      .get(rel) as { h: string } | undefined;
    return r && r.h !== '' ? r.h : null;
  }

  /** Files added, changed or deleted by syncs since the last clear, oldest first. */
  pendingChanges(): Array<{ rel: string; change: FileChange; at: number }> {
    return (
      this.core.st('SELECT rel, change, at FROM file_changes ORDER BY at, rel').all() as Record<string, unknown>[]
    ).map((r) => ({
      rel: String(r.rel),
      change: r.change as FileChange,
      at: Number(r.at),
    }));
  }

  clearChanges(rels: string[]): void {
    this.core.tx(() => {
      const del = this.core.st('DELETE FROM file_changes WHERE rel = ?');
      for (const rel of rels) del.run(rel);
    });
  }

  /** Forget a file: its `files` row and its file-table row (symbols, imports, edges) go together or not at all. */
  deleteFile(path: string): void {
    this.core.tx(() => {
      this.fileIndex.removeFileIndexRows(path);
      this.core.st('DELETE FROM files WHERE path = ?').run(path);
    });
  }
}
