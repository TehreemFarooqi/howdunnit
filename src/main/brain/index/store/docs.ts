import { isFtsQueryError, type StoreCore } from './core';
import type { DocKind, NewDoc, SearchHit } from '../../types';
import { OFF_BRANCH_LIKE, offBranchOf } from '../commit-branch';
import { TITLE_LOCATOR_LIKE, sessionTitleOf } from '../doc-text';
import { docHash } from './hash';

/** Documents with their full-text search, the commit file table, and what is read back from them. */
export class DocRepo {
  constructor(private readonly core: StoreCore) {}

  /** Replace the table of files each commit changed (paths relative to the project, forward slashes). */
  replaceCommitFiles(rows: Array<{ sha: string; path: string }>): void {
    this.core.tx(() => this.writeCommitFiles(rows));
  }

  private writeCommitFiles(rows: Array<{ sha: string; path: string }>): void {
    this.core.db.exec('DELETE FROM commit_files');
    const ins = this.core.st('INSERT OR IGNORE INTO commit_files (sha, path) VALUES (?, ?)');
    for (const r of rows) ins.run(r.sha, r.path.replaceAll('\\', '/'));
  }

  /**
   * Replace every document from one source in a single transaction. Docs are filed under `source`, so none can be
   * orphaned. Given `commitFiles`, the commit file table is replaced in the same transaction.
   */
  replaceSource(source: string, docs: NewDoc[], commitFiles?: Array<{ sha: string; path: string }>): void {
    this.core.tx(() => {
      if (commitFiles) this.writeCommitFiles(commitFiles);
      this.core.st('DELETE FROM docs WHERE source = ?').run(source);
      const ins = this.core.st(
        'INSERT INTO docs (kind, source, locator, ts, text, hash, l0, l1) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const d of docs) {
        const m = /^L(\d+)-(\d+)$/.exec(d.locator);
        ins.run(
          d.kind,
          source,
          d.locator,
          Math.trunc(d.ts),
          d.text,
          docHash(d.text),
          m ? Number(m[1]) : null,
          m ? Number(m[2]) : null,
        );
      }
    });
  }

  deleteSource(source: string): void {
    this.core.tx(() => {
      this.core.st('DELETE FROM docs WHERE source = ?').run(source);
      this.core.st('DELETE FROM exchanges WHERE source = ?').run(source);
    });
  }

  count(kind?: DocKind): number {
    const row = (
      kind
        ? this.core.st('SELECT COUNT(*) AS n FROM docs WHERE kind = ?').get(kind)
        : this.core.st('SELECT COUNT(*) AS n FROM docs').get()
    ) as { n: number };
    return Number(row.n);
  }

  /** How many distinct locators (e.g. commit SHAs) documents of this kind have. */
  distinctLocators(kind: DocKind): number {
    return Number(
      (this.core.st('SELECT COUNT(DISTINCT locator) AS n FROM docs WHERE kind = ?').get(kind) as { n: number }).n,
    );
  }

  /**
   * BM25 ranking; near-equal scores go to the newer document; duplicates collapse to their best-ranked copy.
   * `kinds` limits the search to those document kinds.
   */
  search(match: string, k: number, kinds?: DocKind[]): SearchHit[] {
    let rows: Record<string, unknown>[];
    try {
      rows = this.core
        .st(
          `SELECT d.id, d.kind, d.source, d.locator, d.ts, d.text, d.hash, bm25(docs_fts) AS score
         FROM docs_fts JOIN docs d ON d.id = docs_fts.rowid
         WHERE docs_fts MATCH ? ${kinds?.length ? 'AND d.kind IN (SELECT value FROM json_each(?))' : ''}
         ORDER BY round(bm25(docs_fts), 1), d.ts DESC, d.id ASC
         LIMIT ?`,
        )
        .all(match, ...(kinds?.length ? [JSON.stringify(kinds)] : []), k * 3) as Record<string, unknown>[];
    } catch (err) {
      if (isFtsQueryError(err)) return [];
      throw err;
    }
    const seen = new Set<string>();
    const hits: SearchHit[] = [];
    for (const r of rows) {
      const hash = String(r.hash);
      if (seen.has(hash)) continue;
      seen.add(hash);
      hits.push({
        id: Number(r.id),
        kind: r.kind as DocKind,
        source: String(r.source),
        locator: String(r.locator),
        ts: Number(r.ts),
        text: String(r.text),
        score: Number(r.score),
      });
      if (hits.length === k) break;
    }
    return hits;
  }

