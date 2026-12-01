import { isRecord, isStringArray, readJson, readJsonOr } from '../../model/json';
import type { StoreCore } from './core';
import type { FileTableRepo } from './file-table';
import {
  DECISION_RULES_VERSION,
  STATUS_NOTES,
  recordFiles,
  type Decision,
  type DecisionMerge,
  type DecisionState,
  type DecisionStatus,
  type MinedEpisode,
  type StatusNote,
} from '../../model/decision';

/** What one merge added to a stored record: kept so the contributing episode can take it out again. */
interface MergeAdded {
  evidence: Array<{ ref: string; quote: string }>;
  codeQuote: string | null;
  reason: string | null;
  /** The merge gave the record its `replaces` note (with its quote, ref and time). */
  replaces?: boolean;
}

const isEvidence = (v: unknown): v is Decision['evidence'] =>
  Array.isArray(v) && v.every((e) => isRecord(e) && typeof e.ref === 'string' && typeof e.quote === 'string');
const isMergeAdded = (v: unknown): v is MergeAdded =>
  isRecord(v) &&
  isEvidence(v.evidence) &&
  (v.codeQuote === null || typeof v.codeQuote === 'string') &&
  (v.reason === null || typeof v.reason === 'string');
type FailedTries = { hash: string; rules: number; tries: number };
const isFailedTries = (v: unknown): v is FailedTries =>
  isRecord(v) && typeof v.hash === 'string' && typeof v.rules === 'number' && typeof v.tries === 'number';

function parseFailed(raw: string | null): FailedTries | null {
  if (raw === null) return null;
  const v = readJsonOr<FailedTries | null>(raw, isFailedTries, null);
  return v === null ? null : { hash: v.hash, rules: v.rules, tries: v.tries };
}

/** A decision record counts when its episode was not mined under older rules. A record with no episode row counts too. */
export const CURRENT_RULES = `NOT EXISTS (SELECT 1 FROM decision_episodes e WHERE e.episode_id = d.episode AND e.mined_at > 0 AND e.rules < ${DECISION_RULES_VERSION})`;

/** Decision records with their mined episodes, merges and failed tries. */
export class DecisionRepo {
  constructor(
    private readonly core: StoreCore,
    private readonly fileIndex: FileTableRepo,
  ) {}

  toDecision(r: Record<string, unknown>): Decision {
    return {
      id: String(r.id),
      episode: String(r.episode),
      title: String(r.title),
      statement: String(r.statement),
      reason: String(r.reason),
      alternatives: readJson(r.alternatives, isStringArray, 'decisions.alternatives'),
      kind: r.kind as Decision['kind'],
      anchors: readJson(r.anchors, isStringArray, 'decisions.anchors'),
      evidence: readJson(r.evidence, isEvidence, 'decisions.evidence'),
      status: r.status as DecisionStatus,
      statusNote: (STATUS_NOTES as readonly string[]).includes(String(r.status_note))
        ? (r.status_note as StatusNote)
        : null,
      decidedAt: Number(r.decided_at),
      supersededBy: r.superseded_by === null ? null : String(r.superseded_by),
      replaces: r.replaces === null ? null : String(r.replaces),
      replacesQuote: r.replaces_quote == null ? null : String(r.replaces_quote),
      replacesRef: r.replaces_ref == null ? null : String(r.replaces_ref),
      replacesAt: r.replaces_at == null ? null : Number(r.replaces_at),
      tentative: Number(r.tentative ?? 0) === 1,
      codeQuote: r.code_quote == null ? null : String(r.code_quote),
      codeFile: r.code_file == null ? null : String(r.code_file),
      model: String(r.model),
    };
  }

