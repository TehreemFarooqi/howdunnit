import type { Store } from '../index/store';
import { CODE_CHARS, handedChars } from './flow-code';
import { addSplitChildren, attachDecisions } from './map';
import type { Topic, TopicEdge, TopicFile } from '../model/topic';
import { placeUnownedFiles } from './ownership';

// A functionality whose code is larger than what a page's writer is handed (CODE_CHARS) is divided by the app, by folder, with no model
// call and nothing sent back to the planner. Its files are grouped by their deepest common folder; sibling groups are joined into their
// parent folder, smallest first, while the joined group fits; each group becomes a functionality of its own, titled with the original's
// title and the folder's last one or two names as words (never a full path), and with the original's own parent as its parent, so the hierarchy does not dangle. The original keeps no files and is
// dropped from the map (it has no page of its own: its parts are listed in its place, under titles that begin with its title). A folder is never divided: its files stay together, and a single file larger than the
// budget stays in its group (the writer is given that file's outline, see flow-code.ts).

const MAX_ID = 40;
const MAX_TITLE = 80;
const TOP_LEVEL = 'top level';

export interface FolderGroup {
  /** The deepest folder that holds every file of the group; empty for the project root. */
  folder: string;
  rels: string[];
  size: number;
}

interface Node {
  path: string;
  files: string[];
  kids: Map<string, Node>;
}

const dirsOf = (rel: string): string[] => rel.split('/').slice(0, -1);

function commonDir(rels: string[]): string {
  let common = dirsOf(rels[0]);
  for (const rel of rels) {
    const d = dirsOf(rel);
    let n = 0;
    while (n < common.length && n < d.length && common[n] === d[n]) n++;
    common = common.slice(0, n);
  }
  return common.join('/');
}

/**
 * Groups files by folder so that each group is no larger than `budget` where the folders allow it. A folder that fits with everything
 * below it is one group; one that does not is divided into what is below it, and the smallest of those groups are joined into the folder
 * while the joined group fits. The same files in any order give the same groups.
 */
export function groupByFolder(sizes: ReadonlyMap<string, number>, budget: number): FolderGroup[] {
  const root: Node = { path: '', files: [], kids: new Map() };
  for (const rel of [...sizes.keys()].sort()) {
    let at = root;
    for (const d of dirsOf(rel)) {
      let next = at.kids.get(d);
      if (!next) {
        next = { path: at.path === '' ? d : `${at.path}/${d}`, files: [], kids: new Map() };
        at.kids.set(d, next);
      }
      at = next;
    }
    at.files.push(rel);
  }
  const sum = (rels: string[]): number => rels.reduce((n, r) => n + (sizes.get(r) ?? 0), 0);
  const all = (node: Node): string[] => [...node.files, ...[...node.kids.values()].flatMap(all)];
  const group = (rels: string[]): FolderGroup => ({
    folder: commonDir(rels),
    rels: rels.slice().sort(),
    size: sum(rels),
  });

  const pack = (node: Node): FolderGroup[] => {
    const rels = all(node);
    if (rels.length === 0) return [];
    if (sum(rels) <= budget) return [group(rels)];
    const groups = [...node.kids.values()].flatMap(pack);
    if (node.files.length > 0) groups.push(group(node.files));
    groups.sort((a, b) => a.size - b.size || a.folder.localeCompare(b.folder) || a.rels[0].localeCompare(b.rels[0]));
    const joined: FolderGroup[] = [];
    let total = 0;
    for (const g of groups) {
      if (total + g.size > budget) break;
      joined.push(g);
      total += g.size;
    }
    if (joined.length < 2) return groups;
    return [group(joined.flatMap((g) => g.rels)), ...groups.slice(joined.length)];
  };
  return pack(root).sort((a, b) => a.folder.localeCompare(b.folder) || a.rels[0].localeCompare(b.rels[0]));
}

const slugOf = (folder: string): string => {
  const slug =
    folder
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'top';
  // A folder named `detail` or `part-<n>` gets a `dir-` prefix, so the ids of parts already split stay as they are.
  return /^(detail|part-\d+)$/.test(slug) ? `dir-${slug}` : slug;
};

const trimDashes = (s: string): string => s.replace(/-+$/, '');

