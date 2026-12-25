import { basename } from 'node:path';
import type { Reference, SourceDocument } from '../../../shared/types';
import type { Store } from '../index/store';
import { Slicer } from '../lookup/slicer';
import type { Span, Told } from '../lookup/behind';
import { NAMING, type Hit, type Lookup, type Place, type Question } from '../lookup/lookup';
import type { GuidePassage } from '../model/guide';
import { buildEvidence, type Evidence, type EvidenceOptions } from '../retrieve/evidence';
import { cleanTitle } from './prompt';
import { MAX_TOPICS } from '../understand/map';
import { citationsOf } from '../understand/guide/citations';
import { staleParagraphs } from '../understand/guide/notes';
import { readOpening } from '../understand/guide/opening';
import { withWhy } from '../understand/page-why';

// The documents a question is answered from: the overview of the project, what was looked up for the question, and the
// history. All of it is text of project files, of history and of model replies about them: it is data in fenced documents,
// and every line of it comes from the redacted index. The passages, the count and what is told about the lines shown are
// held to their own room where they are made (lookup/passages.ts, counts.ts, behind.ts).

/** The most characters of pieces of code and settings one question gets. */
export const CODE_CHARS = 24_000;
/** Less room than this is not filled with a piece that happens to be short enough. */
const LEAST_ROOM = 500;
/** The other places told about, by their sentence. */
export const PLACES_SHOWN = 15;
/** The overview is sent whole; only an index no preparation wrote could hold more than this. */
const OVERVIEW_CHARS = 60_000;
/** The most of a piece's scope and of a place's sentence that is told. */
const SCOPE_CHARS = 200;
const SAYS_CHARS = 500;
const NOTE_FILES = 12;
/** The most paths one overview asks the index about, for the files under its blocks. */
const OVERVIEW_LOOKUPS = 2_000;

export const OVERVIEW_NOTE = 'system';

/** What the lookup gave for one question. */
export interface Found {
  hits: readonly Hit[];
  passages: readonly GuidePassage[];
  places: readonly Place[];
  counts: string;
  /** True while the index still holds a file of this path; asked of a hit or a place only as it is about to be shown. */
  held?(rel: string): boolean;
  /** The loaded project this came from: what was made ahead for it is kept by it. */
  from?: object;
  /** What was changed and decided about these lines; read from the index when the pieces shown are known. */
  behind(shown: readonly Span[]): readonly Told[];
}

export async function foundBy(lookup: Lookup, store: Store, q: Question): Promise<Found> {
  // In turns: on a large project this takes longer than the main process may be held.
  const slicer = new Slicer();
  const hits = await lookup.findInTurns(q, slicer);
  await slicer.pause();
  // The lookup may be behind the index: what was deleted, excluded or since taken for a secret file is still in memory. So
  // nothing of a file or a note that the index no longer holds is given, and one that is left out takes no room, so that the
  // next in line has it. A file that only changed is given as it was until the new lookup is ready. An index that has not
  // moved since the lookup was loaded holds all of it, and is not asked.
  const behind = lookup.stamp !== store.lookup.stamp();
  const files = new Map<string, boolean>();
  const held = (rel: string): boolean => {
    if (!behind) return true;
    let is = files.get(rel);
    if (is === undefined) files.set(rel, (is = store.lookup.holds(rel)));
    return is;
  };
  const written = (noteId: string): boolean => {
    const note = store.notes.get(noteId);
    return note !== undefined && note.status !== 'dropped';
  };
  /** The first of them that are held, whose names say which passages go with them. */
  const naming: Hit[] = [];
  for (const h of hits) {
    if (held(h.rel)) naming.push(h);
    if (naming.length === NAMING) break;
  }
  return {
    hits,
    from: lookup,
    held,
    passages: lookup.passages(q, naming, (p) => written(p.noteId)).map((p) => ({ ...p, files: p.files.filter(held) })),
    places: lookup.places(q),
    counts: lookup.counts(store, q.question, held),
    behind: (shown) => lookup.behind(store, q.question, shown),
  };
}

