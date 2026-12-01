import { z } from 'zod';
import type { Store } from '../index/store';
import { isTestPath } from '../model/paths';
import type { Topic, TopicEdge, TopicFile } from '../model/topic';
import { clean } from '../model/text';

// The map of the project notes: a list of functionalities (things the system does end to end), which files each one covers, where each one
// starts, and how functionalities relate. A functionality with a page is stored as a note (NoteTree); this file holds the shapes and
// the checks on the map the planner hands in. The map is handed in once: `validateMap` keeps every valid entry and drops the others
// with a reason; nothing is sent back to the model.

/** The note kind every functionality page is stored with. */
export const FUNCTIONALITY_NOTE_KIND = 'feature';

/** True for the note kind that holds one topic's page. A row of any other kind is not a topic page. */
export const isTopicPage = (noteKind: string): boolean => noteKind === FUNCTIONALITY_NOTE_KIND;

export const MAX_TOPICS = 80;
export const MAX_STARTS = 10;
export const MAX_SETTINGS_FILES = 50;
/** The most dropped entries a build report carries. */
export const MAX_MAP_DROPPED = 50;
/** The meta key of the files the planner named as defining settings (a JSON list of paths). */
export const SETTINGS_FILES_KEY = 'map-settings-files';
/** The meta key of the picture of the whole system (one paragraph) the planner handed in. */
export const SYSTEM_PICTURE_KEY = 'map-system-picture';
/** The most characters of the picture of the whole system. */
export const SYSTEM_PICTURE_CHARS = 1_200;
const MAX_NOTES = 20;
const MAX_ALIASES = 8;
const TITLE_CHARS = 80;
const SUMMARY_CHARS = 300;
const ALIAS_CHARS = 60;
const START_CHARS = 120;
const MAX_TOPICS_PER_DECISION = 3;
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ROLES: readonly string[] = ['entry', 'core', 'support'];
const ROLE_RANK: Record<TopicFile['role'], number> = { entry: 0, core: 1, support: 2 };

/** Why an entry of the hand-in was left out of the map. */
export type DropReason =
  | 'bad-id'
  | 'reserved-id'
  | 'duplicate-id'
  | 'no-title'
  | 'too-many'
  | 'no-entry'
  | 'only-tests'
  | 'unknown-files'
  | 'self-parent'
  | 'unknown-parent'
  | 'parent-loop';
export interface MapDrop {
  id: string;
  reason: DropReason;
}

/** What the planner hands in, before it is checked. Ids and paths are checked by `validateMap`, which also clips the text. */
export interface RawTopic {
  id: string;
  title: string;
  summary: string;
  parent?: string | null;
  importance: number;
  files: Array<{ path: string; role: string; starts?: string[] }>;
  aliases?: string[];
  related?: string[];
  dependsOn?: string[];
}
export interface RawMap {
  /** One paragraph on what the system is for and how its functionalities fit together, in the order things happen. */
  systemPicture: string;
  topics: RawTopic[];
  settingsFiles?: string[];
}

// The schema only bounds sizes, so a long summary or an odd role is clipped or left out by `validateMap`, and is not turned into a
// schema error the model could not act on: nothing is sent back.
const rawTopic = z.object({
  id: z.string().max(200),
  title: z.string().max(2_000),
  summary: z.string().max(5_000),
  parent: z.string().max(200).nullish(),
  importance: z.number(),
  files: z
    .array(
      z.object({
        path: z.string().max(400),
        role: z.string().max(20),
        starts: z.array(z.string().max(500)).max(100).optional(),
      }),
    )
    .max(300),
  aliases: z.array(z.string().max(300)).max(50).optional(),
  related: z.array(z.string().max(200)).max(100).optional(),
  dependsOn: z.array(z.string().max(200)).max(100).optional(),
});
export const mapInput: z.ZodType<RawMap> = z.object({
  systemPicture: z
    .string()
    .max(10_000)
    .describe(
      `One paragraph, at most ${SYSTEM_PICTURE_CHARS} characters, on what the system is for and how its functionalities fit together, in the order things happen.`,
    ),
  topics: z.array(rawTopic).max(200),
  settingsFiles: z.array(z.string().max(400)).max(200).optional(),
});

/** What the checks keep and what they leave out. Never a refusal: an empty `topics` means nothing usable was handed in. */
export interface MapCheck {
  topics: Topic[];
  files: TopicFile[];
  edges: TopicEdge[];
  notes: string[];
  dropped: MapDrop[];
  /** Paths of the indexed files the planner named as defining settings, in the order given, without repeats. */
  settingsFiles: string[];
  /** The picture of the whole system, as one clipped line of text. Empty when the planner handed in none that says anything. */
  systemPicture: string;
}

