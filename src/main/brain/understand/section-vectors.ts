import { EMBED_DIM, type Embedder } from '../embed/embedder';
import type { Store } from '../index/store';
import { isTopicPage } from './map';

// One vector per section row of the notes, kept in `note_section_vectors`. A section is keyed by its position inside the
// note (as text), not by its name, because two sections of one note can share a name. A vector is current by
// construction: `NoteTree.put`, `remove` and `clear` delete a note's vectors where they delete its section rows, and a vector is stored
// only when the section still has the whole text it was made from: owner title, section name and body.

const BATCH = 16;
const TEXT_CHARS = 1_500;

export interface SectionToEmbed {
  noteId: string;
  /** The section's heading. */
  section: string;
  /** The section's position in its note, as text: the key the vector is stored under. */
  key: string;
  ownerId: string;
  ownerTitle: string;
  body: string;
  /** What is embedded for this section: `sectionText(ownerTitle, section, body)`. */
  text: string;
}

export interface SectionVectorRow {
  noteId: string;
  key: string;
  /** The whole text the vector was made from, as `sectionText` gave it. */
  text: string;
  vec: Float32Array;
}

const VECTOR_BYTES = EMBED_DIM * 4;

/** The text a section is embedded as: the owning topic's title, the section name, then the body; cut to 1,500 characters. */
export function sectionText(ownerTitle: string, section: string, body: string): string {
  return `${ownerTitle}. ${section}.\n${body}`.slice(0, TEXT_CHARS);
}

/** Usable topic pages, each with the topic that owns it (itself). */
function owners(store: Store): Map<string, { id: string; title: string }> {
  const ok = (r: { status: string }): boolean => r.status !== 'failed' && r.status !== 'dropped';
  const topics = new Map<string, { id: string; title: string }>();
  for (const r of store.notes.headers())
    if (ok(r) && isTopicPage(r.kind)) topics.set(r.id, { id: r.id, title: String(r.title) });
  return topics;
}

/** Every section row with its position in its note, in note and position order. */
function sectionRows(store: Store): Array<{ noteId: string; section: string; key: string; body: string }> {
  const rows = store.notes.sectionRows();
  const next = new Map<string, number>();
  return rows.map((r) => {
    const i = next.get(r.noteId) ?? 0;
    next.set(r.noteId, i + 1);
    return { noteId: r.noteId, section: r.section, key: String(i), body: r.body };
  });
}

/** Sections of the notes that should have a vector and do not have a usable one for this model (none, or one of the wrong length): every section row with a non-empty body whose note is a usable topic page. */
export function sectionsWithoutVector(store: Store, model: string): SectionToEmbed[] {
  const own = owners(store);
  const have = new Set(store.vectors.keys(model, VECTOR_BYTES).map((r) => `${r.noteId}\u0000${r.key}`));
  const out: SectionToEmbed[] = [];
  for (const r of sectionRows(store)) {
    const o = own.get(r.noteId);
    if (!o || r.body.trim() === '' || have.has(`${r.noteId}\u0000${r.key}`)) continue;
    out.push({ ...r, ownerId: o.id, ownerTitle: o.title, text: sectionText(o.title, r.section, r.body) });
  }
  return out;
}

const bytesOf = (v: Float32Array): Uint8Array =>
  new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
const vectorOf = (b: Uint8Array): Float32Array =>
  new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

/**
 * Inserts or replaces vectors in one transaction and returns how many were stored. Inside the transaction the text of each
 * row is made again from the current rows (the owner's title now, the section's name and body at that position now) and
 * compared with the text the vector was made from; a row that differs, or whose section or owner no longer exists, is
 * skipped. Throws on a vector whose length is not EMBED_DIM (a programming error).
 */
export function putSectionVectors(store: Store, model: string, rows: readonly SectionVectorRow[]): number {
  for (const r of rows)
    if (r.vec.length !== EMBED_DIM) throw new Error(`A section vector must have ${EMBED_DIM} numbers.`);
  let stored = 0;
  store.atomically(() => {
    const own = owners(store);
    const sections = new Map<string, Array<{ section: string; body: string }>>();
    const sectionsOf = (noteId: string): Array<{ section: string; body: string }> => {
      let s = sections.get(noteId);
      if (!s) {
        s = store.notes.sectionsOfNote(noteId);
        sections.set(noteId, s);
      }
      return s;
    };
    for (const r of rows) {
      const owner = own.get(r.noteId);
      const s = sectionsOf(r.noteId)[Number(r.key)];
      if (!owner || !s || sectionText(owner.title, s.section, s.body) !== r.text) continue;
      store.vectors.put(r.noteId, r.key, model, bytesOf(r.vec));
      stored++;
    }
  });
  return stored;
}