/** `<parent>--<slug>` within MAX_ID characters, made unique among `taken`, which it adds the id to. */
function childId(parent: string, folder: string, taken: Set<string>): string {
  let slug = slugOf(folder);
  let head = parent;
  if (head.length + 2 + slug.length > MAX_ID) {
    slug = trimDashes(slug.slice(0, Math.max(8, MAX_ID - 2 - head.length)));
    head = trimDashes(head.slice(0, MAX_ID - 2 - slug.length));
  }
  const base = `${head}--${slug}`;
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base.slice(0, MAX_ID - `-${n}`.length)}-${n}`;
  taken.add(id);
  return id;
}

/** Folders that only hold the source of a project and say nothing about what is in them; a title leaves them out when they come first. */
const SOURCE_FOLDERS = new Set(['src', 'source', 'sources', 'lib', 'internal', 'pkg']);

/** A folder's last one or two names as words: separators become spaces, a leading source folder is dropped, and it is never a full path. */
function folderWords(folder: string): string {
  const names = folder.split('/').filter((n) => n !== '');
  while (names.length > 0 && SOURCE_FOLDERS.has(names[0].toLowerCase())) names.shift();
  const words = names
    .slice(-2)
    .map((n) => n.replace(/[-_.]+/g, ' ').trim())
    .filter((n) => n !== '')
    .join(' ');
  return words === '' ? TOP_LEVEL : words;
}

/** The title of a child: the parent's title, then where the child is, in words. */
export function childTitle(parent: string, folder: string): string {
  const where = folderWords(folder);
  return `${parent.slice(0, Math.max(10, MAX_TITLE - where.length - 2))}: ${where}`.slice(0, MAX_TITLE);
}

export interface Split {
  parent: string;
  children: string[];
  /** The child each file went to, by path. */
  moved: Map<string, string>;
}

/**
 * Divides every live functionality whose code is larger than `budget` (what its writer is handed). Stores the result in one step and
 * returns what it did; a second call finds nothing larger than its folders allow and does nothing.
 */
export function splitOversized(store: Store, o: { budget?: number } = {}): Split[] {
  const budget = o.budget ?? CODE_CHARS;
  const topics = store.topics.all();
  const taken = new Set(topics.map((t) => t.id));
  const filesOf = new Map(topics.map((t) => [t.id, store.topics.topicFiles(t.id)] as const));
  // Only the files a live functionality owns are measured.
  const owned = new Set(
    topics.filter((t) => t.status !== 'dropped').flatMap((t) => (filesOf.get(t.id) ?? []).map((f) => f.rel)),
  );
  const chars = handedChars(
    store,
    store.fileTable.fileIndexRows().filter((r) => owned.has(r.rel)),
  );

  const done: Split[] = [];
  const children: Topic[] = [];
  const childFiles: TopicFile[] = [];
  const now = Date.now();
  for (const t of topics) {
    if (t.status === 'dropped') continue;
    const files = filesOf.get(t.id) ?? [];
    const sizes = new Map(files.map((f) => [f.rel, chars.get(f.rel) ?? 0] as const));
    if ([...sizes.values()].reduce((n, c) => n + c, 0) <= budget) continue;
    const groups = groupByFolder(sizes, budget);
    if (groups.length < 2) continue;
    const split: Split = { parent: t.id, children: [], moved: new Map() };
    const titles = new Set<string>();
    for (const g of groups) {
      const id = childId(t.id, g.folder, taken);
      let title = childTitle(t.title, g.folder);
      for (let n = 2; titles.has(title); n++)
        title = `${childTitle(t.title, g.folder).slice(0, MAX_TITLE - ` (${n})`.length)} (${n})`;
      titles.add(title);
      children.push({
        id,
        kind: 'functionality',
        parent: t.parent,
        title,
        summary: t.summary,
        importance: t.importance,
        aliases: t.aliases,
        depth: 0,
        status: 'planned',
        updatedAt: now,
      });
      split.children.push(id);
      for (const rel of g.rels) {
        const f = files.find((x) => x.rel === rel)!;
        childFiles.push({ ...f, topicId: id });
        split.moved.set(rel, id);
      }
    }
    filesOf.set(t.id, []);
    done.push(split);
  }
  if (done.length === 0) return done;

  const edges = new Map<string, TopicEdge>();
  const addEdge = (e: TopicEdge): void => void edges.set(`${e.src}|${e.dst}|${e.kind}`, e);
  for (const t of topics) for (const e of store.topics.topicEdges(t.id)) addEdge(e);
  for (const s of done)
    for (const e of [...edges.values()]) {
      if (e.src !== s.parent && e.dst !== s.parent) continue;
      for (const c of s.children) addEdge(e.src === s.parent ? { ...e, src: c } : { ...e, dst: c });
    }
  addSplitChildren(
    store,
    children.map((c) => c.id),
  );
  store.topics.replaceMap(
    [...topics, ...children],
    [...[...filesOf.values()].flat(), ...childFiles],
    [...edges.values()],
  );
  for (const s of done) store.topics.setTopicState(s.parent, { status: 'dropped' });
  return done;
}

/**
 * What a build does to the stored map before any page is written: every file of code no functionality owns is placed, then a
 * functionality larger than a writer is handed is divided, and when anything was divided the decision records are attached again, so
 * the children have their records (the records were attached to the original). Returns the files that were placed, each with the
 * functionality that holds it now.
 */
export function ownAndSplit(store: Store, o: { budget?: number } = {}): TopicFile[] {
  const placed = placeUnownedFiles(store);
  const done = splitOversized(store, o);
  if (done.length === 0) return placed;
  attachDecisions(store);
  const moved = new Map(done.flatMap((d) => [...d.moved]));
  return placed.map((f) => ({ ...f, topicId: moved.get(f.rel) ?? f.topicId }));
}