  /** The documents stored from one source. */
  docsOf(source: string): NewDoc[] {
    return (
      this.core.st('SELECT kind, locator, ts, text FROM docs WHERE source = ? ORDER BY id').all(source) as Record<
        string,
        unknown
      >[]
    ).map((r) => ({
      kind: r.kind as DocKind,
      source,
      locator: String(r.locator),
      ts: Number(r.ts),
      text: String(r.text),
    }));
  }

  /** The code chunk before and the one after a code hit in the same file, by line order (index only; either may be missing). */
  codeNeighbours(hit: { source: string; locator: string }): SearchHit[] {
    const here = this.core
      .st("SELECT l0, l1 FROM docs WHERE source = ? AND kind = 'code' AND locator = ? LIMIT 1")
      .get(hit.source, hit.locator) as { l0: number | null; l1: number | null } | undefined;
    if (!here || here.l0 === null || here.l1 === null) return [];
    const cols = 'SELECT id, kind, source, locator, ts, text FROM docs';
    const prev = this.core
      .st(`${cols} WHERE source = ? AND kind = 'code' AND l0 < ? ORDER BY l0 DESC, l1 DESC, id DESC LIMIT 1`)
      .get(hit.source, here.l0) as Record<string, unknown> | undefined;
    const next = this.core
      .st(`${cols} WHERE source = ? AND kind = 'code' AND l0 > ? ORDER BY l0, l1, id LIMIT 1`)
      .get(hit.source, here.l0) as Record<string, unknown> | undefined;
    return [prev, next]
      .filter((r): r is Record<string, unknown> => r !== undefined)
      .map((r) => ({
        id: Number(r.id),
        kind: r.kind as DocKind,
        source: String(r.source),
        locator: String(r.locator),
        ts: Number(r.ts),
        text: String(r.text),
        score: 0,
      }));
  }

  /** The time of the newest commit in the index that touched the file (project-relative), or null when the index holds none. */
  lastCommitTs(rel: string): number | null {
    const r = this.core
      .st(
        "SELECT MAX(d.ts) AS ts FROM commit_files c JOIN docs d ON d.kind = 'commit' AND d.locator = c.sha WHERE c.path = ?",
      )
      .get(rel.replaceAll('\\', '/')) as { ts: number | null } | undefined;
    return r?.ts == null ? null : Number(r.ts);
  }

  /** Every row of the commit-file table, in table order. */
  commitFileRows(): Array<{ sha: string; path: string }> {
    return this.core.st('SELECT sha, path FROM commit_files').all() as Array<{ sha: string; path: string }>;
  }

  /** The text of the first document of each of the newest commits, newest first; the caller takes the first line. */
  recentCommitHeads(limit: number): string[] {
    return (
      this.core
        .st(
          "SELECT d.locator AS locator, d.text AS text FROM docs d WHERE d.kind = 'commit' AND d.id = (SELECT MIN(id) FROM docs WHERE kind = 'commit' AND source = 'git' AND locator = d.locator) ORDER BY d.ts DESC, d.id LIMIT ?",
        )
        .all(limit) as Array<{ text: string }>
    ).map((r) => String(r.text));
  }

  /** The raw text of the newest session titles. */
  recentSessionTitleTexts(limit: number): string[] {
    return (
      this.core.st("SELECT text FROM docs WHERE kind = 'title' ORDER BY ts DESC, id LIMIT ?").all(limit) as Array<{
        text: string;
      }>
    ).map((r) => String(r.text));
  }

