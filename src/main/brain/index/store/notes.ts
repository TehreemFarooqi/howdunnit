import { readJsonOr } from '../../model/json';
import { isFtsQueryError, type StoreCore } from './core';
import type { FileRepo } from './files';
import type { MetaRepo } from './meta';
import type { SectionVectorRepo } from './section-vectors';
import type { AnchorRepo } from './anchors';
import { touchLookup } from './stamp';
import { matchQuery } from '../../model/text';
import type { CatalogueEntry, HistoryLink, NewNote, NoteKind, NoteLink, NoteNode } from '../../model/note';

const COLS = 'id, kind, parent, title, text, links, related, history, status, model, updated_at, stale_at';

function fromRow(r: Record<string, unknown>): NoteNode {
  const json = <T>(v: unknown): T[] => readJsonOr<T[]>(v, Array.isArray, []);
  return {
    id: String(r.id),
    kind: r.kind as NoteKind,
    parent: r.parent === null || r.parent === undefined ? null : String(r.parent),
    title: String(r.title),
    text: String(r.text),
    links: json<NoteLink>(r.links),
    related: json<string>(r.related),
    history: json<HistoryLink>(r.history),
    status: String(r.status),
    model: String(r.model),
    updatedAt: Number(r.updated_at),
    staleAt: r.stale_at === null || r.stale_at === undefined ? null : Number(r.stale_at),
  };
}

/** The pages of the project notes with their keyword rows, section rows and file snapshots. Text here is already validated by the writer; this only stores it. */
export class NoteRepo {
  constructor(
    private readonly core: StoreCore,
    private readonly files: FileRepo,
    private readonly meta: MetaRepo,
    private readonly vectors: SectionVectorRepo,
    private readonly anchors: AnchorRepo,
  ) {}

