import { readJsonOr, isStringArray } from '../../model/json';
import { pieceText, type Piece, type PieceKind, type StoredPiece } from '../../model/piece';
import type { StoreCore } from './core';
import { textHash } from './hash';
import { touchLookup } from './stamp';

const SELECT =
  'SELECT p.id, f.rel, p.ord, p.l0, p.l1, p.kind, p.names, p.scope, p.text, p.hash FROM pieces p JOIN file_index f ON f.id = p.file_id';

const fromRow = (r: Record<string, unknown>): StoredPiece => ({
  id: Number(r.id),
  rel: String(r.rel),
  ord: Number(r.ord),
  l0: Number(r.l0),
  l1: Number(r.l1),
  kind: r.kind as PieceKind,
  names: readJsonOr(String(r.names), isStringArray, []),
  scope: String(r.scope),
  text: String(r.text),
  hash: String(r.hash),
});

/** The pieces of the indexed files. They are written with their file's row (file-table.ts), from text already redacted. */
export class PieceRepo {
  constructor(private readonly core: StoreCore) {}

  replaceOfFile(fileId: number, rel: string, pieces: readonly Piece[]): void {
    this.core.tx(() => {
      this.deleteOfFile(fileId);
      const ins = this.core.st(
        'INSERT INTO pieces (file_id, ord, l0, l1, kind, names, scope, text, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const p of pieces)
        ins.run(
          fileId,
          p.ord,
          p.l0,
          p.l1,
          p.kind,
          JSON.stringify(p.names),
          p.scope,
          p.text,
          textHash(pieceText(rel, p)),
        );
      if (pieces.length) touchLookup(this.core);
    });
  }

  deleteOfFile(fileId: number): void {
    if (Number(this.core.st('DELETE FROM pieces WHERE file_id = ?').run(fileId).changes) > 0) touchLookup(this.core);
  }

  /** One file's pieces (by project-relative path), in file order. */
  ofFile(rel: string): StoredPiece[] {
    return (this.core.st(`${SELECT} WHERE f.rel = ? ORDER BY p.ord`).all(rel) as Record<string, unknown>[]).map(
      fromRow,
    );
  }

  /** Every piece, by file path and then file order. */
  all(): StoredPiece[] {
    return (this.core.st(`${SELECT} ORDER BY f.rel, p.ord`).all() as Record<string, unknown>[]).map(fromRow);
  }
}
