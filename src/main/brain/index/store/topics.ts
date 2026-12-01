import { readJsonOr } from '../../model/json';
import type { StoreCore } from './core';
import type { Topic, TopicEdge, TopicFile, TopicState, TopicStatus } from '../../model/topic';
import type { Decision } from '../../model/decision';
import { CURRENT_RULES, type DecisionRepo } from './decisions';

/** Most aliases a topic keeps. */
const MAX_ALIASES = 8;

/** The function or handler names stored with a topic file; a missing or corrupt value reads as none. */
function parseStarts(raw: unknown): string[] {
  return readJsonOr<unknown[]>(raw ?? '[]', Array.isArray, []).filter((x): x is string => typeof x === 'string');
}

/** The map: topics with their files and edges, and the decisions tied to them. */
export class TopicRepo {
  constructor(
    private readonly core: StoreCore,
    private readonly decisions: DecisionRepo,
  ) {}

  /**
   * Replace the whole map in one transaction. A topic whose id survives keeps its depth, status and updatedAt (the page
   * already written for it), and takes everything else from the new map.
   */
  replaceMap(topics: Topic[], files: TopicFile[], edges: TopicEdge[]): void {
    this.core.tx(() => {
      const kept = new Map<string, { depth: number; status: string; updatedAt: number }>();
      for (const r of this.core.st('SELECT id, depth, status, updated_at FROM topics').all() as Array<
        Record<string, unknown>
      >) {
        kept.set(String(r.id), { depth: Number(r.depth), status: String(r.status), updatedAt: Number(r.updated_at) });
      }
      this.core.st('DELETE FROM topics').run();
      this.core.st('DELETE FROM topic_files').run();
      this.core.st('DELETE FROM topic_edges').run();
      const ins = this.core.st(
        'INSERT OR REPLACE INTO topics (id, kind, parent, title, summary, importance, aliases, depth, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const t of topics) {
        const old = kept.get(t.id);
        // A dropped topic that comes back in a new map is a live topic again, with no page.
        const revived = old?.status === 'dropped' && t.status !== 'dropped';
        const depth = revived ? 0 : (old?.depth ?? Math.trunc(t.depth));
        const status = revived ? 'planned' : (old?.status ?? t.status);
        const importance = Math.min(5, Math.max(1, Math.trunc(t.importance) || 1));
        ins.run(
          t.id,
          t.kind,
          t.parent,
          t.title,
          t.summary,
          importance,
          JSON.stringify(t.aliases.slice(0, MAX_ALIASES)),
          depth,
          status,
          old?.updatedAt ?? Math.trunc(t.updatedAt),
        );
      }
      const file = this.core.st('INSERT OR REPLACE INTO topic_files (topic_id, rel, role, starts) VALUES (?, ?, ?, ?)');
      for (const f of files) file.run(f.topicId, f.rel.replaceAll('\\', '/'), f.role, JSON.stringify(f.starts ?? []));
      const edge = this.core.st('INSERT OR IGNORE INTO topic_edges (src, dst, kind) VALUES (?, ?, ?)');
      for (const e of edges) edge.run(e.src, e.dst, e.kind);
      // A topic that left the map takes its decision rows with it.
      this.core.st('DELETE FROM decision_topics WHERE topic_id NOT IN (SELECT id FROM topics)').run();
    });
  }

  /**
   * Add files to topics that exist, and with them a new topic when one is given (a topic of that id that is already stored is
   * replaced, a dropped one comes back as planned). The rows of the map that are already stored stay as they are.
   */
  addTopicFiles(files: TopicFile[], newTopic?: Topic): void {
    this.core.tx(() => {
      if (newTopic) {
        this.core
          .st(
            'INSERT OR REPLACE INTO topics (id, kind, parent, title, summary, importance, aliases, depth, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)',
          )
          .run(
            newTopic.id,
            newTopic.kind,
            newTopic.parent,
            newTopic.title,
            newTopic.summary,
            Math.min(5, Math.max(1, Math.trunc(newTopic.importance) || 1)),
            JSON.stringify(newTopic.aliases.slice(0, MAX_ALIASES)),
            'planned',
            Math.trunc(newTopic.updatedAt),
          );
      }
      const file = this.core.st('INSERT OR IGNORE INTO topic_files (topic_id, rel, role, starts) VALUES (?, ?, ?, ?)');
      for (const f of files) file.run(f.topicId, f.rel.replaceAll('\\', '/'), f.role, JSON.stringify(f.starts ?? []));
    });
  }

