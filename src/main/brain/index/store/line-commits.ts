import type { StoreCore } from './core';
import { touchLookup } from './stamp';

export interface LineCommit {
  l0: number;
  l1: number;
  sha: string;
}

/**
 * Which commit last changed which lines of a file, with the content hash the file had when that was asked. A file that was
 * asked about and has nothing to say keeps one row without a commit, which no reader of the lines is given.
 */
export class LineCommitRepo {
  constructor(private readonly core: StoreCore) {}

  replaceOfFile(rel: string, hash: string, rows: readonly LineCommit[]): void {
    this.core.tx(() => {
      const before = this.ofFile(rel);
      const same =
        before.length === rows.length &&
        rows.every((r, i) => {
          const b = before[i];
          return b.hash === hash && b.l0 === r.l0 && b.l1 === r.l1 && b.sha === r.sha;
        });
      this.core.st('DELETE FROM line_commits WHERE rel = ?').run(rel);
      const ins = this.core.st('INSERT INTO line_commits (rel, hash, l0, l1, sha) VALUES (?, ?, ?, ?, ?)');
      for (const r of rows.length ? rows : [{ l0: 0, l1: 0, sha: '' }]) ins.run(rel, hash, r.l0, r.l1, r.sha);
      if (!same) touchLookup(this.core);
    });
  }

  removeOfFile(rel: string): void {
    const lines = this.ofFile(rel).length > 0;
    this.core.st('DELETE FROM line_commits WHERE rel = ?').run(rel);
    if (lines) touchLookup(this.core);
  }

  ofFile(rel: string): Array<LineCommit & { hash: string }> {
    return (
      this.core
        .st("SELECT hash, l0, l1, sha FROM line_commits WHERE rel = ? AND sha <> '' ORDER BY l0")
        .all(rel) as Record<string, unknown>[]
    ).map((r) => ({ hash: String(r.hash), l0: Number(r.l0), l1: Number(r.l1), sha: String(r.sha) }));
  }

  /** Each file asked about, with the hash it had then. */
  hashes(): Map<string, string> {
    const rows = this.core.st('SELECT DISTINCT rel, hash FROM line_commits').all() as Array<{
      rel: string;
      hash: string;
    }>;
    return new Map(rows.map((r) => [String(r.rel), String(r.hash)]));
  }
}
