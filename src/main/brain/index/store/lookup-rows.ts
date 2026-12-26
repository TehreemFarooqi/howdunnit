import type { PieceKind, StoredPiece } from '../../model/piece';
import { isStringArray, readJsonOr } from '../../model/json';
import type { Entry } from '../../model/entry';
import type { SearchHit } from '../../types';
import type { StoreCore } from './core';
import { LOOKUP_STAMP_KEY } from './stamp';
import type { CallTier, FnInfoRow, SymbolKind, SymbolRow } from './types';

// What the lookup loads into memory, read a slice at a time or file by file: a whole table of a large project in one query
// would hold the process. Test pieces are not looked up.

/**
 * The most texts counted for one word: a word that stands in more tells nothing, and counting it all costs time on a long
 * history. Above the largest count a question met in the projects this was measured on (8,185).
 */
export const COUNT_TEXTS = 10_000;
/** The most of a commit's first line that is read. */
const HEAD_CHARS = 600;

export interface RankedDoc {
  id: number;
  score: number;
}

export class LookupRepo {
  constructor(private readonly core: StoreCore) {}

  /** Changes with every write to what a lookup is loaded from. */
  stamp(): string {
    const r = this.core.st('SELECT value FROM meta WHERE key = ?').get(LOOKUP_STAMP_KEY) as
      { value: string } | undefined;
    return r?.value ?? '';
  }

  private rows(sql: string, ...args: Array<string | number>): Record<string, unknown>[] {
    return this.core.st(sql).all(...args) as Record<string, unknown>[];
  }

  /** Indexed files after `after`, by path, with the hash of their content ('' when there is none). */
  files(after: string, limit: number): Array<{ id: number; rel: string; hash: string }> {
    return this.rows(
      'SELECT i.id, i.rel, f.content_hash AS hash FROM file_index i LEFT JOIN files f ON f.path = i.path WHERE i.rel > ? ORDER BY i.rel LIMIT ?',
      after,
      limit,
    ).map((r) => ({ id: Number(r.id), rel: String(r.rel), hash: String(r.hash ?? '') }));
  }

  /** One file's pieces in file order, without those of tests. */
  pieces(fileId: number, rel: string): StoredPiece[] {
    return this.rows(
      "SELECT id, ord, l0, l1, kind, names, scope, text, hash FROM pieces WHERE file_id = ? AND kind <> 'test' ORDER BY ord",
      fileId,
    ).map((r) => ({
      id: Number(r.id),
      rel,
      ord: Number(r.ord),
      l0: Number(r.l0),
      l1: Number(r.l1),
      kind: r.kind as PieceKind,
      names: readJsonOr(String(r.names), isStringArray, []),
      scope: String(r.scope),
      text: String(r.text),
      hash: String(r.hash),
    }));
  }

  /** One file's pieces of test code: its words are counted apart and it is not looked up. */
  testPieces(fileId: number): Array<{ l0: number; text: string }> {
    return this.rows("SELECT l0, text FROM pieces WHERE file_id = ? AND kind = 'test' ORDER BY ord", fileId).map(
      (r) => ({ l0: Number(r.l0), text: String(r.text) }),
    );
  }

  /** How many documents there are of each kind. Read from the index by kind, without any text. */
  docsByKind(): Map<string, number> {
    return new Map(
      this.rows('SELECT kind, COUNT(*) AS n FROM docs GROUP BY kind').map((r) => [String(r.kind), Number(r.n)]),
    );
  }

  /**
   * True when more than COUNT_TEXTS documents match a full-text query. Asked of the full-text index alone, which stops
   * there: it is the reading of each document's row that takes the time.
   */
  private tooCommon(match: string): boolean {
    const [r] = this.rows(
      'SELECT COUNT(*) AS n FROM (SELECT rowid FROM docs_fts WHERE docs_fts MATCH ? LIMIT ?)',
      match,
      COUNT_TEXTS + 1,
    );
    return Number(r.n) > COUNT_TEXTS;
  }

  /**
   * How many documents of each kind match a full-text query, or null when more match than are counted. Counted by the
   * database: no document is brought over.
   */
  matchingByKind(match: string): Map<string, number> | null {
    if (this.tooCommon(match)) return null;
    return new Map(
      this.rows(
        'SELECT d.kind, COUNT(*) AS n FROM docs_fts CROSS JOIN docs d ON d.id = docs_fts.rowid WHERE docs_fts MATCH ? GROUP BY d.kind',
        match,
      ).map((r) => [String(r.kind), Number(r.n)]),
    );
  }

  /**
   * How many different things of these kinds match: a commit or an entry that is split over several documents counts once,
   * and the kinds named as `together` are counted as one, under the first of them. Null when more match than are counted.
   */
  matchingThings(match: string, kinds: readonly string[], together: readonly string[]): Map<string, number> | null {
    if (this.tooCommon(match)) return null;
    return new Map(
      this.rows(
        `SELECT CASE WHEN d.kind IN (SELECT value FROM json_each(?)) THEN ? ELSE d.kind END AS as_kind,
           COUNT(DISTINCT d.source || char(31) || d.locator) AS n
         FROM docs_fts CROSS JOIN docs d ON d.id = docs_fts.rowid
         WHERE docs_fts MATCH ? AND d.kind IN (SELECT value FROM json_each(?)) GROUP BY as_kind`,
        JSON.stringify(together),
        together[0],
        match,
        JSON.stringify(kinds),
      ).map((r) => [String(r.as_kind), Number(r.n)]),
    );
  }