  private toTopic(r: Record<string, unknown>): Topic {
    // A corrupt row reads as no aliases.
    const aliases = readJsonOr<unknown[]>(r.aliases, Array.isArray, []).map(String);
    return {
      id: String(r.id),
      kind: 'functionality',
      parent: r.parent === null || r.parent === undefined ? null : String(r.parent),
      title: String(r.title),
      summary: String(r.summary),
      importance: Number(r.importance),
      aliases,
      depth: Number(r.depth),
      status: r.status as TopicStatus,
      updatedAt: Number(r.updated_at),
    };
  }

  all(): Topic[] {
    return (
      this.core.st('SELECT * FROM topics ORDER BY importance DESC, id').all() as Array<Record<string, unknown>>
    ).map((r) => this.toTopic(r));
  }

  get(id: string): Topic | undefined {
    const r = this.core.st('SELECT * FROM topics WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? this.toTopic(r) : undefined;
  }

  topicFiles(id: string): TopicFile[] {
    return (
      this.core
        .st('SELECT topic_id, rel, role, starts FROM topic_files WHERE topic_id = ? ORDER BY rel')
        .all(id) as Array<Record<string, unknown>>
    ).map((r) => {
      const starts = parseStarts(r.starts);
      return {
        topicId: String(r.topic_id),
        rel: String(r.rel),
        role: r.role as TopicFile['role'],
        ...(starts.length > 0 ? { starts } : {}),
      };
    });
  }

  /** The ids of the topics that cover a file. */
  topicsOfFile(rel: string): string[] {
    return (
      this.core
        .st('SELECT topic_id FROM topic_files WHERE rel = ? ORDER BY topic_id')
        .all(rel.replaceAll('\\', '/')) as Array<Record<string, unknown>>
    ).map((r) => String(r.topic_id));
  }

  /** The edges that start or end at a topic. */
  topicEdges(id: string): TopicEdge[] {
    return (
      this.core
        .st('SELECT src, dst, kind FROM topic_edges WHERE src = ? OR dst = ? ORDER BY src, dst, kind')
        .all(id, id) as Array<Record<string, unknown>>
    ).map((r) => ({
      src: String(r.src),
      dst: String(r.dst),
      kind: r.kind as TopicEdge['kind'],
    }));
  }

  /** Change only the fields given. `updatedAt` is not touched: the page's own write date lives in the note. */
  setTopicState(id: string, state: TopicState): void {
    const sets: string[] = [];
    const args: Array<string | number> = [];
    if (state.status !== undefined) {
      sets.push('status = ?');
      args.push(state.status);
    }
    if (state.depth !== undefined) {
      sets.push('depth = ?');
      args.push(Math.trunc(state.depth));
    }
    if (state.summary !== undefined) {
      sets.push('summary = ?');
      args.push(state.summary);
    }
    if (sets.length === 0) return;
    this.core.st(`UPDATE topics SET ${sets.join(', ')} WHERE id = ?`).run(...args, id);
  }

  /** Replace every decision-to-topic row. */
  replaceDecisionTopics(rows: Array<{ decisionId: string; topicId: string }>): void {
    this.core.tx(() => {
      this.core.st('DELETE FROM decision_topics').run();
      const ins = this.core.st('INSERT OR IGNORE INTO decision_topics (decision_id, topic_id) VALUES (?, ?)');
      for (const r of rows) ins.run(r.decisionId, r.topicId);
    });
  }

  /** Decision id to the ids of the topics it is tied to (empty until a map exists). */
  decisionTopicIds(): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    for (const r of this.core.st('SELECT decision_id, topic_id FROM decision_topics').all() as Array<
      Record<string, unknown>
    >) {
      const id = String(r.decision_id);
      const set = out.get(id) ?? new Set<string>();
      set.add(String(r.topic_id));
      out.set(id, set);
    }
    return out;
  }

  decisionsOfTopic(id: string): Decision[] {
    return (
      this.core
        .st(
          `SELECT d.* FROM decisions d JOIN decision_topics t ON t.decision_id = d.id WHERE t.topic_id = ? AND ${CURRENT_RULES} ORDER BY d.decided_at DESC, d.id`,
        )
        .all(id) as Array<Record<string, unknown>>
    ).map((r) => this.decisions.toDecision(r));
  }
}