/** Every vector of this model, with its page and the topic that owns that page. Vectors of other models and any of the wrong length are not returned. Only sections of usable pages. */
export function sectionVectors(
  store: Store,
  model: string,
): Array<{ noteId: string; ownerId: string; vec: Float32Array }> {
  const own = owners(store);
  const out: Array<{ noteId: string; ownerId: string; vec: Float32Array }> = [];
  for (const r of store.vectors.vectors(model, VECTOR_BYTES)) {
    const o = own.get(r.noteId);
    if (o) out.push({ noteId: r.noteId, ownerId: o.id, vec: vectorOf(r.vec) });
  }
  return out;
}

/**
 * Every vector of this model with its page and the name of its section. A vector is stored under its section's place on the
 * page (0, 1, ...), counted over the page's rows of the keyword index in their order, so the name is read from there. Only
 * sections of usable pages; a vector whose place has no section row is left out.
 */
export function sectionVectorsNamed(
  store: Store,
  model: string,
): Array<{ noteId: string; section: string; vec: Float32Array }> {
  const own = owners(store);
  const names = new Map<string, string[]>();
  for (const r of store.notes.sectionNames()) {
    const id = r.noteId;
    const list = names.get(id) ?? [];
    list.push(r.section);
    names.set(id, list);
  }
  const out: Array<{ noteId: string; section: string; vec: Float32Array }> = [];
  for (const r of store.vectors.namedRows(model, VECTOR_BYTES)) {
    const id = r.noteId;
    const name = names.get(id)?.[Number(r.key)];
    if (own.has(id) && name !== undefined) out.push({ noteId: id, section: name, vec: vectorOf(r.vec) });
  }
  return out;
}

/** Deletes vectors of any other model. */
export function dropOtherSectionVectors(store: Store, model: string): void {
  store.vectors.dropOtherModels(model);
}

export interface SyncResult {
  embedded: number;
  /** Sections that were listed and are not stored: those after a stop, or after a failure. 0 for a sync that ran to the end, and when a failure came before the listing. */
  left: number;
  stopped: boolean;
  /** Set (true) when an error ended the sync; absent otherwise. */
  failed?: true;
}

/**
 * Embeds every section that lacks a vector (kind 'passage') and stores it, in batches of 16 sections per transaction.
 * Before each batch `shouldStop()` is asked; true ends the sync with what is stored so far. Also drops vectors of other
 * models first. Never rejects: any error (the embedder rejects, a busy or snapshot error from another connection, a closed
 * store), also in the calls before the first batch, ends the sync with `failed: true`; what earlier batches stored is kept
 * and `left` is the number of listed sections not stored. It is safe while pages are being rewritten, because each batch
 * is stored by a transaction that re-reads the current rows and compares the text (a vector made from text that has since
 * changed is not stored, and its section stays lacking). Two syncs at once on the same index may both embed the same
 * sections; the result is still correct, since the later write replaces the earlier one with an equal vector.
 */
export async function syncSectionVectors(
  store: Store,
  embedder: Embedder,
  opts: { shouldStop?: () => boolean } = {},
): Promise<SyncResult> {
  let embedded = 0;
  let listed = 0;
  try {
    dropOtherSectionVectors(store, embedder.model);
    const todo = sectionsWithoutVector(store, embedder.model);
    listed = todo.length;
    for (let at = 0; at < todo.length; at += BATCH) {
      if (opts.shouldStop?.()) return { embedded, left: todo.length - at, stopped: true };
      const rows: SectionVectorRow[] = [];
      for (const s of todo.slice(at, at + BATCH))
        rows.push({ noteId: s.noteId, key: s.key, text: s.text, vec: await embedder.embed(s.text, 'passage') });
      embedded += putSectionVectors(store, embedder.model, rows);
    }
    return { embedded, left: 0, stopped: false };
  } catch {
    return { embedded, left: Math.max(0, listed - embedded), stopped: false, failed: true };
  }
}

/**
 * True when no section lacks a vector for this model and at least one vector exists. Answered without reading section
 * bodies into JS or decoding any vector: the usable notes come from the notes table, and the lacking sections from one query that
 * numbers each note's section rows (the key of a vector) and looks for a vector of the right byte length.
 */
export function sectionVectorsComplete(store: Store, model: string): boolean {
  const own = owners(store);
  if (store.vectors.lackingNoteIds(model, VECTOR_BYTES).some((id) => own.has(id))) return false;
  return store.vectors.noteIdsWith(model, VECTOR_BYTES).some((id) => own.has(id));
}
