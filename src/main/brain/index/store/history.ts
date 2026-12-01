import { isRecord, isStringArray, readJson, readJsonOr } from '../../model/json';
import type { StoreCore } from './core';
import type { FileRepo } from './files';
import { memoryNoteBody } from '../doc-text';
import type { Exchange } from '../sources/exchanges';

/** Session exchanges, and what is read across commits, sessions and memory notes. */
export class HistoryRepo {
  constructor(
    private readonly core: StoreCore,
    private readonly files: FileRepo,
  ) {}

  /** Replace the exchanges one session file produced. `session` is the session's own id. */
  replaceExchanges(source: string, session: string, rows: Exchange[]): void {
    this.core.tx(() => {
      this.core.st('DELETE FROM exchanges WHERE source = ?').run(source);
      const ins = this.core.st(
        'INSERT INTO exchanges (source, session, seq, ts, user_locator, reply_locator, user_text, reply_text, progress_text, flags) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const e of rows) {
        ins.run(
          source,
          session,
          e.seq,
          Math.trunc(e.ts),
          e.userLocator,
          e.replyLocator,
          e.userText,
          e.replyText,
          e.progressText,
          JSON.stringify(e.flags),
        );
      }
    });
  }

  private toExchange(r: Record<string, unknown>): Exchange & { id: number } {
    return {
      id: Number(r.id),
      seq: Number(r.seq),
      ts: Number(r.ts),
      userLocator: String(r.user_locator),
      replyLocator: String(r.reply_locator),
      userText: String(r.user_text),
      replyText: String(r.reply_text),
      progressText: String(r.progress_text),
      flags: readJson(r.flags, isStringArray, 'exchanges.flags'),
    };
  }

  /** The exchanges one session file produced, in order. */
  exchangesOfSource(source: string): Exchange[] {
    return (
      this.core.st('SELECT * FROM exchanges WHERE source = ? ORDER BY seq, id').all(source) as Record<string, unknown>[]
    ).map((r) => this.toExchange(r));
  }

  /** A session's exchanges in order. */
  exchangesOf(session: string): Array<Exchange & { id: number }> {
    return (
      this.core.st('SELECT * FROM exchanges WHERE session = ? ORDER BY seq, id').all(session) as Record<
        string,
        unknown
      >[]
    ).map((r) => this.toExchange(r));
  }

  /** The stable key to an exchange: row ids change when a session is parsed again. */
  exchangeByLocator(userLocator: string): (Exchange & { id: number; session: string }) | undefined {
    const r = this.core.st('SELECT * FROM exchanges WHERE user_locator = ? ORDER BY id LIMIT 1').get(userLocator) as
      Record<string, unknown> | undefined;
    return r ? { ...this.toExchange(r), session: String(r.session) } : undefined;
  }

  /** Every commit in the index with its time and the names of the files it touched, ordered by hash. */
  commitsWithFiles(): Array<{ sha: string; ts: number; files: string[] }> {
    const files = new Map<string, string[]>();
    for (const r of this.core.st('SELECT sha, path FROM commit_files ORDER BY sha, path').all() as Array<{
      sha: string;
      path: string;
    }>) {
      const list = files.get(r.sha);
      if (list) list.push(r.path);
      else files.set(r.sha, [r.path]);
    }
    return (
      this.core
        .st("SELECT locator AS sha, MIN(ts) AS ts FROM docs WHERE kind = 'commit' GROUP BY locator ORDER BY locator")
        .all() as Array<{ sha: string; ts: number }>
    ).map((r) => ({
      sha: String(r.sha),
      ts: Number(r.ts),
      files: files.get(String(r.sha)) ?? [],
    }));
  }

  /** The ids of the included sessions, sorted (a subagent counts for its parent). */
  includedSessionIds(): string[] {
    const ids = new Set<string>();
    for (const row of this.files.all('session')) {
      // Only the fields read here are relied on: a row that lacks the others still counts.
      const info = readJsonOr<Record<string, unknown> | null>(row.info, isRecord, null);
      if (info === null) continue;
      const id = info.subagentOf ?? info.sessionId;
      if (info.included && typeof id === 'string' && id) ids.add(id);
    }
    return [...ids].sort((a, b) => a.localeCompare(b));
  }

  /** Each memory note with its chunks joined in order, oldest first. */
  memoryNotes(): Array<{ name: string; ts: number; text: string }> {
    const notes = new Map<string, { name: string; ts: number; parts: string[] }>();
    for (const r of this.core.st("SELECT locator, ts, text FROM docs WHERE kind = 'memory' ORDER BY id").all() as Array<
      Record<string, unknown>
    >) {
      const name = String(r.locator);
      const e = notes.get(name) ?? { name, ts: 0, parts: [] };
      e.ts = Math.max(e.ts, Number(r.ts));
      e.parts.push(memoryNoteBody(String(r.text)));
      notes.set(name, e);
    }
    return [...notes.values()]
      .map((e) => ({ name: e.name, ts: e.ts, text: e.parts.join('\n\n') }))
      .sort((a, b) => a.ts - b.ts || a.name.localeCompare(b.name));
  }
}