  /**
   * The best of these kinds for a full-text query, best first, in the order the search of the documents gives: the decision
   * records and everything else apart, so that one pass serves both. Ids only, so that no text is carried through the sort.
   */
  ranked(match: string, kinds: readonly string[], limit: number): { decisions: RankedDoc[]; others: RankedDoc[] } {
    const best = `SELECT id, decision, score FROM found WHERE decision = ? ORDER BY round(score, 1), ts DESC, id LIMIT ?`;
    const rows = this.rows(
      `WITH found AS MATERIALIZED (
         SELECT d.id AS id, d.kind = 'decision' AS decision, d.ts AS ts, bm25(docs_fts) AS score
         FROM docs_fts CROSS JOIN docs d ON d.id = docs_fts.rowid
         WHERE docs_fts MATCH ? AND d.kind IN (SELECT value FROM json_each(?))
       )
       SELECT * FROM (${best}) UNION ALL SELECT * FROM (${best})`,
      match,
      JSON.stringify(kinds),
      1,
      limit,
      0,
      limit,
    );
    const out = { decisions: [] as RankedDoc[], others: [] as RankedDoc[] };
    for (const r of rows) (r.decision ? out.decisions : out.others).push({ id: Number(r.id), score: Number(r.score) });
    return out;
  }

  /** One ranked document, with the hash its text is told apart by. */
  hit({ id, score }: RankedDoc): (SearchHit & { hash: string }) | undefined {
    const [r] = this.rows('SELECT kind, source, locator, ts, text, hash FROM docs WHERE id = ?', id);
    return r
      ? {
          id,
          kind: r.kind as SearchHit['kind'],
          source: String(r.source),
          locator: String(r.locator),
          ts: Number(r.ts),
          text: String(r.text),
          hash: String(r.hash),
          score,
        }
      : undefined;
  }

  /** One file's symbols, settings keys included. */
  symbols(fileId: number): Array<SymbolRow & { id: number }> {
    return this.rows(
      'SELECT id, name, kind, start_line, end_line, depth FROM symbols WHERE file_id = ? ORDER BY start_line, id',
      fileId,
    ).map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      kind: r.kind as SymbolKind,
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
      depth: Number(r.depth),
    }));
  }

  /** One file's functions that belong to a type. */
  methods(fileId: number): FnInfoRow[] {
    return this.rows(
      "SELECT start_line, name, owner, receiver FROM fn_info WHERE file_id = ? AND (owner <> '' OR receiver <> '')",
      fileId,
    ).map((r) => ({
      startLine: Number(r.start_line),
      name: String(r.name),
      owner: String(r.owner),
      receiver: String(r.receiver),
    }));
  }

  callEdges(
    after: number,
    limit: number,
  ): Array<{ row: number; src: number; dst: number; tier: CallTier; line: number }> {
    return this.rows(
      'SELECT rowid AS row, src, dst, tier, line FROM call_edges WHERE rowid > ? ORDER BY rowid LIMIT ?',
      after,
      limit,
    ).map((r) => ({
      row: Number(r.row),
      src: Number(r.src),
      dst: Number(r.dst),
      tier: r.tier as CallTier,
      line: Number(r.line),
    }));
  }

  /** True while the index holds a file of exactly this path. One read through the index on the path. */
  holds(rel: string): boolean {
    return this.core.st('SELECT 1 AS x FROM file_index WHERE rel = ? LIMIT 1').get(rel) !== undefined;
  }

  /** When an indexed file was last changed on disk, as it was read; nothing for a file the index does not hold. */
  mtimeOf(rel: string): number | undefined {
    const r = this.core
      .st('SELECT f.mtime_ms AS at FROM file_index i JOIN files f ON f.path = i.path WHERE i.rel = ?')
      .get(rel) as { at: number } | undefined;
    return r && Number(r.at);
  }

  commitFiles(after: number, limit: number): Array<{ row: number; sha: string; path: string }> {
    return this.rows(
      'SELECT rowid AS row, sha, path FROM commit_files WHERE rowid > ? ORDER BY rowid LIMIT ?',
      after,
      limit,
    ).map((r) => ({ row: Number(r.row), sha: String(r.sha), path: String(r.path) }));
  }

  /** The start of each commit document, which holds its first line. */
  commitHeads(after: number, limit: number): Array<{ row: number; sha: string; text: string }> {
    return this.rows(
      `SELECT id AS row, locator AS sha, substr(text, 1, ${HEAD_CHARS}) AS text FROM docs WHERE source = 'git' AND kind = 'commit' AND id > ? ORDER BY id LIMIT ?`,
      after,
      limit,
    ).map((r) => ({ row: Number(r.row), sha: String(r.sha), text: String(r.text) }));
  }

  entries(after: number, limit: number): Array<Entry & { row: number }> {
    return this.rows(
      'SELECT id, rel, l0, l1, says, asks, how FROM entries WHERE id > ? ORDER BY id LIMIT ?',
      after,
      limit,
    ).map((r) => ({
      row: Number(r.id),
      rel: String(r.rel),
      l0: Number(r.l0),
      l1: Number(r.l1),
      says: String(r.says),
      asks: readJsonOr(String(r.asks), isStringArray, []),
      how: r.how as Entry['how'],
    }));
  }

  /** Each file a model has written about, after `after` by path, with the hash it had then. */
  entryFiles(after: string, limit: number): Array<{ rel: string; hash: string }> {
    return this.rows('SELECT rel, hash FROM entry_files WHERE rel > ? ORDER BY rel LIMIT ?', after, limit).map((r) => ({
      rel: String(r.rel),
      hash: String(r.hash),
    }));
  }
}
