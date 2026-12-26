import type { Store } from '../index/store';
import {
  GUIDE_DECLINED_KEY,
  GUIDE_DUE_KEY,
  GUIDE_GONE_KEY,
  GUIDE_HELD_KEY,
  GUIDE_KEYS_KEY,
  GUIDE_ROOM_KEY,
  GUIDE_UNREWRITTEN_KEY,
} from './guide/kept';
import type { CatalogueEntry, NewNote, NoteNode } from '../model/note';

// The notes tree: one `system` page (how the system works) with the pages of the functionalities and the settings page under it. Notes live in the project's index file, so deleting the index deletes them. Text here is already validated
// and redacted by the writer; this file only stores and navigates it.

const MAX_DEPTH = 32;

/** The "Everyday words" and "Said in meetings" sections of a note: how people say it in a meeting. They are searched with more weight than the body. */
export function vocabularyOf(text: string): string {
  const lines = text.split(/\r?\n/);
  // Each section is trimmed on its own, so two sections join with one newline.
  const parts: string[] = [];
  let cur: string[] = [];
  let open = false;
  for (const l of lines) {
    if (/^#{1,6}\s/.test(l)) {
      if (open) parts.push(cur.join('\n').trim());
      cur = [];
      open = /^#{1,6}\s*(everyday words|said in meetings)\b/i.test(l);
      continue;
    }
    if (open) cur.push(l);
  }
  if (open) parts.push(cur.join('\n').trim());
  return parts.filter(Boolean).join('\n');
}

/**
 * The `##` sections of a note: heading text and the lines under it, up to the next `##` or `#`. Text before the first heading is the
 * lead of a page (it has no heading) and is the section "Summary". A note with no `##` is one section.
 */
export function sectionsOf(text: string, fallback: string): Array<{ section: string; body: string }> {
  const out: Array<{ section: string; body: string }> = [];
  let cur: { section: string; lines: string[] } | null = null;
  const lead: string[] = [];
  let headed = false;
  let fence = false;
  for (const l of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const h = fence ? null : /^(#{1,2})\s+(.*?)\s*#*\s*$/.exec(l);
    if (h) {
      headed = true;
      if (cur) out.push({ section: cur.section, body: cur.lines.join('\n').trim() });
      cur = h[1] === '##' ? { section: h[2], lines: [] } : null;
      continue;
    }
    if (cur) cur.lines.push(l);
    else if (!headed) lead.push(l);
  }
  if (cur) out.push({ section: cur.section, body: cur.lines.join('\n').trim() });
  const first = lead.join('\n').trim();
  if (out.length > 0 && first !== '') out.unshift({ section: 'Summary', body: first });
  return out.length > 0 ? out : [{ section: fallback, body: text.trim() }];
}

export class NoteTree {
  constructor(private readonly store: Store) {}

  node(id: string): NoteNode | undefined {
    return this.store.notes.get(id);
  }

  children(id: string): NoteNode[] {
    return this.store.notes.children(id);
  }

  /** The notes this one names as related; a name with no note is skipped. */
  related(id: string): NoteNode[] {
    const n = this.node(id);
    if (!n) return [];
    return n.related.map((r) => this.node(r)).filter((x): x is NoteNode => x !== undefined);
  }

  /** The node first, then each parent up to the root. Stops at a cycle. */
  pathToRoot(id: string): NoteNode[] {
    const out: NoteNode[] = [];
    const seen = new Set<string>();
    let cur = this.node(id);
    while (cur && !seen.has(cur.id) && out.length < MAX_DEPTH) {
      out.push(cur);
      seen.add(cur.id);
      cur = cur.parent ? this.node(cur.parent) : undefined;
    }
    return out;
  }

  /** Insert or replace a node. `history` is stored as given; absent means []. `keepSnapshot` leaves the snapshot as it was. `writtenFrom` names the files the page was written from; they are snapshotted with the linked files. `hashes` gives the hash each file had when the text was written, where that is not now. */
  put(
    n: NewNote,
    now = Date.now(),
    opts: { keepSnapshot?: boolean; writtenFrom?: readonly string[]; hashes?: ReadonlyMap<string, string> } = {},
  ): void {
    const { store } = this;
    store.atomically(() => {
      // The words people use for it in a meeting: the map's aliases of the page's topic, after what the page says itself in its own sections.
      const topic = store.topics.get(n.id);
      const vocabulary = [vocabularyOf(n.text), ...(topic?.aliases ?? [])].filter((v) => v.trim() !== '').join('\n');
      // The snapshot covers every linked file and every file the page was written from.
      store.notes.put(n, {
        now: Math.trunc(now),
        vocabulary,
        sections: sectionsOf(n.text, n.title),
        snapshotOf: opts.keepSnapshot
          ? null
          : [...new Set([...n.links.map((l) => l.path), ...(opts.writtenFrom ?? [])])],
        ...(opts.hashes ? { hashes: opts.hashes } : {}),
      });
    });
  }

  /** The hash of each linked file and each file the page was written from, as it was when the note was stored (empty when none of them has a hash). */
  snapshot(id: string): Array<{ rel: string; hash: string }> {
    return this.store.notes.snapshot(id);
  }

  /** Set a note's status ('ok', 'stale', 'dropped'). `stale_at` records when a refresh marked it; the written date is untouched. */
  setStatus(id: string, status: string, now = Date.now()): void {
    const at = status === 'stale' || status === 'dropped' ? Math.trunc(now) : null;
    this.store.notes.setStatus(id, status, at);
  }

  /** Insert a node under an existing parent. */
  attachChild(parentId: string, child: NewNote, now = Date.now()): void {
    if (!this.node(parentId)) throw new Error('The parent note does not exist.');
    this.put({ ...child, parent: parentId }, now);
  }

  /** Remove a node and everything under it. */
  remove(id: string): void {
    const doomed: string[] = [];
    const queue = [id];
    while (queue.length && doomed.length < 10_000) {
      const cur = queue.shift()!;
      if (doomed.includes(cur)) continue;
      doomed.push(cur);
      for (const c of this.children(cur)) queue.push(c.id);
    }
    this.store.atomically(() => {
      for (const d of doomed) this.store.notes.removeOne(d);
    });
  }

  /** Remove every note. */
  clear(): void {
    this.store.notes.clearAll([
      GUIDE_HELD_KEY,
      GUIDE_DUE_KEY,
      GUIDE_KEYS_KEY,
      GUIDE_GONE_KEY,
      GUIDE_ROOM_KEY,
      GUIDE_DECLINED_KEY,
      GUIDE_UNREWRITTEN_KEY,
    ]);
  }

  count(): number {
    return this.store.notes.count();
  }

  /** Every note without its text, for lists and for lookups. */
  catalogue(): CatalogueEntry[] {
    return this.store.notes.catalogue();
  }
}
