import type { StoreCore } from './core';
import { touchLookup } from './stamp';

/** A file a paragraph of the guide rests on, with the content hash it had when the paragraph was written. */
export interface Anchor {
  noteId: string;
  para: number;
  rel: string;
  hash: string;
}

const SELECT = 'SELECT note_id, para, rel, hash FROM guide_anchors';

const fromRow = (r: Record<string, unknown>): Anchor => ({
  noteId: String(r.note_id),
  para: Number(r.para),
  rel: String(r.rel),
  hash: String(r.hash),
});

/**
 * The anchors of the guide's paragraphs. They stay when a file goes: a paragraph whose file is gone or changed is one to
 * write again, and the anchor is what shows it. They go with their note.
 */
export class AnchorRepo {
  constructor(private readonly core: StoreCore) {}

  replaceOfNote(noteId: string, anchors: ReadonlyArray<Omit<Anchor, 'noteId'>>): void {
    this.core.tx(() => {
      this.core.st('DELETE FROM guide_anchors WHERE note_id = ?').run(noteId);
      const ins = this.core.st('INSERT OR REPLACE INTO guide_anchors (note_id, para, rel, hash) VALUES (?, ?, ?, ?)');
      for (const a of anchors) ins.run(noteId, a.para, a.rel, a.hash);
      touchLookup(this.core);
    });
  }

  deleteOfNote(noteId: string): void {
    this.core.st('DELETE FROM guide_anchors WHERE note_id = ?').run(noteId);
    touchLookup(this.core);
  }

  deleteAll(): void {
    this.core.st('DELETE FROM guide_anchors').run();
    touchLookup(this.core);
  }

  ofNote(noteId: string): Anchor[] {
    return (
      this.core.st(`${SELECT} WHERE note_id = ? ORDER BY para, rel`).all(noteId) as Record<string, unknown>[]
    ).map(fromRow);
  }

  all(): Anchor[] {
    return (this.core.st(`${SELECT} ORDER BY note_id, para, rel`).all() as Record<string, unknown>[]).map(fromRow);
  }
}