  get(id: string): NoteNode | undefined {
    const r = this.core.st(`SELECT ${COLS} FROM notes WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return r ? fromRow(r) : undefined;
  }

  children(id: string): NoteNode[] {
    return (
      this.core.st(`SELECT ${COLS} FROM notes WHERE parent = ? ORDER BY id`).all(id) as Record<string, unknown>[]
    ).map(fromRow);
  }

  /**
   * Writes a note with its section rows, and drops the vectors of the note, in
   * one transaction and in the order below: the rowid order of the section rows is the key of a vector. `snapshotOf` null keeps
   * the file snapshot; a list replaces it with the hash of each listed file now, or in `hashes` where that is given (a file with no
   * hash gets no row).
   */
  put(
    n: NewNote,
    w: {
      now: number;
      vocabulary: string;
      sections: ReadonlyArray<{ section: string; body: string }>;
      snapshotOf: readonly string[] | null;
      hashes?: ReadonlyMap<string, string>;
    },
  ): void {
    const { core } = this;
    core.tx(() => {
      core
        .st(
          `INSERT INTO notes (id, kind, parent, title, text, links, related, history, status, model, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, parent = excluded.parent, title = excluded.title,
             text = excluded.text, links = excluded.links, related = excluded.related, history = excluded.history, status = excluded.status,
             model = excluded.model, updated_at = excluded.updated_at, stale_at = NULL`,
        )
        .run(
          n.id,
          n.kind,
          n.parent ?? null,
          n.title,
          n.text,
          JSON.stringify(n.links),
          JSON.stringify(n.related),
          JSON.stringify(n.history ?? []),
          n.status,
          n.model,
          w.now,
        );
      core.st('DELETE FROM note_sections_fts WHERE note_id = ?').run(n.id);
      this.vectors.deleteOfNote(n.id);
      const sec = core.st(
        'INSERT INTO note_sections_fts (note_id, section, title, aliases, body) VALUES (?, ?, ?, ?, ?)',
      );
      for (const s of w.sections) sec.run(n.id, s.section, n.title, w.vocabulary, s.body);
      touchLookup(core);
      if (w.snapshotOf === null) return;
      // The snapshot: the hash of every listed file as it is now. A file that is not indexed has no hash and no row.
      core.st('DELETE FROM note_files WHERE note_id = ?').run(n.id);
      const snap = core.st('INSERT OR REPLACE INTO note_files (note_id, rel, hash) VALUES (?, ?, ?)');
      for (const rel of w.snapshotOf) {
        const hash = w.hashes ? (w.hashes.get(rel) ?? null) : this.files.fileHash(rel);
        if (hash !== null) snap.run(n.id, rel, hash);
      }
    });
  }

  snapshot(id: string): Array<{ rel: string; hash: string }> {
    return (
      this.core.st('SELECT rel, hash FROM note_files WHERE note_id = ? ORDER BY rel').all(id) as Array<{
        rel: string;
        hash: string;
      }>
    ).map((r) => ({ rel: String(r.rel), hash: String(r.hash) }));
  }

  setStatus(id: string, status: string, staleAt: number | null): void {
    this.core.tx(() => {
      this.core.st('UPDATE notes SET status = ?, stale_at = ? WHERE id = ?').run(status, staleAt, id);
      touchLookup(this.core);
    });
  }

  /** One note with its rows and vectors. Nothing happens for a note that does not exist. */
  removeOne(id: string): void {
    if (this.core.st('SELECT 1 FROM notes WHERE id = ?').get(id) === undefined) return;
    this.core.st('DELETE FROM note_sections_fts WHERE note_id = ?').run(id);
    this.vectors.deleteOfNote(id);
    this.core.st('DELETE FROM note_files WHERE note_id = ?').run(id);
    this.anchors.deleteOfNote(id); // marks the lookup out of date too
    this.core.st('DELETE FROM notes WHERE id = ?').run(id);
  }

  /** Every note with its rows and vectors, and every meta key that starts with one of the prefixes. */
  clearAll(metaPrefixes: readonly string[]): void {
    this.core.tx(() => {
      this.core.st('DELETE FROM note_sections_fts').run();
      this.vectors.deleteAll();
      this.core.st('DELETE FROM note_files').run();
      this.anchors.deleteAll();
      for (const prefix of metaPrefixes) this.meta.deleteKeysStartingWith(prefix);
      this.core.st('DELETE FROM notes').run();
    });
  }

  count(): number {
    return Number((this.core.st('SELECT COUNT(*) AS n FROM notes').get() as { n: number }).n);
  }

  /** Every note without its text, for lists and for lookups. */
  catalogue(): CatalogueEntry[] {
    return (
      this.core.st('SELECT id, kind, title, status, updated_at FROM notes ORDER BY kind, id').all() as Record<
        string,
        unknown
      >[]
    ).map((r) => ({
      id: String(r.id),
      kind: r.kind as NoteKind,
      title: String(r.title),
      status: String(r.status),
      updatedAt: Number(r.updated_at),
    }));
  }

  headers(): Array<{ id: string; kind: string; parent: string | null; title: string; status: string }> {
    return this.core.st('SELECT id, kind, parent, title, status FROM notes').all() as Array<{
      id: string;
      kind: string;
      parent: string | null;
      title: string;
      status: string;
    }>;
  }

  /** Every section row in note and position order. */
  sectionRows(): Array<{ noteId: string; section: string; body: string }> {
    return (
      this.core.st('SELECT note_id, section, body FROM note_sections_fts ORDER BY rowid').all() as Array<{
        note_id: string;
        section: string;
        body: string;
      }>
    ).map((r) => ({
      noteId: String(r.note_id),
      section: String(r.section),
      body: String(r.body),
    }));
  }

  sectionsOfNote(noteId: string): Array<{ section: string; body: string }> {
    return (
      this.core
        .st('SELECT section, body FROM note_sections_fts WHERE note_id = ? ORDER BY rowid')
        .all(noteId) as Array<{ section: string; body: string }>
    ).map((r) => ({
      section: String(r.section),
      body: String(r.body),
    }));
  }

  sectionNames(): Array<{ noteId: string; section: string }> {
    return (
      this.core.st('SELECT note_id, section FROM note_sections_fts ORDER BY rowid').all() as Array<{
        note_id: string;
        section: string;
      }>
    ).map((r) => ({
      noteId: String(r.note_id),
      section: String(r.section),
    }));
  }

  /** The ids of the notes that have at least one row in the section index. A note with no sections has none. */
  noteIdsWithSections(): Set<string> {
    return new Set(
      (this.core.st('SELECT DISTINCT note_id FROM note_sections_fts').all() as Array<{ note_id: string }>).map((r) =>
        String(r.note_id),
      ),
    );
  }

  /** BM25 over the sections of the notes: title and everyday words weigh more than the body. The weights follow the table's column order, and the two UNINDEXED columns come first, so they get 0.0. Any text is safe as input. */
  searchSections(match: string, k: number): Array<{ noteId: string; section: string; score: number }> {
    const q = matchQuery(match);
    if (!q) return [];
    try {
      const rows = this.core
        .st(
          `SELECT note_id, section, bm25(note_sections_fts, 0.0, 0.0, 4.0, 4.0, 1.0) AS score
         FROM note_sections_fts WHERE note_sections_fts MATCH ? ORDER BY score, rowid LIMIT ?`,
        )
        .all(q, Math.max(1, Math.min(100, Math.trunc(k)))) as Array<Record<string, unknown>>;
      return rows.map((r) => ({ noteId: String(r.note_id), section: String(r.section), score: Number(r.score) }));
    } catch (err) {
      if (isFtsQueryError(err)) return [];
      throw err;
    }
  }
}
