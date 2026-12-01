import type { StoreCore } from './core';
import type { ImportEdge, ImportRow } from './types';

/** What each file imports, and the file-to-file edges those imports resolve to. */
export class ImportRepo {
  constructor(private readonly core: StoreCore) {}

  importsOfFile(id: number): ImportRow[] {
    return (
      this.core.st('SELECT spec, kind FROM imports WHERE file_id = ? ORDER BY rowid').all(id) as Record<
        string,
        unknown
      >[]
    ).map((r) => ({
      spec: String(r.spec),
      kind: r.kind as ImportRow['kind'],
    }));
  }

  allImports(): { fileId: number; spec: string; kind: 'import' | 'config' }[] {
    return (
      this.core.st('SELECT file_id, spec, kind FROM imports ORDER BY rowid').all() as Record<string, unknown>[]
    ).map((r) => ({
      fileId: Number(r.file_id),
      spec: String(r.spec),
      kind: r.kind as ImportRow['kind'],
    }));
  }

  /** Replace the whole edge set. */
  replaceEdges(edges: ImportEdge[]): void {
    this.core.tx(() => {
      this.core.st('DELETE FROM edges').run();
      const ins = this.core.st('INSERT OR IGNORE INTO edges (src, dst, kind) VALUES (?, ?, ?)');
      for (const e of edges) ins.run(e.src, e.dst, e.kind);
    });
  }

  edgeCount(): number {
    return Number((this.core.st('SELECT COUNT(*) AS n FROM edges').get() as { n: number }).n);
  }

  /** Every file-to-file import edge. */
  importEdges(): Array<{ src: number; dst: number }> {
    return this.core.st("SELECT src, dst FROM edges WHERE kind = 'import'").all() as Array<{
      src: number;
      dst: number;
    }>;
  }

  /** The files a file imports, by id. */
  importTargets(fileId: number): number[] {
    return (
      this.core.st("SELECT dst FROM edges WHERE src = ? AND kind = 'import' ORDER BY dst").all(fileId) as Array<{
        dst: number;
      }>
    ).map((e) => Number(e.dst));
  }

  /** The next three are parts of replacing or deleting a file: the caller supplies the transaction and the order. */
  deleteEdgesOfFile(fileId: number): void {
    this.core.st('DELETE FROM edges WHERE src = ? OR dst = ?').run(fileId, fileId);
  }

  deleteImportsOfFile(fileId: number): void {
    this.core.st('DELETE FROM imports WHERE file_id = ?').run(fileId);
  }

  insertImports(fileId: number, imports: ImportRow[]): void {
    const imp = this.core.st('INSERT INTO imports (file_id, spec, kind) VALUES (?, ?, ?)');
    for (const i of imports) imp.run(fileId, i.spec, i.kind);
  }

  /** Every import spec, for the leak audit. */
  *importTexts(): Generator<{ path: string; text: string }> {
    for (const r of this.core
      .st('SELECT f.path AS path, i.spec AS text FROM imports i JOIN file_index f ON f.id = i.file_id')
      .iterate() as Iterable<Record<string, unknown>>) {
      yield { path: String(r.path), text: String(r.text) };
    }
  }
}
