import type { Entry } from '../../model/entry';
import { isStringArray, readJsonOr } from '../../model/json';
import type { StoreCore } from './core';
import { touchLookup } from './stamp';

const SELECT = 'SELECT rel, l0, l1, says, asks, how FROM entries';

const UNREAD = `FROM file_index i LEFT JOIN files f ON f.path = i.path
  WHERE EXISTS (SELECT 1 FROM pieces p WHERE p.file_id = i.id AND p.kind <> 'test')
    AND NOT EXISTS (SELECT 1 FROM entry_files e WHERE e.rel = i.rel AND e.hash = COALESCE(f.content_hash, ''))`;

const fromRow = (r: Record<string, unknown>): Entry => ({
  rel: String(r.rel),
  l0: Number(r.l0),
  l1: Number(r.l1),
  says: String(r.says),
  asks: readJsonOr(String(r.asks), isStringArray, []),
  how: r.how as Entry['how'],
});

/** The sentences and questions about places in files, and the content hash each file had when a model wrote its sentences. */
export class EntryRepo {
  constructor(private readonly core: StoreCore) {}

  private insert(entries: readonly Entry[]): void {
    const ins = this.core.st('INSERT INTO entries (rel, l0, l1, says, asks, how) VALUES (?, ?, ?, ?, ?, ?)');
    for (const e of entries) ins.run(e.rel, e.l0, e.l1, e.says, JSON.stringify(e.asks), e.how);
  }

  /** The model's sentences for these files take the place of its earlier ones, and each file records the hash it was read at. */
  put(files: ReadonlyArray<{ rel: string; hash: string }>, entries: readonly Entry[]): void {
    this.core.tx(() => {
      const drop = this.core.st("DELETE FROM entries WHERE rel = ? AND how = 'model'");
      const stamp = this.core.st('INSERT OR REPLACE INTO entry_files (rel, hash) VALUES (?, ?)');
      const read = this.core.st('DELETE FROM entry_left_out WHERE rel = ?');
      for (const f of files) {
        drop.run(f.rel);
        stamp.run(f.rel, f.hash);
        read.run(f.rel);
      }
      this.insert(entries);
      touchLookup(this.core);
    });
  }

  /**
   * Puts files the model could not be given on record. Each is stamped as read by `put`, so it counts as gone through, and
   * is asked about again when its content changes.
   */
  leaveOut(files: ReadonlyArray<{ rel: string; hash: string }>): void {
    this.core.tx(() => {
      const record = this.core.st('INSERT OR REPLACE INTO entry_left_out (rel, hash) VALUES (?, ?)');
      for (const f of files) record.run(f.rel, f.hash);
    });
  }

  /** How many files are on record as left out at their present content. */
  leftOutCount(): number {
    const row = this.core
      .st(
        `SELECT COUNT(DISTINCT i.rel) AS n FROM entry_left_out l JOIN file_index i ON i.rel = l.rel
         LEFT JOIN files f ON f.path = i.path WHERE l.hash = COALESCE(f.content_hash, '')`,
      )
      .get() as { n: number };
    return Number(row.n);
  }

  /** What programs found takes the place of everything they found before. */
  replaceProgram(entries: readonly Entry[]): void {
    this.core.tx(() => {
      this.core.st("DELETE FROM entries WHERE how = 'program'").run();
      this.insert(entries);
      touchLookup(this.core);
    });
  }

  removeOfFile(rel: string): void {
    this.core.tx(() => {
      const gone = Number(this.core.st('DELETE FROM entries WHERE rel = ?').run(rel).changes);
      const read = Number(this.core.st('DELETE FROM entry_files WHERE rel = ?').run(rel).changes);
      this.core.st('DELETE FROM entry_left_out WHERE rel = ?').run(rel);
      if (gone + read > 0) touchLookup(this.core);
    });
  }

  all(): Entry[] {
    return (this.core.st(`${SELECT} ORDER BY id`).all() as Record<string, unknown>[]).map(fromRow);
  }

  ofFile(rel: string): Entry[] {
    return (this.core.st(`${SELECT} WHERE rel = ? ORDER BY id`).all(rel) as Record<string, unknown>[]).map(fromRow);
  }

  /** True while a file with a piece outside tests has no sentences for its present content. */
  someUnread(): boolean {
    return this.core.st(`SELECT 1 AS x ${UNREAD} LIMIT 1`).get() !== undefined;
  }

  /** How many files have a piece outside tests and no sentences for their present content. */
  unreadCount(): number {
    return Number((this.core.st(`SELECT COUNT(*) AS n ${UNREAD}`).get() as { n: number }).n);
  }

  /** Each file a model has written about, with the hash it had then. */
  fileHashes(): Map<string, string> {
    const rows = this.core.st('SELECT rel, hash FROM entry_files').all() as Array<{ rel: string; hash: string }>;
    return new Map(rows.map((r) => [String(r.rel), String(r.hash)]));
  }
}