const normPath = (p: string): string =>
  p
    .replaceAll('\\', '/')
    .replace(/^(\.\/)+/, '')
    .trim();
const label = (id: string): string => `"${clean(id, 40)}"`;

/**
 * Checks a map the planner handed in against the index, once. The text fields should already be redacted: they are only clipped
 * here. Every valid entry is kept and each invalid one is dropped with a reason; a parent that is dropped takes its children with it
 * (their parent is then unknown). `known` holds the ids of topics that already exist when a map is added to: they are valid parents
 * and link targets, and an id among them is a duplicate. `derived` holds the ids among them that the app made by dividing a large
 * functionality (split.ts): they do not count against MAX_TOPICS, which limits what the planner makes.
 */
export function validateMap(
  raw: RawMap,
  ctx: { hasFile(rel: string): boolean; realRel(rel: string): string | undefined },
  o: { known?: ReadonlySet<string>; derived?: ReadonlySet<string> } = {},
): MapCheck {
  const known = o.known ?? new Set<string>();
  const notes: string[] = [];
  const dropped: MapDrop[] = [];
  const drop = (id: string, reason: DropReason): void => {
    dropped.push({ id: clean(id, 40), reason });
  };

  interface Kept {
    raw: RawTopic;
    topic: Topic;
    files: TopicFile[];
  }
  let kept: Kept[] = [];
  const seen = new Set<string>();
  const now = Date.now();
  for (const t of raw.topics) {
    const name = label(t.id);
    if (t.id === 'system' || t.id === 'settings') {
      drop(t.id, 'reserved-id');
      continue;
    }
    if (!ID.test(t.id)) {
      drop(t.id, 'bad-id');
      continue;
    }
    if (seen.has(t.id) || known.has(t.id)) {
      drop(t.id, 'duplicate-id');
      continue;
    }
    seen.add(t.id);
    const title = clean(t.title, TITLE_CHARS);
    if (!title) {
      drop(t.id, 'no-title');
      continue;
    }

    // Files: unknown paths are left out, the rest take the index's own casing, and a path named twice keeps its strongest role and its starts.
    const roles = new Map<string, TopicFile['role']>();
    const startsOf = new Map<string, string[]>();
    const unknown: string[] = [];
    for (const f of t.files) {
      const p = normPath(f.path);
      const rel = ctx.hasFile(p) ? p : ctx.realRel(p);
      if (rel === undefined) {
        unknown.push(clean(p, 80));
        continue;
      }
      const role = ROLES.includes(f.role) ? (f.role as TopicFile['role']) : 'support';
      const old = roles.get(rel);
      if (old === undefined || ROLE_RANK[role] < ROLE_RANK[old]) roles.set(rel, role);
      const starts = (f.starts ?? []).map((x) => clean(x, START_CHARS)).filter((x) => x !== '');
      if (starts.length > 0)
        startsOf.set(rel, [...new Set([...(startsOf.get(rel) ?? []), ...starts])].slice(0, MAX_STARTS));
    }
    if (unknown.length > 0) {
      notes.push(
        `Functionality ${name}: left out ${unknown.length} path${unknown.length === 1 ? '' : 's'} that are not in the project (${unknown.slice(0, 3).join(', ')}).`,
      );
    }
    const own: TopicFile[] = [...roles].map(([rel, role]) => {
      const starts = role === 'entry' ? startsOf.get(rel) : undefined;
      return { topicId: t.id, rel, role, ...(starts !== undefined ? { starts } : {}) };
    });
    if (own.length > 0 && own.every((f) => isTestPath(f.rel))) {
      drop(t.id, 'only-tests');
      continue;
    }
    if (!t.files.some((f) => f.role === 'entry')) {
      drop(t.id, 'no-entry');
      continue;
    }
    if (!own.some((f) => f.role !== 'support')) {
      drop(t.id, 'unknown-files');
      continue;
    }

    const seenAlias = new Set<string>();
    const aliases: string[] = [];
    for (const a of t.aliases ?? []) {
      const c = clean(a, ALIAS_CHARS);
      if (!c || seenAlias.has(c.toLowerCase())) continue;
      seenAlias.add(c.toLowerCase());
      aliases.push(c);
      if (aliases.length >= MAX_ALIASES) break;
    }
    const importance = Number.isFinite(t.importance) ? Math.min(5, Math.max(1, Math.round(t.importance))) : 3;
    kept.push({
      raw: t,
      files: own,
      topic: {
        id: t.id,
        kind: 'functionality',
        parent: t.parent ? t.parent : null,
        title,
        summary: clean(t.summary, SUMMARY_CHARS),
        importance,
        aliases,
        depth: 0,
        status: 'planned',
        updatedAt: now,
      },
    });
  }

  // The map has room for MAX_TOPICS in all; the entries past it, in the order given, are left out.
  const room = Math.max(0, MAX_TOPICS - [...known].filter((id) => !o.derived?.has(id)).length);
  if (kept.length > room) {
    for (const k of kept.slice(room)) drop(k.topic.id, 'too-many');
    kept = kept.slice(0, room);
  }

  // Parents: one that is the topic itself, or is not a topic of this map or of the existing one, drops the topic. Dropping a parent
  // makes its children's parent unknown in turn, so this runs until nothing changes. What is left and still never reaches a topic
  // with no parent is a loop.
  for (let changed = true; changed;) {
    changed = false;
    const ids = new Set(kept.map((k) => k.topic.id));
    kept = kept.filter((k) => {
      const parent = k.topic.parent;
      if (parent === null) return true;
      const bad =
        parent === k.topic.id ? 'self-parent' : !ids.has(parent) && !known.has(parent) ? 'unknown-parent' : null;
      if (bad === null) return true;
      drop(k.topic.id, bad);
      changed = true;
      return false;
    });
  }
  const parentOf = new Map(kept.map((k) => [k.topic.id, k.topic.parent] as const));
  const reachesRoot = (id: string): boolean => {
    const walked = new Set<string>();
    for (let cur: string | null | undefined = id; cur !== null; cur = parentOf.get(cur)) {
      if (cur === undefined || known.has(cur)) return true;
      if (walked.has(cur)) return false;
      walked.add(cur);
    }
    return true;
  };
  kept = kept.filter((k) => {
    if (reachesRoot(k.topic.id)) return true;
    drop(k.topic.id, 'parent-loop');
    return false;
  });

  // Edges: only between topics of this map and the existing ones.
  const byId = new Set(kept.map((k) => k.topic.id));
  const edges: TopicEdge[] = [];
  const edgeKeys = new Set<string>();
  let lost = 0;
  for (const k of kept) {
    const lists: Array<[string[], TopicEdge['kind']]> = [
      [k.raw.related ?? [], 'related'],
      [k.raw.dependsOn ?? [], 'depends-on'],
    ];
    for (const [list, kind] of lists) {
      for (const dst of list) {
        if (!byId.has(dst) && !known.has(dst)) {
          lost += 1;
          continue;
        }
        const key = `${k.topic.id}|${dst}|${kind}`;
        if (dst === k.topic.id || edgeKeys.has(key)) continue;
        edgeKeys.add(key);
        edges.push({ src: k.topic.id, dst, kind });
      }
    }
  }
  if (lost > 0) notes.push(`Left out ${lost} link${lost === 1 ? '' : 's'} to unknown functionality ids.`);

  const settings: string[] = [];
  for (const path of raw.settingsFiles ?? []) {
    const p = normPath(path);
    const rel = ctx.hasFile(p) ? p : ctx.realRel(p);
    if (rel !== undefined && !settings.includes(rel) && settings.length < MAX_SETTINGS_FILES) settings.push(rel);
  }

  return {
    topics: kept.map((k) => k.topic),
    files: kept.flatMap((k) => k.files),
    edges,
    notes: notes.slice(0, MAX_NOTES),
    dropped,
    settingsFiles: settings,
    systemPicture: clean(raw.systemPicture, SYSTEM_PICTURE_CHARS),
  };
}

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

/** The meta key of the ids of the functionalities the app made by dividing a large one (a JSON list). */
export const SPLIT_CHILDREN_KEY = 'map-split-children';

/** The ids of the functionalities the app made by dividing a large one: they do not count against MAX_TOPICS. */
export function splitChildrenOf(store: Store): Set<string> {
  try {
    const v = JSON.parse(store.meta.get(SPLIT_CHILDREN_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(v) ? v.map(String) : []);
  } catch {
    return new Set();
  }
}

export function addSplitChildren(store: Store, ids: readonly string[]): void {
  store.meta.set(SPLIT_CHILDREN_KEY, JSON.stringify([...new Set([...splitChildrenOf(store), ...ids])].sort()));
}

/** The files the planner named as defining settings, as stored by the build. */
export function settingsFilesOf(store: Store): string[] {
  try {
    const v = JSON.parse(store.meta.get(SETTINGS_FILES_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** The picture of the whole system the planner handed in, as stored by the build. Empty when there is none. */
export function systemPictureOf(store: Store): string {
  return store.meta.get(SYSTEM_PICTURE_KEY) ?? '';
}
