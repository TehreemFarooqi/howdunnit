import type { Store } from '../index/store';
import type { Topic, TopicFile } from '../model/topic';

// The map of the project notes: a list of functionalities (things the system does end to end) and which files each one covers.
// A functionality with a page is stored as a note (NoteTree).

/** The note kind every functionality page is stored with. */
export const FUNCTIONALITY_NOTE_KIND = 'feature';

/** True for the note kind that holds one topic's page. A row of any other kind is not a topic page. */
export const isTopicPage = (noteKind: string): boolean => noteKind === FUNCTIONALITY_NOTE_KIND;

export const MAX_TOPICS = 80;
const MAX_TOPICS_PER_DECISION = 3;

/** How many of the important files the map covers: claimed by a topic. `unclaimed` keeps the order of `important`. */
export function coverage(
  important: string[],
  files: TopicFile[],
): { claimed: number; total: number; unclaimed: string[] } {
  const claimed = new Set(files.map((f) => f.rel));
  const unclaimed = important.filter((rel) => !claimed.has(rel));
  return { claimed: important.length - unclaimed.length, total: important.length, unclaimed };
}

/** A topic's title and aliases shorter than this are never looked for in text: too many words are that short. */
const MIN_NAME_CHARS = 4;

/** The title and the aliases of a topic that are long enough to look for in text, lower-cased. */
export function topicNames(t: Pick<Topic, 'title' | 'aliases'>): string[] {
  return [t.title, ...t.aliases].map((n) => n.trim().toLowerCase()).filter((n) => n.length >= MIN_NAME_CHARS);
}

const isWordChar = (ch: string | undefined): boolean => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);

/** True when `name` occurs in `text` as whole words. Both are lower-case. An indexOf scan, so a long text costs little per name. */
export function hasWholeWords(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    if (!isWordChar(text[at - 1]) && !isWordChar(text[at + name.length])) return true;
  }
  return false;
}

/**
 * Ties each decision to the topics it shares files with: at most 3, the topic with the most shared files first (then the
 * more important topic, then the id). A decision that shares no file with any topic goes to the topics whose title or
 * alias its own title or statement names, the most important topic first. Replaces every earlier row, so it is safe to
 * run again after any change.
 */
export function attachDecisions(store: Store): void {
  const topics = store.topics.all().filter((t) => t.status !== 'dropped');
  const byFile = new Map<string, string[]>();
  for (const t of topics)
    for (const f of store.topics.topicFiles(t.id)) byFile.set(f.rel, [...(byFile.get(f.rel) ?? []), t.id]);
  const rank = new Map(topics.map((t) => [t.id, t.importance] as const));
  const rows: Array<{ decisionId: string; topicId: string }> = [];
  for (const d of store.decisions.currentDecisions()) {
    const shared = new Map<string, number>();
    for (const rel of store.decisions.decisionFiles(d.id))
      for (const id of byFile.get(rel) ?? []) shared.set(id, (shared.get(id) ?? 0) + 1);
    if (shared.size === 0) {
      const text = `${d.title}
${d.statement}`.toLowerCase();
      const named = topics
        .filter((t) => topicNames(t).some((n) => hasWholeWords(text, n)))
        .sort((a, b) => b.importance - a.importance || a.id.localeCompare(b.id))
        .slice(0, MAX_TOPICS_PER_DECISION);
      for (const t of named) rows.push({ decisionId: d.id, topicId: t.id });
      continue;
    }
    const best = [...shared]
      .sort((a, b) => b[1] - a[1] || (rank.get(b[0]) ?? 0) - (rank.get(a[0]) ?? 0) || a[0].localeCompare(b[0]))
      .slice(0, MAX_TOPICS_PER_DECISION);
    for (const [topicId] of best) rows.push({ decisionId: d.id, topicId });
  }
  store.topics.replaceDecisionTopics(rows);
}