  /**
   * Replace the records of one episode and mark the episode as mined, in one transaction. The episode's own files (a
   * commit's files, or what its session edited) join the anchors that are indexed paths in decision_files, at most 20 per record.
   */
  putDecisions(episode: MinedEpisode, rows: Decision[]): void {
    this.core.tx(() => {
      const drop = this.core.st('DELETE FROM decision_files WHERE decision_id = ?');
      for (const o of this.core.st('SELECT id FROM decisions WHERE episode = ?').all(episode.id) as Array<{
        id: string;
      }>) {
        drop.run(o.id);
        this.releaseMerged(o.id);
      }
      this.core.st('DELETE FROM decisions WHERE episode = ?').run(episode.id);
      const ins = this.core.st(
        `INSERT OR REPLACE INTO decisions (id, episode, title, statement, reason, alternatives, kind, anchors, evidence, status, status_note, decided_at, superseded_by, replaces, replaces_quote, replaces_ref, replaces_at, tentative, code_quote, code_file, model, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const file = this.core.st('INSERT OR IGNORE INTO decision_files (decision_id, rel) VALUES (?, ?)');
      for (const d of rows) {
        ins.run(
          d.id,
          d.episode,
          d.title,
          d.statement,
          d.reason,
          JSON.stringify(d.alternatives),
          d.kind,
          JSON.stringify(d.anchors),
          JSON.stringify(d.evidence),
          d.status,
          d.statusNote ?? null,
          Math.trunc(d.decidedAt),
          d.supersededBy,
          d.replaces,
          d.replacesQuote ?? null,
          d.replacesRef ?? null,
          d.replacesAt == null ? null : Math.trunc(d.replacesAt),
          d.tentative ? 1 : 0,
          d.codeQuote ?? null,
          d.codeFile ?? null,
          d.model,
          Date.now(),
        );
        drop.run(d.id);
        const rels = new Set<string>();
        for (const a of d.anchors) {
          const rel = a.replaceAll('\\', '/').replace(/^\.\//, '');
          // The path as the index holds it, not as the model wrote it, so decisionsForFile finds it by its real name.
          const real = this.fileIndex.indexedPath(rel);
          if (real !== undefined) rels.add(real);
        }
        for (const f of recordFiles({ files: episode.files ?? [], refFiles: episode.refFiles }, d.evidence))
          rels.add(f.replaceAll('\\', '/'));
        if (d.codeFile) rels.add(d.codeFile);
        for (const rel of [...rels].slice(0, 20)) file.run(d.id, rel);
      }
      this.core
        .st(
          'INSERT INTO decision_episodes (episode_id, hash, mined_at, rules, failed) VALUES (?, ?, ?, ?, NULL) ON CONFLICT(episode_id) DO UPDATE SET hash = excluded.hash, mined_at = excluded.mined_at, rules = excluded.rules, failed = NULL',
        )
        .run(episode.id, episode.hash, Date.now(), episode.rules ?? DECISION_RULES_VERSION);
    });
  }

  /**
   * Add what a later episode found to a stored record of another episode: more evidence, a verified code quote with its file
   * (kept when the record has one), a reason when it had none, and the files it is tied to.
   */
  mergeIntoDecision(id: string, add: DecisionMerge): void {
    this.core.tx(() => {
      const cur = this.anyDecision(id);
      if (!cur) return;
      const evidence = [...cur.evidence];
      for (const e of add.evidence) if (!evidence.some((x) => x.ref === e.ref && x.quote === e.quote)) evidence.push(e);
      const kept = evidence.slice(0, 6);
      const keepQuote = cur.codeQuote
        ? { q: cur.codeQuote, f: cur.codeFile ?? null }
        : { q: add.codeQuote, f: add.codeFile };
      const reason = cur.reason || add.reason;
      this.core
        .st('UPDATE decisions SET evidence = ?, code_quote = ?, code_file = ?, reason = ? WHERE id = ?')
        .run(JSON.stringify(kept), keepQuote.q, keepQuote.f, reason, id);
      // The record takes the replacement note of the merged-in record when it has none of its own; its own `tentative` flag never changes.
      const takesReplaces = !!add.replaces && !add.replaces.tentative && !cur.replaces;
      if (takesReplaces && add.replaces) {
        this.core
          .st('UPDATE decisions SET replaces = ?, replaces_quote = ?, replaces_ref = ?, replaces_at = ? WHERE id = ?')
          .run(
            add.replaces.title,
            add.replaces.quote,
            add.replaces.ref,
            add.replaces.at == null ? null : Math.trunc(add.replaces.at),
            id,
          );
      }
      const file = this.core.st('INSERT OR IGNORE INTO decision_files (decision_id, rel) VALUES (?, ?)');
      for (const rel of [...add.files, ...(keepQuote.f ? [keepQuote.f] : [])]) file.run(id, rel.replaceAll('\\', '/'));
      // What this merge put in, kept so that it can be taken out again when the contributing episode is mined again.
      const added: MergeAdded = {
        evidence: kept.filter((e) => !cur.evidence.some((x) => x.ref === e.ref && x.quote === e.quote)),
        codeQuote: !cur.codeQuote && keepQuote.q ? keepQuote.q : null,
        reason: !cur.reason && add.reason ? add.reason : null,
        ...(takesReplaces ? { replaces: true } : {}),
      };
      const prior = this.core
        .st('SELECT added FROM decision_merges WHERE decision_id = ? AND from_episode = ?')
        .get(id, add.from) as { added: string } | undefined;
      if (prior) {
        const p = readJson(prior.added, isMergeAdded, 'decision_merges.added');
        added.evidence = [...p.evidence, ...added.evidence];
        added.codeQuote ??= p.codeQuote;
        added.reason ??= p.reason;
        if (p.replaces) added.replaces = true;
      }
      this.core
        .st('INSERT OR REPLACE INTO decision_merges (decision_id, from_episode, added) VALUES (?, ?, ?)')
        .run(id, add.from, JSON.stringify(added));
    });
  }

  /**
   * Take out of other records what `episode` merged into them, and forget the merges. Called before an episode's new records
   * are merged: the new reading adds back what it still states.
   */
  takeBackMerges(episode: string): void {
    for (const m of this.core
      .st('SELECT decision_id, added FROM decision_merges WHERE from_episode = ?')
      .all(episode) as Array<{ decision_id: string; added: string }>) {
      const cur = this.anyDecision(m.decision_id);
      if (cur) {
        const added = readJson(m.added, isMergeAdded, 'decision_merges.added');
        const evidence = cur.evidence.filter(
          (e) => !added.evidence.some((x) => x.ref === e.ref && x.quote === e.quote),
        );
        const dropQuote = added.codeQuote !== null && cur.codeQuote === added.codeQuote;
        this.core
          .st('UPDATE decisions SET evidence = ?, code_quote = ?, code_file = ?, reason = ? WHERE id = ?')
          .run(
            JSON.stringify(evidence),
            dropQuote ? null : (cur.codeQuote ?? null),
            dropQuote ? null : (cur.codeFile ?? null),
            added.reason !== null && cur.reason === added.reason ? '' : cur.reason,
            m.decision_id,
          );
        if (added.replaces)
          this.core
            .st(
              'UPDATE decisions SET replaces = NULL, replaces_quote = NULL, replaces_ref = NULL, replaces_at = NULL WHERE id = ?',
            )
            .run(m.decision_id);
      }
    }
    this.core.st('DELETE FROM decision_merges WHERE from_episode = ?').run(episode);
  }

  /**
   * A record is going away: what other episodes merged into it goes with it, so those episodes are marked unmined and
   * the next pass reads them again.
   */
  private releaseMerged(decisionId: string): void {
    for (const m of this.core
      .st('SELECT from_episode FROM decision_merges WHERE decision_id = ?')
      .all(decisionId) as Array<{ from_episode: string }>) {
      this.core.st('DELETE FROM decision_episodes WHERE episode_id = ?').run(m.from_episode);
    }
    this.core.st('DELETE FROM decision_merges WHERE decision_id = ?').run(decisionId);
  }

  /** Every stored record, whatever rules its episode was mined under. */
  all(): Decision[] {
    return (
      this.core.st('SELECT * FROM decisions ORDER BY decided_at DESC, id').all() as Array<Record<string, unknown>>
    ).map((r) => this.toDecision(r));
  }

  /**
   * The records that may be used: not one whose episode was mined under older rules (`rules` below the current version).
   * Such a record stays stored until its episode is mined again, but is not sent to a model, shown in a page seed, put in
   * the map digest or searched.
   */
  currentDecisions(): Decision[] {
    return (
      this.core
        .st(`SELECT d.* FROM decisions d WHERE ${CURRENT_RULES} ORDER BY d.decided_at DESC, d.id`)
        .all() as Array<Record<string, unknown>>
    ).map((r) => this.toDecision(r));
  }

  /** One record that may be used (see `currentDecisions`); undefined for a record kept from older rules. */
  get(id: string): Decision | undefined {
    const r = this.core.st(`SELECT d.* FROM decisions d WHERE d.id = ? AND ${CURRENT_RULES}`).get(id) as
      Record<string, unknown> | undefined;
    return r ? this.toDecision(r) : undefined;
  }

  /** One stored record whatever rules its episode was mined under, for the store's own bookkeeping. */
  private anyDecision(id: string): Decision | undefined {
    const r = this.core.st('SELECT * FROM decisions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? this.toDecision(r) : undefined;
  }

  /** Records tied to a file (by anchor or by the episode's files), newest first. */
  decisionsForFile(rel: string, limit: number): Decision[] {
    return (
      this.core
        .st(
          `SELECT d.* FROM decisions d JOIN decision_files f ON f.decision_id = d.id WHERE f.rel = ? AND ${CURRENT_RULES} ORDER BY d.decided_at DESC, d.id LIMIT ?`,
        )
        .all(rel.replaceAll('\\', '/'), limit) as Array<Record<string, unknown>>
    ).map((r) => this.toDecision(r));
  }

  /** The files a record is tied to. */
  decisionFiles(id: string): string[] {
    return (
      this.core.st('SELECT rel FROM decision_files WHERE decision_id = ? ORDER BY rel').all(id) as Array<{
        rel: string;
      }>
    ).map((r) => String(r.rel));
  }

  /** The rules version each mined episode was checked under (0 for one stored before versions existed). */
  minedEpisodeRules(): Map<string, number> {
    return new Map(
      (
        this.core.st('SELECT episode_id, rules FROM decision_episodes WHERE mined_at > 0').all() as Array<
          Record<string, unknown>
        >
      ).map((r) => [String(r.episode_id), Number(r.rules)]),
    );
  }

  /** Episode id to the hash of the text that was mined. */
  minedEpisodes(): Map<string, string> {
    return new Map(
      (
        this.core.st('SELECT episode_id, hash FROM decision_episodes WHERE mined_at > 0').all() as Array<
          Record<string, unknown>
        >
      ).map((r) => [String(r.episode_id), String(r.hash)]),
    );
  }

  /**
   * Record one failed try of an episode (a malformed reply or a failed call; a rate limit is not one). The count goes up when the
   * text hash and rules version are those of the last failure and starts again at 1 otherwise. The episode is not marked as read.
   * Returns the count.
   */
  recordEpisodeFailure(id: string, hash: string, rules: number): number {
    const row = this.core.st('SELECT failed FROM decision_episodes WHERE episode_id = ?').get(id) as
      { failed: string | null } | undefined;
    const last = parseFailed(row?.failed ?? null);
    const tries = last && last.hash === hash && last.rules === rules ? last.tries + 1 : 1;
    const failed = JSON.stringify({ hash, rules, tries });
    if (row) this.core.st('UPDATE decision_episodes SET failed = ? WHERE episode_id = ?').run(failed, id);
    else
      this.core
        .st("INSERT INTO decision_episodes (episode_id, hash, mined_at, rules, failed) VALUES (?, '', 0, 0, ?)")
        .run(id, failed);
    return tries;
  }

  /** Episode id to the failed tries recorded for it. */
  failedEpisodes(): Map<string, { hash: string; rules: number; tries: number }> {
    const out = new Map<string, { hash: string; rules: number; tries: number }>();
    for (const r of this.core
      .st('SELECT episode_id, failed FROM decision_episodes WHERE failed IS NOT NULL')
      .all() as Array<{ episode_id: string; failed: string }>) {
      const f = parseFailed(r.failed);
      if (f) out.set(String(r.episode_id), f);
    }
    return out;
  }

  setDecisionState(id: string, s: DecisionState): void {
    this.core
      .st('UPDATE decisions SET status = ?, status_note = ?, superseded_by = ?, replaces = ? WHERE id = ?')
      .run(s.status, s.statusNote, s.supersededBy, s.replaces, id);
  }

  /** Forget an episode that no longer exists: what it merged into other records, its own records, and its mined mark. */
  retireEpisode(id: string): void {
    this.core.tx(() => {
      this.takeBackMerges(id);
      for (const o of this.core.st('SELECT id FROM decisions WHERE episode = ?').all(id) as Array<{ id: string }>)
        this.deleteDecision(o.id);
      this.core.st('DELETE FROM decision_episodes WHERE episode_id = ?').run(id);
    });
  }

  /** The id of every episode that is mined or holds a record. */
  knownEpisodeIds(): string[] {
    return (
      this.core
        .st('SELECT episode_id AS id FROM decision_episodes UNION SELECT episode AS id FROM decisions')
        .all() as Array<{ id: string }>
    ).map((r) => String(r.id));
  }

  deleteDecision(id: string): void {
    this.core.tx(() => {
      this.core.st('DELETE FROM decision_files WHERE decision_id = ?').run(id);
      this.core.st('DELETE FROM decision_topics WHERE decision_id = ?').run(id);
      this.releaseMerged(id);
      this.core.st('DELETE FROM decisions WHERE id = ?').run(id);
    });
  }
}