const IMPORT =
  /^(?:import\s[\w.{}*,\s"'/@-]+(?:from\s+["'][^"']+["'])?;?|from\s+\S+\s+import\s.*|using\s+[\w.]+;|package\s+[\w.]+;?|"[\w./-]+")$/;
/** A name before a quoted path, an import when the path has a dot inside: looked for apart, or a long path of dots is cut every way. */
const NAMED_PATH = /^\w+\s+"([\w./-]+)"$/;
const isImport = (line: string): boolean =>
  IMPORT.test(line) || (NAMED_PATH.exec(line)?.[1].slice(1, -1).includes('.') ?? false);
/** A longer line is no import line: the pattern above tries too many ways on a long one. */
const IMPORT_LINE = 500;
const LICENCE = /copyright|spdx-license|licensed under|apache license|all rights reserved/i;
const DOCUMENT = /\.(md|adoc|rst|txt)$/i;
const STEPS = 12;

const indent = (line: string): number => /^\s*/.exec(line)![0].replace(/\t/g, '    ').length;

/**
 * A piece written small: no blank lines, one space for each step of indentation (the depth says what belongs to what), runs of
 * white space as one, and in code no import lines and no licence head.
 */
export function small(file: string, text: string): string {
  const code = !DOCUMENT.test(file);
  const lines = text.split('\n').flatMap((line) => {
    const said = line.trim();
    if (said === '' || (code && (LICENCE.test(said) || (said.length <= IMPORT_LINE && isImport(said))))) return [];
    return [{ width: indent(line), said }];
  });
  const least = lines.reduce((m, l) => Math.min(m, l.width), Infinity);
  const step = new Map([...new Set(lines.map((l) => l.width))].sort((a, b) => a - b).map((w, i) => [w, i]));
  return lines
    .map(
      (l) => ' '.repeat(Math.min(STEPS, l.width === least ? 0 : step.get(l.width)!)) + l.said.replace(/\s{2,}/g, ' '),
    )
    .join('\n');
}

/** A block with the reference a citation of it becomes; none for what stands for no one place. */
interface Item {
  text: string;
  ref?: (blockId: string) => Reference;
}
interface Part {
  kind: SourceDocument['kind'];
  title: string;
  items: Item[];
  cacheable?: true;
}

/** What a request says of a text of the guide that was not yet written again after its code changed. */
const OUT_OF_DATE = 'written before its code last changed';
/** A shorter sentence of a passage may stand in any paragraph, so it says nothing of where the passage is from. */
const TELLING_CHARS = 20;

/** True when a sentence of the passage stands in one of these paragraphs: a passage is cut out of them, or holds them. */
function isFrom(passage: string, paragraphs: readonly string[]): boolean {
  return passage.split(/\n+|(?<=[.!?])\s+/).some((line) => {
    // What a paragraph cut in two is led by is not in it.
    const said = line
      .replace(/^\*\*[^*]{1,90}\*\*, continued\. /, '')
      .replace(/\s+/g, ' ')
      .trim();
    return said.length >= TELLING_CHARS && paragraphs.some((p) => p.includes(said));
  });
}

/** The overview cut before each part it lists: the pieces together are the text, byte for byte. */
function cutByParts(text: string): string[] {
  const list = /^# The parts[ \t]*$/m.exec(text);
  if (!list) return [text];
  const heading = /^### /gm;
  heading.lastIndex = list.index;
  const starts: number[] = [];
  for (let m = heading.exec(text); m && starts.length < MAX_TOPICS; m = heading.exec(text)) starts.push(m.index);
  return [0, ...starts].map((from, i) => text.slice(from, starts[i]));
}

/**
 * The paths asked about that the index holds, each asked once, and no more than so many in all. Asked by the path as it is
 * written, which the index answers without reading through the file table: a question must not wait for the size of the
 * project. What a stored guide names was checked against the index when it was stored.
 */
function heldPaths(store: Store): (path: string) => string | undefined {
  const asked = new Map<string, string | undefined>();
  return (path) => {
    if (!asked.has(path)) {
      if (asked.size === OVERVIEW_LOOKUPS) return undefined;
      const rel = path.replaceAll('\\', '/');
      asked.set(path, store.lookup.holds(rel) ? rel : undefined);
    }
    return asked.get(path);
  };
}

/** The files a block of the overview names and the index holds: those listed for it first, then those its text cites. */
function filesNamed(block: string, listed: readonly string[], held: (path: string) => string | undefined): string[] {
  const out = new Set<string>();
  for (const path of [...listed, ...citationsOf(block)]) {
    const rel = held(path);
    if (rel !== undefined) out.add(rel);
    if (out.size === NOTE_FILES) break;
  }
  return [...out];
}

interface Block {
  text: string;
  files: string[];
}
/**
 * The blocks of the overview with the files under each, as last made for a loaded project. Cutting a whole overview and
 * reading what it names is work a question must not wait for; it is done again when the note or the index has changed.
 */
const madeFor = new WeakMap<object, { text: string; at: string; blocks: Block[] }>();

/** The overview as it may be sent, if the project has one. */
function overviewNote(store: Store) {
  const note = store.notes.get(OVERVIEW_NOTE);
  return note && note.status !== 'failed' && note.status !== 'dropped' && note.text.trim() !== '' ? note : undefined;
}

function blocksOf(store: Store, note: NonNullable<ReturnType<typeof overviewNote>>, from?: object): Block[] {
  const at = `${note.updatedAt} ${store.lookup.stamp()}`;
  const kept = from && madeFor.get(from);
  if (kept && kept.at === at && kept.text === note.text) return kept.blocks;
  const held = heldPaths(store);
  const blocks = cutByParts(note.text.slice(0, OVERVIEW_CHARS).toWellFormed()).map((block, i): Block => {
    // What the whole chapter names was found when it was written; a part lists its files on a line of its own.
    const listed =
      i === 0 ? note.links.map((l) => l.path) : (readOpening(`# The parts\n${block}`, held).parts[0]?.files ?? []);
    return { text: block, files: filesNamed(block, listed, held) };
  });
  if (from) madeFor.set(from, { text: note.text, at, blocks });
  return blocks;
}

/** Makes the blocks of the overview for a project just loaded, before a question asks for them. */
export function readyOverview(store: Store, from: object): void {
  const note = overviewNote(store);
  if (note) blocksOf(store, note, from);
}

/** One block for the text on the whole system and one for each part, so that a citation shows the files of its own. */
function overview(store: Store, projectDir: string, from?: object): Part {
  const note = overviewNote(store);
  return {
    kind: 'note',
    title: `Overview of ${cleanTitle(basename(projectDir))}`,
    items: (note ? blocksOf(store, note, from) : []).map(({ text, files }, i): Item => ({
      text: (i === 0 && note!.status === 'stale' ? `This overview was ${OUT_OF_DATE}.\n` : '') + text,
      ref: (blockId) => ({
        kind: 'note',
        blockId,
        noteId: OVERVIEW_NOTE,
        title: note!.title,
        updatedAt: note!.updatedAt,
        ...(note!.status === 'stale' ? { stale: true } : {}),
        ...(files.length > 0 ? { files } : {}),
      }),
    })),
    cacheable: true,
  };
}

const day = (ts: number): string => new Date(ts).toISOString().slice(0, 10);

/** One block for each run of passages under one heading. */
function explanations(store: Store, passages: readonly GuidePassage[]): Part {
  const runs: GuidePassage[][] = [];
  for (const p of passages) {
    const run = runs.at(-1);
    if (run && run[0].noteId === p.noteId && run[0].head === p.head) run.push(p);
    else runs.push([p]);
  }
  const stale = new Map<string, string[]>();
  const items = runs.map((run): Item => {
    const [first] = run;
    const note = store.notes.get(first.noteId);
    let changed = stale.get(first.noteId);
    if (!changed) {
      // Only a note that is out of date is looked through.
      changed = note?.status === 'stale' ? staleParagraphs(store, note.id, withWhy(note.text, [])) : [];
      stale.set(first.noteId, changed);
    }
    const marked = run.some((p) => isFrom(p.text, changed));
    const files = [...new Set(run.flatMap((p) => p.files))].slice(0, NOTE_FILES);
    return {
      text: `${first.head}${marked ? ` (${OUT_OF_DATE})` : ''}\n${run.map((p) => p.text).join('\n\n')}`,
      ref: (blockId) => ({
        kind: 'note',
        blockId,
        noteId: first.noteId,
        title: note?.title ?? first.chapter,
        updatedAt: note?.updatedAt ?? 0,
        ...(note?.status === 'stale' ? { stale: true } : {}),
        ...(files.length > 0 ? { files } : {}),
      }),
    };
  });
  return { kind: 'note', title: 'Explanations that fit the question', items };
}

/** The reference to lines of a file, dated by the file as the index read it. */
function lines(store: Store, path: string, startLine: number, endLine: number): (blockId: string) => Reference {
  return (blockId) => {
    const changed = store.lookup.mtimeOf(path);
    return { kind: 'code', blockId, path, startLine, endLine, date: changed === undefined ? '' : day(changed) };
  };
}

/** The pieces in the order found, as many as the room holds, and where they stand. */
function pieces(store: Store, { hits, held }: Found): { part: Part; shown: Span[] } {
  const items: Item[] = [];
  const shown: Span[] = [];
  let used = 0;
  for (const h of hits) {
    const body = small(h.rel, h.text);
    if (body === '') continue;
    const scope = h.scope ? ` in ${h.scope.slice(0, SCOPE_CHARS)}` : '';
    const text = `${h.rel} [${h.l0}]${scope}\n${body}`;
    const fits = used + text.length <= CODE_CHARS;
    if (!fits && CODE_CHARS - used >= LEAST_ROOM) continue;
    if (held && !held(h.rel)) continue;
    if (!fits) break;
    used += text.length;
    items.push({ text, ref: lines(store, h.rel, h.l0, h.l1) });
    shown.push({ rel: h.rel, l0: h.l0, l1: h.l1 });
  }
  return { part: { kind: 'code', title: 'Code and settings', items }, shown };
}

function otherPlaces(store: Store, { places, held }: Found, shown: readonly Span[]): Part {
  const items: Item[] = [];
  for (const p of places) {
    if (items.length === PLACES_SHOWN) break;
    if (shown.some((s) => s.rel === p.rel && s.l0 <= p.l0 && s.l1 >= p.l0) || (held && !held(p.rel))) continue;
    items.push({
      text: `${p.rel}:${p.l0}-${p.l1}: ${p.says.slice(0, SAYS_CHARS)}`,
      ref: lines(store, p.rel, p.l0, p.l1),
    });
  }
  return { kind: 'code', title: 'Other places in the code', items };
}

const one = (kind: Part['kind'], title: string, text: string): Part => ({
  kind,
  title,
  items: text === '' ? [] : [{ text }],
});

/** How the history documents name a commit and a decision, for the reference under what is told about one. */
export type Labels = Pick<EvidenceOptions, 'decision' | 'commitFiles'>;

/** The reference the history documents give this commit or decision: the one they would make of its own document. */
function cited(store: Store, projectDir: string, labels: Labels, told: Told): Item['ref'] {
  const locator = 'commit' in told ? told.commit : told.decision.id;
  const source = 'commit' in told ? 'git' : 'decisions';
  const doc =
    store.docs.docsByLocator(source, locator)[0] ??
    ('decision' in told
      ? { kind: 'decision' as const, source, locator, ts: told.decision.decidedAt, text: told.decision.statement }
      : undefined);
  if (!doc) return undefined;
  const ref = buildEvidence([{ ...doc, id: 0, score: 0 }], { projectDir, sessionTitle: () => undefined, ...labels })
    .references.S1;
  return ref && ((blockId) => ({ ...ref, blockId }));
}

function looked(store: Store, found: Found, projectDir: string, labels: Labels): Part[] {
  const code = pieces(store, found);
  return [
    explanations(store, found.passages),
    code.part,
    otherPlaces(store, found, code.shown),
    one(
      'note',
      "Where the question's words occur in the code and settings (the project's text documents are not read)",
      found.counts,
    ),
    {
      kind: 'history',
      title: 'What was changed and decided about the lines shown',
      items: found.behind(code.shown).map((told) => ({
        text: told.text,
        ref: cited(store, projectDir, labels, told),
      })),
    },
  ];
}

/** A block of the history as it was, under the reference it had. */
function kept(history: Evidence, id: string): ((blockId: string) => Reference) | undefined {
  const ref = Object.hasOwn(history.references, id) ? history.references[id] : undefined;
  return ref && ((blockId) => ({ ...ref, blockId }));
}

/**
 * The history that was looked up, its documents of history as one, a block for each of them under its title. The block is
 * cited as the first thing in it, and lists the files of all of them. The lines of code a decision rests on stay documents
 * of their own.
 */
function past(history: Evidence): Part[] {
  const together: Item[] = [];
  const apart: Part[] = [];
  for (const d of history.documents) {
    if (d.kind !== 'history') {
      apart.push({
        kind: d.kind,
        title: d.title,
        items: d.blocks.map((b) => ({ text: b.text, ref: kept(history, b.id) })),
      });
      continue;
    }
    const files = [
      ...new Set(
        d.blocks.flatMap((b) => {
          const r = history.references[b.id];
          return r?.kind === 'history' ? (r.files ?? []) : [];
        }),
      ),
    ].slice(0, NOTE_FILES);
    const first = kept(history, d.blocks[0]?.id ?? '');
    together.push({
      text: `${d.title}\n${d.blocks.map((b) => b.text).join('\n\n')}`,
      ref:
        first &&
        ((blockId) => {
          const r = first(blockId);
          return r.kind === 'history' && files.length > 0 ? { ...r, files } : r;
        }),
    });
  }
  return [{ kind: 'history', title: "From the project's history", items: together }, ...apart];
}

/**
 * The documents of one question, in the order they are sent: the overview first, which every question of a project sends byte
 * for byte, then what was looked up, then the history. `found` is null when nothing could be looked up.
 */
export function givenEvidence(
  store: Store,
  o: { projectDir: string; found: Found | null; history: Evidence; labels?: Labels },
): Evidence {
  const parts = [
    overview(store, o.projectDir, o.found?.from),
    ...(o.found ? looked(store, o.found, o.projectDir, o.labels ?? {}) : []),
    ...past(o.history),
  ];
  const documents: SourceDocument[] = [];
  const references: Record<string, Reference> = {};
  let n = 0;
  let totalChars = 0;
  for (const part of parts) {
    if (part.items.length === 0) continue;
    const blocks = part.items.map(({ text, ref }) => {
      const id = `S${++n}`;
      if (ref) references[id] = ref(id);
      totalChars += text.length;
      return { id, text };
    });
    documents.push({
      id: `D${documents.length + 1}`,
      kind: part.kind,
      title: part.title,
      blocks,
      ...(part.cacheable ? { cacheable: true } : {}),
    });
  }
  return { documents, references, totalChars };
}
