import type { StoreCore } from './core';

/**
 * The vector of each section of the project notes, in `note_section_vectors`. A section is keyed by its position inside its note (as
 * text). `bytes` is the length a vector must have, passed by the caller so the store never loads the embedder module.
 */
export class SectionVectorRepo {
  constructor(private readonly core: StoreCore) {}

  /** The notes and section keys that have a vector of this model and length. */
  keys(model: string, bytes: number): Array<{ noteId: string; key: string }> {
    return (
      this.core
        .st('SELECT note_id, section FROM note_section_vectors WHERE model = ? AND length(vec) = ?')
        .all(model, bytes) as Array<{ note_id: string; section: string }>
    ).map((r) => ({
      noteId: String(r.note_id),
      key: String(r.section),
    }));
  }

  vectors(model: string, bytes: number): Array<{ noteId: string; vec: Uint8Array }> {
    return (
      this.core
        .st('SELECT note_id, vec FROM note_section_vectors WHERE model = ? AND length(vec) = ?')
        .all(model, bytes) as Array<{ note_id: string; vec: Uint8Array }>
    ).map((r) => ({
      noteId: String(r.note_id),
      vec: r.vec,
    }));
  }

  namedRows(model: string, bytes: number): Array<{ noteId: string; key: string; vec: Uint8Array }> {
    return (
      this.core
        .st('SELECT note_id, section, vec FROM note_section_vectors WHERE model = ? AND length(vec) = ?')
        .all(model, bytes) as Array<{ note_id: string; section: string; vec: Uint8Array }>
    ).map((r) => ({
      noteId: String(r.note_id),
      key: String(r.section),
      vec: r.vec,
    }));
  }

  put(noteId: string, key: string, model: string, vec: Uint8Array): void {
    this.core
      .st('INSERT OR REPLACE INTO note_section_vectors (note_id, section, model, vec) VALUES (?, ?, ?, ?)')
      .run(noteId, key, model, vec);
  }

  /** Deletes vectors of any other model. */
  dropOtherModels(model: string): void {
    this.core.st('DELETE FROM note_section_vectors WHERE model <> ?').run(model);
  }

  /** The notes with a section row that has a body and no vector of this model and length (one query numbers each note's section rows, the key of a vector). */
  lackingNoteIds(model: string, bytes: number): string[] {
    const lacking = this.core
      .st(
        `SELECT DISTINCT s.note_id AS note_id FROM (
         SELECT note_id, row_number() OVER (PARTITION BY note_id ORDER BY rowid) - 1 AS k, trim(body, char(9, 10, 11, 12, 13, 32)) <> '' AS filled FROM note_sections_fts
       ) s LEFT JOIN note_section_vectors v ON v.note_id = s.note_id AND v.section = CAST(s.k AS TEXT) AND v.model = ? AND length(v.vec) = ?
       WHERE s.filled = 1 AND v.note_id IS NULL`, // SQL trim removes fewer characters than JavaScript trim; safe because `sectionsOf` trims each body in JavaScript before it is stored, so a stored body is empty or starts and ends with a non-space character
      )
      .all(model, bytes) as Array<{ note_id: string }>;
    return lacking.map((r) => String(r.note_id));
  }

  noteIdsWith(model: string, bytes: number): string[] {
    return (
      this.core
        .st('SELECT DISTINCT note_id FROM note_section_vectors WHERE model = ? AND length(vec) = ?')
        .all(model, bytes) as Array<{ note_id: string }>
    ).map((r) => String(r.note_id));
  }

  deleteOfNote(noteId: string): void {
    this.core.st('DELETE FROM note_section_vectors WHERE note_id = ?').run(noteId);
  }

  deleteAll(): void {
    this.core.st('DELETE FROM note_section_vectors').run();
  }
}