  /** True when at least one document of one of the kinds exists. */
  hasDocsOfKind(kinds: readonly DocKind[]): boolean {
    return (
      this.core
        .st('SELECT 1 AS x FROM docs WHERE kind IN (SELECT value FROM json_each(?)) LIMIT 1')
        .get(JSON.stringify(kinds)) !== undefined
    );
  }

  /** The files a commit changed (project-relative), as listed at the last sync. */
  commitFiles(sha: string): string[] {
    return (
      this.core.st('SELECT path FROM commit_files WHERE sha = ? ORDER BY path').all(sha) as Array<{ path: string }>
    ).map((r) => String(r.path));
  }

  /** Commits not on the checked-out branch: full sha to the local branch their first line names. */
  offBranchCommits(): Map<string, string> {
    const out = new Map<string, string>();
    for (const r of this.core
      .st("SELECT locator, text FROM docs WHERE source = 'git' AND kind = 'commit' AND text LIKE ?")
      .all(OFF_BRANCH_LIKE) as Array<{ locator: string; text: string }>) {
      const branch = offBranchOf(String(r.text).split('\n', 1)[0]);
      if (branch) out.set(String(r.locator), branch);
    }
    return out;
  }

  /** The distinct commit locators (full shas) that start with a hex prefix. */
  commitLocators(prefix: string, limit: number): string[] {
    if (!/^[0-9a-f]+$/i.test(prefix)) return [];
    return (
      this.core
        .st("SELECT DISTINCT locator FROM docs WHERE source = 'git' AND locator LIKE ? LIMIT ?")
        .all(`${prefix.toLowerCase()}%`, limit) as Array<{ locator: string }>
    ).map((r) => r.locator);
  }

  /** The source (file path) that holds a document of one of these kinds with this locator, if any. */
  sourceOfLocator(locator: string, kinds: DocKind[]): string | undefined {
    if (kinds.length === 0) return undefined;
    const r = this.core
      .st('SELECT source FROM docs WHERE locator = ? AND kind IN (SELECT value FROM json_each(?)) ORDER BY id LIMIT 1')
      .get(locator, JSON.stringify(kinds)) as { source: string } | undefined;
    return r?.source;
  }

  /** The documents of one source with one locator, in id order (a long commit message is split over several). */
  docsByLocator(source: string, locator: string): NewDoc[] {
    const rows = this.core
      .st('SELECT kind, locator, ts, text FROM docs WHERE source = ? AND locator = ? ORDER BY id')
      .all(source, locator) as Record<string, unknown>[];
    return rows.map((r) => ({
      kind: r.kind as DocKind,
      source,
      locator: String(r.locator),
      ts: Number(r.ts),
      text: String(r.text),
    }));
  }

  /** The session title stored with a session file's documents ("Session: <title>"), without the prefix. */
  sessionTitle(source: string): string | undefined {
    const r = this.core
      .st("SELECT text FROM docs WHERE source = ? AND kind = 'title' AND locator LIKE ? LIMIT 1")
      .get(source, TITLE_LOCATOR_LIKE) as { text: string } | undefined;
    return r ? sessionTitleOf(String(r.text)) : undefined;
  }

  /** Every document's text, for audits such as the leak scan. */
  *allTexts(): Generator<{ kind: DocKind; source: string; text: string }> {
    for (const r of this.core.st('SELECT kind, source, text FROM docs').iterate() as Iterable<
      Record<string, unknown>
    >) {
      yield { kind: r.kind as DocKind, source: String(r.source), text: String(r.text) };
    }
  }

  /** A file's stored chunks (code or doc) in line order, as lookup hits. */
  chunksOf(source: string): SearchHit[] {
    return (
      this.core
        .st(
          "SELECT id, kind, locator, ts, text FROM docs WHERE source = ? AND kind = 'code' AND l0 IS NOT NULL ORDER BY l0, id",
        )
        .all(source) as Record<string, unknown>[]
    ).map((r) => ({
      id: Number(r.id),
      kind: r.kind as DocKind,
      source,
      locator: String(r.locator),
      ts: Number(r.ts),
      text: String(r.text),
      score: 0,
    }));
  }
}
