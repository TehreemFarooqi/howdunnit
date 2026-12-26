import type { Store } from '../../../brain/index/store';
import { importantFiles } from '../../../brain/understand/important-files';
import { FUNCTIONALITY_NOTE_KIND, MAX_TOPICS, attachDecisions, coverage } from '../../../brain/understand/map';
import { decisionLinks, whyOfTopic, withWhy } from '../../../brain/understand/page-why';
import { clearStaleReasons } from '../../../brain/understand/refresh';
import { renderFacts } from '../../../brain/understand/facts/render';
import {
  isStale,
  paragraphLines,
  paragraphsOf,
  SAID_DROP,
  SAID_KEEP,
  standing,
  writtenHash,
  type Resting,
} from '../../../brain/understand/guide/anchors';
import {
  declinedIds,
  GUIDE_UNREWRITTEN_KEY,
  unrewritten,
  GUIDE_DECLINED_KEY,
  GUIDE_DUE_KEY,
  GUIDE_GONE_KEY,
  GUIDE_KEYS_KEY,
  GUIDE_ROOM_KEY,
  keptKeys,
} from '../../../brain/understand/guide/kept';
import * as guide from '../../../brain/understand/guide/notes';
import { factSubject, factTexts, isFactKey } from '../../../brain/understand/guide/fact-anchors';
import { heldPath } from '../../../brain/understand/guide/citations';
import { readOpening, titleKey, unlisted } from '../../../brain/understand/guide/opening';
import { fileBlock } from '../../../brain/understand/guide/pack';
import { refreshMessage, refreshSystem, type RefreshAsk } from '../../../brain/understand/guide/prompts';
import { readRefreshReply, type Answer, type RefreshReply } from '../../../brain/understand/guide/refresh-reply';
import type { Fact } from '../../../brain/model/fact';
import type { GuidePart } from '../../../brain/model/guide';
import type { NoteNode } from '../../../brain/model/note';
import type { Topic } from '../../../brain/model/topic';
import { classifyAgentError } from '../../llm/errors';
import { getLlmProvider } from '../../llm/registry';
import { endOfRun, failRun, replyBegan, runStage, SYSTEM_FINAL_KEY } from './context';
import type { PageCall } from './stage-guide';
import { forgetImportant, newImportantFiles, seeImportant } from './stage-map';
import { breathe } from './stage-files';
import { runPool, type PoolJob } from './pool';
import { readMap } from './stored-notes';
import type { BuildContext, PageOutcome, StopReason } from './types';

// After the code changed, only the paragraphs of the guide that rest on changed files are written again. Which notes are out
// of date is decided by the staleness pass (understand/refresh.ts); which of their paragraphs, by the files each paragraph
// rests on. What was not answered keeps its old text and its old hashes, so that it stays out of date; what still holds gets
// the hashes of today. Each reply is stored in one transaction, so that no call undoes what another stored.

/** The project text a request holds when the provider states none. */
const DEFAULT_CHARS = 200_000;
/** A room is never halved below this, nor more often than HALVINGS. */
const LEAST_CHARS = 125_000;
const HALVINGS = 2;
/** What a call may write, and the most read of a reply. */
export const OUTPUT_TOKENS = 48_000;
export const REPLY_CHARS = 200_000;
/** What a run asks for, and asks once more when it had no answer. */
const ASKS = 2;
/** A new paragraph, and what a part is given of new ones. */
const PARAGRAPH_CHARS = 4_000;
/** The most new files the writer is shown at a time; a run goes on until it was shown every one. */
const NEW_FILES = 40;
/** The most parts that left are told to the writer. */
const GONE_PARTS = 40;

/** The room for the project text in the requests of one run. */
export interface Room {
  chars: number;
  halvings: number;
  /**
   * The room as the refusals of the request itself would have left it, or undefined when there was none. A passing rate
   * limit is no reason to give later runs less.
   */
  forSize?: number;
  /** The room the run began with. */
  start: number;
}

const canHalve = (room: Room): boolean => room.halvings < HALVINGS && room.chars > LEAST_CHARS;

const half = (chars: number): number => Math.max(LEAST_CHARS, Math.floor(chars / 2));

/** Whether a smaller room there is left to take would hold less than the request that was sent. */
export function canShrink(room: Room, sent: number): boolean {
  let chars = room.chars;
  for (let left = HALVINGS - room.halvings; left > 0; left--) chars = half(chars);
  return chars < sent;
}

/** Halves the room until it holds less than `sent`, so that the same request is not sent again. */
export function halve(room: Room, forSize: boolean, sent: number): void {
  do {
    room.chars = half(room.chars);
    room.halvings++;
    if (forSize) room.forSize = half(room.forSize ?? room.start);
  } while (room.chars >= sent && canHalve(room));
}

/** Called once a call with this room was answered. */
export function keepRoom(ctx: BuildContext, room: Room): void {
  if (room.forSize !== undefined)
    ctx.store.meta.set(GUIDE_ROOM_KEY, `${ctx.llm.provider} ${ctx.llm.model}\n${room.forSize}`);
}

export function roomOf(ctx: BuildContext): Room {
  const stated = getLlmProvider(ctx.llm.provider).capabilities.promptChars ?? DEFAULT_CHARS;
  const kept = /^([^\n]*)\n(\d+)$/.exec(ctx.store.meta.get(GUIDE_ROOM_KEY) ?? '');
  const chars = kept && kept[1] === `${ctx.llm.provider} ${ctx.llm.model}` ? Math.min(stated, Number(kept[2])) : stated;
  return { chars, halvings: 0, start: chars };
}

/**
 * What to do with a request the provider did not take: send it again as it is, ask with less, or neither. A size the
 * provider names is believed at once. A refusal with no cause may be passing, so the request is sent once more; `again`
 * says that it was, and that this is the second refusal of the very same request.
 */
export function afterRefusal(
  ctx: BuildContext,
  err: unknown,
  room: Room,
  again: boolean,
  /** The size of the request that was refused, in bytes. */
  sent: number,
): 'again' | 'less' | null {
  const { category } = classifyAgentError(err, ctx.llm.provider);
  if (category === 'request refused' && !again) return 'again';
  const smaller = category === 'request refused' || category === 'too large' || category === 'no memory';
  return smaller && canShrink(room, sent) ? 'less' : null;
}

interface Due {
  parts: string[];
  chapters: string[];
}

const readDue = (store: Store): Due => {
  const due = JSON.parse(store.meta.get(GUIDE_DUE_KEY) ?? '{}') as Partial<Due>;
  return { parts: due.parts ?? [], chapters: due.chapters ?? [] };
};

const readGone = (store: Store): string[] => JSON.parse(store.meta.get(GUIDE_GONE_KEY) ?? '[]') as string[];
const writeGone = (store: Store, titles: readonly string[]): void =>
  store.meta.set(GUIDE_GONE_KEY, JSON.stringify(titles.slice(-GONE_PARTS)));

const liveTopics = (store: Store): Topic[] => store.topics.all().filter((t) => t.status !== 'dropped');

/** A note of the guide as its paragraphs are dealt with. */
interface Page {
  node: NoteNode;
  /** The lines whose paragraphs are counted; of the opening those before the list of parts. */
  lines: guide.Line[];
  /** The list of parts of the opening, which rests on nothing. */
  tail: string;
  /** For each paragraph, the numbers of its lines. */
  blocks: number[][];
  /** For each paragraph, what it rests on. */
  rests: Resting[][];
}

function pageOf(store: Store, node: NoteNode): Page {
  const all = node.id === 'settings' || node.id === 'system' ? node.text : withWhy(node.text, []);
  const at = node.id === 'system' ? all.split('\n').findIndex((l) => l.trim() === '# The parts') : -1;
  const lines = all.split('\n');
  const head = at < 0 ? all : lines.slice(0, at).join('\n');
  const rests: Resting[][] = [];
  for (const a of store.anchors.ofNote(node.id)) (rests[a.para] ??= []).push({ rel: a.rel, hash: a.hash });
  const texts = head.split('\n');
  const blocks = paragraphLines(texts);
  const hash = guide.hashNow(store);
  const filled = blocks.map((_, i) => standing(rests[i] ?? [], hash));
  return {
    node,
    lines: guide.linesOf(head, filled),
    tail: at < 0 ? '' : lines.slice(at).join('\n'),
    blocks,
    rests: filled,
  };
}

const textOf = (page: Page, para: number): string => page.blocks[para].map((i) => page.lines[i].text).join('\n');

/** The chapter a paragraph of the settings page stands in. */
function chapterOf(page: Page, para: number): string {
  for (let i = page.blocks[para][0]; i >= 0; i--) {
    const line = page.lines[i].text;
    if (line.startsWith('## ')) return line.slice(3).trim();
  }
  return '';
}

/** The paragraphs a file changed under, but for those of what is due to be written whole. */
function staleOf(page: Page, hash: (rel: string, was: string) => string, due: Due): number[] {
  if (due.parts.includes(page.node.id)) return [];
  return page.rests.flatMap((rests, para) => {
    if (!isStale(rests, hash)) return [];
    return page.node.id === 'settings' && due.chapters.includes(chapterOf(page, para)) ? [] : [para];
  });
}

/** The notes of the guide: the opening, its parts and the closing chapters. A part the opening no longer lists is none. */
function pagesOf(store: Store, ctx: BuildContext): Page[] {
  const parts = store.topics.all().filter((t) => t.status !== 'dropped');
  const ids = ['system', ...parts.map((t) => t.id), 'settings'];
  return ids.flatMap((id) => {
    const node = ctx.tree.node(id);
    return node ? [pageOf(store, node)] : [];
  });
}

/** A part all of whose files left the project: those the opening named for it and those its paragraphs rest on. */
function isGone(store: Store, page: Page, held: (rel: string) => boolean): boolean {
  if (page.node.id === 'system' || page.node.id === 'settings') return false;
  const rested = page.rests.flat().flatMap((r) => (isFactKey(r.rel) ? [] : [r.rel]));
  const files = [...store.topics.topicFiles(page.node.id).map((f) => f.rel), ...rested];
  return files.length > 0 && !files.some(held);
}

const outOfDate = (page: Page): boolean => page.node.status === 'stale' || page.node.status === 'dropped';

/** More than two paragraphs in five: then the guide is written anew. */
export function mostlyStale(ctx: BuildContext): boolean {
  const { store } = ctx;
  const hash = guide.hashNow(store);
  const held = guide.heldFiles(store);
  const due = readDue(store);
  let all = 0;
  let stale = 0;
  for (const page of pagesOf(store, ctx)) {
    if (isGone(store, page, held)) continue;
    all += page.blocks.length;
    // A page the provider will not write again is no reason to write the whole guide anew.
    if (outOfDate(page) && !refusedAsItIs(store, page.node.id, hash)) stale += staleOf(page, hash, due).length;
  }
  return stale * 5 > all * 2;
}

/** The list of parts without the entry of this one. */
function withoutEntry(text: string, title: string): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('### ')) skipping = titleKey(line.slice(4).replaceAll('"', "'")) === titleKey(title);
    if (!skipping) out.push(line);
  }
  return out.join('\n').trimEnd();
}

/** A part whose files are all gone leaves the guide: its page, and its entry in the list of parts. */
function dropPart(ctx: BuildContext, page: Page): void {
  const { store, tree } = ctx;
  const { id } = page.node;
  store.atomically(() => {
    forgetImportant(
      store,
      new Set([...store.topics.topicFiles(id).map((f) => f.rel), ...page.rests.flat().map((r) => r.rel)]),
    );
    const title = store.topics.get(id)?.title ?? tree.node(id)!.title;
    tree.remove(id);
    store.topics.setTopicState(id, { status: 'dropped' });
    clearStaleReasons(store, id);
    noLongerDue(ctx, { parts: [id], chapters: [] });
    // The opening may be written about a part that left, so a refusal to write it again no longer stands.
    const others = Object.entries(unrewritten(store)).filter(([note]) => note !== 'system');
    store.meta.set(GUIDE_UNREWRITTEN_KEY, JSON.stringify(Object.fromEntries(others)));
    const system = tree.node('system');
    if (!system) return;
    const text = withoutEntry(system.text, title);
    tree.put({ ...system, text, related: system.related.filter((r) => r !== id) }, system.updatedAt, {
      keepSnapshot: true,
    });
    // The opening may still speak of it: out of date until it was written again about it.
    writeGone(store, [...readGone(store), title]);
    tree.setStatus('system', 'stale');
    store.meta.set(SYSTEM_FINAL_KEY, '0');
    attachDecisions(store);
  });
}

/** Takes what has just been stored off the record of what is due. */
export function noLongerDue(ctx: BuildContext, stored: Due): void {
  const keys = keptKeys(ctx.store);
  for (const id of stored.parts) delete keys[id];
  ctx.store.meta.set(GUIDE_KEYS_KEY, JSON.stringify(keys));
  // A text that was stored is not the one that stood in for a declined one.
  const written = new Set([...stored.parts, ...stored.chapters]);
  ctx.store.meta.set(GUIDE_DECLINED_KEY, JSON.stringify(declinedIds(ctx.store).filter((id) => !written.has(id))));
  // Nor is a page that was written one the provider will not write again.
  if (stored.chapters.length) written.add('settings');
  const left = Object.entries(unrewritten(ctx.store)).filter(([id]) => !written.has(id));
  ctx.store.meta.set(GUIDE_UNREWRITTEN_KEY, JSON.stringify(Object.fromEntries(left)));
  const due = readDue(ctx.store);
  ctx.store.meta.set(
    GUIDE_DUE_KEY,
    JSON.stringify({
      parts: due.parts.filter((id) => !stored.parts.includes(id)),
      chapters: due.chapters.filter((c) => !stored.chapters.includes(c)),
    }),
  );
}

/** Whether the provider declined to write this page again, and nothing it rests on has changed since. */
function refusedAsItIs(store: Store, id: string, hash: (rel: string, was: string) => string): boolean {
  return unrewritten(store)[id]?.every(([rel, was]) => hash(rel, was) === was) ?? false;
}

/** How many pages are out of date because the provider declined to write them again. */
export function declinedOutOfDate({ store, tree }: Pick<BuildContext, 'store' | 'tree'>): number {
  const hash = guide.hashNow(store);
  return Object.keys(unrewritten(store)).filter(
    (id) => tree.node(id)?.status === 'stale' && refusedAsItIs(store, id, hash),
  ).length;
}

/**
 * Puts what a call about one page, or about the new files, was declined on record. The page keeps its text and stays out
 * of date; the files count as looked at.
 */
function recordRefusal(ctx: BuildContext, unit: Unit, sent: ReadonlySet<string>): void {
  const { store, tree } = ctx;
  if (unit.noteId === undefined) {
    seeImportant(
      store,
      unit.newFiles.filter((rel) => sent.has(rel)),
    );
    return;
  }
  const node = tree.node(unit.noteId);
  if (!node) return;
  const hash = guide.hashNow(store);
  const rests = pageOf(store, node)
    .rests.flat()
    .map((r): [string, string] => [r.rel, hash(r.rel, r.hash)]);
  store.meta.set(GUIDE_UNREWRITTEN_KEY, JSON.stringify({ ...unrewritten(store), [unit.noteId]: rests }));
}

/** Out of date or current, as its paragraphs say now; the opening also for a part it was not written again about. */
function markStored(ctx: BuildContext, id: string): void {
  const { store, tree } = ctx;
  const hash = guide.hashNow(store);
  const node = tree.node(id)!;
  const stale =
    pageOf(store, node).rests.some((r) => isStale(r, hash)) || (id === 'system' && readGone(store).length > 0);
  if (stale) tree.setStatus(id, 'stale');
  else clearStaleReasons(store, id);
  if (store.topics.get(id)) store.topics.setTopicState(id, { status: stale ? 'stale' : 'written' });
}

/** Stores the lines of a page as its note, with what its paragraphs rest on, and says whether all of it is current. */
function putPage(
  ctx: BuildContext,
  page: Page,
  lines: readonly guide.Line[],
  o: Pick<NoteNode, 'history'> & { index: Parameters<typeof guide.assemble>[2]; why?: string[]; tail?: string },
): void {
  const { store, tree } = ctx;
  const built = guide.assemble(store, lines, o.index);
  const { id, kind, parent, title, related } = page.node;
  const tail = o.tail ?? page.tail;
  const text = tail ? `${built.text.trimEnd()}\n\n${tail}` : built.text;
  guide.putNote(
    tree,
    store,
    ctx.llm.model,
    { id, kind, parent, title, related, history: o.history, text: o.why ? withWhy(text, o.why) : text },
    built,
  );
  markStored(ctx, id);
}

/** A page no paragraph of which rests on a changed file is current as it is: its hashes are those of today. */
async function makeCurrent(ctx: BuildContext, page: Page): Promise<void> {
  const { store } = ctx;
  const hash = guide.hashNow(store);
  const lines = page.lines.map((l) => ({
    ...l,
    ...(l.rests ? { rests: l.rests.map((r) => ({ rel: r.rel, hash: hash(r.rel, r.hash) })) } : {}),
  }));
  const index = await guide.checked(store, async (t) => t, [page.node.text], []);
  if (ctx.checkStop()) return;
  store.atomically(() =>
    putPage(ctx, page, lines, { history: page.node.history, index: index.index, why: whyOf(page) }),
  );
}

/** The stored why section of a part, as it stands. */
function whyOf(page: Page): string[] | undefined {
  if (page.node.kind !== FUNCTIONALITY_NOTE_KIND || page.node.id === 'settings') return undefined;
  const at = page.node.text.indexOf('\n## Why it is this way\n');
  if (at < 0) return undefined;
  return [
    page.node.text
      .slice(at)
      .replace(/^\n## Why it is this way\n+/, '')
      .trim(),
  ];
}

/** A file that left the project comes out of the "Files:" line of a part that keeps others. */
function unlistGone(ctx: BuildContext, held: (rel: string) => boolean): void {
  const { store, tree } = ctx;
  const system = tree.node('system');
  if (!system) return;
  const listedFor = liveTopics(store).flatMap((t) => store.topics.topicFiles(t.id).map((f) => f.rel));
  const gone = new Set(listedFor.filter((rel) => !held(rel)));
  const text = gone.size ? unlisted(system.text, gone) : system.text;
  if (text !== system.text) tree.put({ ...system, text }, system.updatedAt, { keepSnapshot: true });
}

/**
 * What costs no call: a part whose files are gone leaves the guide, and a note marked out of date with no paragraph that
 * rests on a changed file is current again.
 */
export async function settle(ctx: BuildContext): Promise<void> {
  const { store, tree } = ctx;
  const hash = guide.hashNow(store);
  const held = guide.heldFiles(store);
  for (const page of pagesOf(store, ctx)) if (isGone(store, page, held)) dropPart(ctx, page);
  unlistGone(ctx, held);
  const due = readDue(store);
  for (const page of pagesOf(store, ctx)) {
    if (!outOfDate(page)) continue;
    const { id } = page.node;
    // A text that stands in for a declined one is not mended paragraph by paragraph: its part is written again, whole.
    if (declinedIds(store).includes(id) && page.rests.some((r) => isStale(r, hash))) {
      store.atomically(() => {
        const now = readDue(store);
        store.meta.set(GUIDE_DUE_KEY, JSON.stringify({ parts: [...now.parts, id], chapters: now.chapters }));
        store.meta.set(GUIDE_DECLINED_KEY, JSON.stringify(declinedIds(store).filter((other) => other !== id)));
      });
      continue;
    }
    if (due.parts.includes(id) || (id === 'settings' && due.chapters.length > 0)) continue;
    if (id === 'system' && readGone(store).length > 0) continue;
    if (page.rests.some((r) => isStale(r, hash))) {
      // Its files are partly gone and partly there: it is written again like any other page out of date.
      if (page.node.status === 'dropped') tree.setStatus(id, 'stale');
    } else await makeCurrent(ctx, page);
    await breathe();
  }
}

/** A paragraph to ask about, with the files it rests on when one of them changed, those that did first. */
interface Asked {
  para: number;
  section: string;
  text: string;
  rels: string[];
  /** How many of `rels`, from the start, have other content than the paragraph was written from. */
  stale: number;
  /** The keys of the facts it rests on that say something else now. */
  facts: string[];
}

/** A note with paragraphs to ask about, or the new files. */
interface Unit {
  noteId?: string;
  title: string;
  paragraphs: Asked[];
  newFiles: string[];
}

/**
 * The new important files nothing is said about yet. One a paragraph rests on already, or with nothing to read, is seen.
 */
function unseen(ctx: BuildContext, pages: readonly Page[]): string[] {
  const { store } = ctx;
  const found = newImportantFiles(store, importantFiles(store));
  if (!found.length) return [];
  const spoken = new Set(pages.flatMap((p) => p.rests.flat().map((r) => r.rel)));
  const said: string[] = [];
  const open: string[] = [];
  for (const rel of found) (spoken.has(rel) || store.pieces.ofFile(rel).length === 0 ? said : open).push(rel);
  seeImportant(store, said);
  return open;
}

/** What there is to ask for, of the parts in `wanted`: the opening first, with the new files, then the parts. */
function unitsOf(ctx: BuildContext, wanted: ReadonlySet<string>, found: readonly string[]): Unit[] {
  const { store } = ctx;
  const hash = guide.hashNow(store);
  const due = readDue(store);
  const pages = pagesOf(store, ctx);
  const system = pages.find((p) => p.node.id === 'system');
  if (!system) return [];
  // Those an earlier round was answered about are seen by now.
  const seen = new Set(JSON.parse(store.meta.get('map-seen') ?? '[]') as string[]);
  const newFiles = found.filter((rel) => !seen.has(rel));
  const partLeft = readGone(store).length > 0;
  const units: Unit[] = [];
  for (const page of pages) {
    const { id, title } = page.node;
    const topic = id !== 'system' && id !== 'settings';
    if (topic && !wanted.has(id)) continue;
    const refused = refusedAsItIs(store, id, hash);
    let asked = outOfDate(page) ? staleOf(page, hash, due) : [];
    // The opening is looked at as a whole when a part left. A new one only adds its entry to the list of parts.
    if (id === 'system' && partLeft) asked = page.blocks.map((_, i) => i);
    if (asked.length && !refused) {
      units.push({
        noteId: id,
        title,
        paragraphs: asked.map((para) => {
          const rests = page.rests[para];
          // Only for a paragraph a file changed under: the files of the others are as they were.
          const changed = rests.filter((r) => r.hash !== hash(r.rel, r.hash));
          const ordered = changed.length ? [...changed, ...rests.filter((r) => !changed.includes(r))] : [];
          const rels = ordered.filter((r) => !isFactKey(r.rel));
          return {
            para,
            section: id === 'system' ? 'The whole system' : id === 'settings' ? chapterOf(page, para) : title,
            text: textOf(page, para),
            rels: rels.map((r) => r.rel),
            stale: changed.length,
            facts: changed.filter((r) => isFactKey(r.rel)).map((r) => r.rel),
          };
        }),
        newFiles: [],
      });
    }
    if (id === 'system' && newFiles.length) units.push({ title: '', paragraphs: [], newFiles });
  }
  return units;
}

/** Whether the opening is asked about, for its own paragraphs or for new files: work that is no part and no chapter. */
export const asksOfOpening = (ctx: BuildContext, newFiles: readonly string[]): boolean =>
  unitsOf(ctx, new Set(), newFiles).some((u) => u.noteId === undefined || u.noteId === 'system');

/** What a run has to look at again. */
export interface Stale {
  /** The parts with a paragraph that rests on a changed file. */
  parts: GuidePart[];
  /** Whether a closing chapter has one. */
  chapters: boolean;
  /** The new important files nothing is said about yet. */
  newFiles: string[];
}

export function staleParts(ctx: BuildContext): Stale {
  const { store } = ctx;
  const hash = guide.hashNow(store);
  const due = readDue(store);
  const parts: GuidePart[] = [];
  let chapters = false;
  const pages = pagesOf(store, ctx);
  for (const page of pages) {
    const { id, title } = page.node;
    if (!outOfDate(page) || refusedAsItIs(store, id, hash) || !staleOf(page, hash, due).length) continue;
    if (id === 'settings') chapters = true;
    else if (id !== 'system') parts.push({ id, title, says: [], inCode: [], files: [] });
  }
  return { parts, chapters, newFiles: unseen(ctx, pages) };
}

/** One call: what it asks, and the code of every file that goes with it. */
interface Group {
  units: Unit[];
  /** The files whose code the call holds, and the facts it says are changed: nothing else counts as read by its answer. */
  sent: ReadonlySet<string>;
  /** Files the paragraphs rest on that left the project. */
  gone: string[];
  /** What the facts the paragraphs rest on say now, for those that changed. */
  changedFacts: RefreshAsk['changedFacts'];
  code: string;
  facts: readonly Fact[];
}

/** What a paragraph or a new file brings into a call. */
interface Item {
  chars: number;
  rels: readonly string[];
  /** How many of `rels`, from the start, must be read for the change to count as looked at. A changed fact is no file. */
  due: number;
  paragraph?: Asked;
}

const itemsOf = (unit: Unit): Item[] => [
  ...unit.paragraphs.map((p) => ({
    chars: Buffer.byteLength(p.text) + 20,
    rels: p.rels,
    due: p.stale - p.facts.length,
    paragraph: p,
  })),
  ...unit.newFiles.map((rel) => ({ chars: 0, rels: [rel], due: 1 })),
];

/**
 * The units in calls that hold them with their code, what belongs to one note in one call. A note too large for one call
 * is asked about as far as one call holds, and a paragraph whose files are too large with as many of them as fit; `more`
 * then says that changed files are left for another run of calls. A file is cut only when it alone is larger than a call.
 */
async function grouped(
  ctx: BuildContext,
  units: readonly Unit[],
  room: number,
  all: readonly Fact[],
): Promise<{ groups: Group[]; more: boolean }> {
  const { store } = ctx;
  const rows = new Map(store.fileTable.fileIndexRows().map((r) => [r.rel, r] as const));
  const facts = new Map<string, number>();
  for (const f of all)
    facts.set(f.rel, (facts.get(f.rel) ?? 0) + Buffer.byteLength(f.text) + Buffer.byteLength(f.rel) + 20);
  const space = Math.max(0, room - Buffer.byteLength(refreshSystem('', '')));
  const sizes = new Map<string, number>();
  const sizeOf = async (rel: string): Promise<number> => {
    let size = sizes.get(rel);
    if (size === undefined) {
      const row = rows.get(rel);
      if (row) await breathe();
      sizes.set(rel, (size = row ? Buffer.byteLength(fileBlock(store, row, space)) + 2 + (facts.get(rel) ?? 0) : 0));
    }
    return size;
  };
  /** What these items add to a call that holds these files already. */
  const cost = async (items: readonly Item[], held: ReadonlyMap<string, number>): Promise<number> => {
    let chars = 0;
    const counted = new Set<string>();
    for (const item of items) {
      chars += item.chars;
      for (const rel of item.rels) {
        if (held.has(rel) || counted.has(rel)) continue;
        counted.add(rel);
        chars += await sizeOf(rel);
      }
    }
    return chars;
  };

  interface Call {
    units: Unit[];
    /** Each file of the call with the most characters of it that are sent. */
    files: Map<string, number>;
    chars: number;
  }
  const calls: Call[] = [];
  let more = false;
  for (const unit of units) {
    const items = itemsOf(unit);
    let last = calls.at(-1);
    if (!last || last.chars + (await cost(items, last.files)) > space)
      calls.push((last = { units: [], files: new Map(), chars: 0 }));
    const taken: Item[] = [];
    const add = async (item: Item, rels: readonly string[]): Promise<void> => {
      for (const rel of rels) {
        if (last.files.has(rel)) continue;
        // A file alone too large for what is left is cut to it.
        const left = space - last.chars - item.chars - (facts.get(rel) ?? 0) - 2;
        last.files.set(rel, Math.max(0, left));
        last.chars += Math.min(await sizeOf(rel), Math.max(0, left));
      }
      last.chars += item.chars;
      taken.push(item);
    };
    for (const item of items) {
      if (last.chars + (await cost([item], last.files)) <= space) {
        await add(item, item.rels);
      } else if (taken.length === 0) {
        // Too large for a call of its own: as many of its files as fit, those that changed first, and one at least.
        let chars = last.chars + item.chars;
        const some: string[] = [];
        for (const rel of item.rels) {
          chars += last.files.has(rel) ? 0 : await sizeOf(rel);
          if (some.length > 0 && chars > space) break;
          some.push(rel);
        }
        if (some.length < item.due) more = true;
        await add(item, some);
        // Left out of this call altogether: whatever changed under it, a fact too, is still to be asked about.
      } else if ((item.paragraph?.stale ?? item.due) > 0) more = true;
    }
    if (taken.length === 0) continue;
    last.units.push({
      ...unit,
      paragraphs: taken.flatMap((i) => (i.paragraph ? [i.paragraph] : [])),
      newFiles: unit.newFiles.length ? taken.flatMap((i) => i.rels) : [],
    });
  }

  const groups: Group[] = [];
  for (const c of calls) {
    const sent = new Set([...c.files.keys()].filter((rel) => rows.has(rel)));
    const code: string[] = [];
    for (const rel of [...sent].sort()) {
      await breathe();
      code.push(fileBlock(store, rows.get(rel)!, c.files.get(rel)!));
    }
    const changed = c.units.flatMap((u) => u.paragraphs.flatMap((p) => p.facts));
    groups.push({
      units: c.units,
      sent: new Set([...sent, ...changed]),
      // Named even when they took no room: what rests on a file that is gone is judged with that said.
      gone: [...new Set(c.units.flatMap((u) => u.paragraphs.flatMap((p) => p.rels)))].filter((rel) => !rows.has(rel)),
      changedFacts: [...new Set(changed)].map((key) => ({
        subject: factSubject(key),
        now: factTexts(ctx.store, key),
      })),
      code: code.join('\n\n'),
      facts: all.filter((f) => sent.has(f.rel)),
    });
  }
  return { groups, more };
}

/** The paragraphs of a call under the part or chapter each stands in, numbered, and which page each number is of. */
function asking(ctx: BuildContext, group: Group): { ask: RefreshAsk; numbers: Map<number, [string, number]> } {
  const numbers = new Map<number, [string, number]>();
  const sections: Array<{ title: string; paragraphs: Array<{ n: number; text: string }> }> = [];
  let n = 0;
  for (const unit of group.units)
    for (const p of unit.paragraphs) {
      n++;
      numbers.set(n, [unit.noteId!, p.para]);
      if (sections.at(-1)?.title !== p.section) sections.push({ title: p.section, paragraphs: [] });
      sections.at(-1)!.paragraphs.push({ n, text: p.text });
    }
  return {
    numbers,
    ask: {
      opening: ctx.tree.node('system')!.text,
      sections,
      goneFiles: group.gone,
      changedFacts: group.changedFacts,
      goneParts: group.units.some((u) => u.noteId === 'system') ? readGone(ctx.store) : [],
      newFiles: group.units.flatMap((u) => u.newFiles),
      full: liveTopics(ctx.store).length >= MAX_TOPICS,
    },
  };
}

/** What a paragraph that stays rests on: the files that were sent as they are now, the others still to be read. */
function kept(
  rests: readonly Resting[],
  sent: ReadonlySet<string>,
  hash: (rel: string, was: string) => string,
): Resting[] {
  return rests.map((r) => {
    if (sent.has(r.rel)) return { rel: r.rel, hash: hash(r.rel, r.hash) };
    const written = writtenHash(r.hash);
    return { rel: r.rel, hash: written === hash(r.rel, r.hash) ? written : SAID_KEEP + written };
  });
}

/**
 * What a paragraph rests on while a "drop" cannot be taken yet, or undefined when it can. A call that holds only some of
 * the files of a changed paragraph does not remove it: the others are sent first, and each call must say so. Files that
 * calls before this one said it about are not asked for again.
 */
function notYetDropped(
  rests: readonly Resting[],
  sent: ReadonlySet<string>,
  hash: (rel: string, was: string) => string,
): Resting[] | undefined {
  // Nothing changed under it: it is asked about for another reason, and no file has to be read for the answer.
  if (!isStale(rests, hash)) return undefined;
  const dropping = rests.some((r) => r.hash.startsWith(SAID_DROP));
  // A fact that changed is told with the call, and one that did not has nothing to be read.
  const toRead = new Set(
    rests
      .filter((r) => !isFactKey(r.rel) && !sent.has(r.rel) && (!dropping || r.hash !== hash(r.rel, r.hash)))
      .map((r) => r.rel),
  );
  if (!toRead.size) return undefined;
  return rests.map((r) => {
    if (sent.has(r.rel)) return { rel: r.rel, hash: hash(r.rel, r.hash) };
    return toRead.has(r.rel) ? { rel: r.rel, hash: SAID_DROP + writtenHash(r.hash) } : r;
  });
}

/**
 * The lines of a page with the answers to its paragraphs in them. Only the files in `sent` count as read: any other file
 * a paragraph rested on keeps the hash it had, so that a change to it that was not looked at stays one.
 */
function rewritten(
  store: Store,
  page: Page,
  answers: ReadonlyMap<number, Answer>,
  index: Parameters<typeof guide.assemble>[2],
  fallback: readonly string[],
  sent: ReadonlySet<string>,
): guide.Line[] {
  const hash = guide.hashNow(store);
  const held = guide.heldFiles(store);
  const lines: Array<guide.Line | null> = [...page.lines];
  const instead = new Map<number, guide.Line[]>();
  for (const [para, answer] of answers) {
    const block = page.blocks[para];
    const present = page.rests[para].filter((r) => isFactKey(r.rel) || held(r.rel));
    const keptBefore = present.some((r) => r.hash.startsWith(SAID_KEEP));
    // Once a call kept the paragraph, a later "drop" says no more than "same".
    if (answer.kind === 'same' || (answer.kind === 'drop' && keptBefore)) {
      const rests = kept(present, sent, hash);
      for (const i of block) lines[i] = { text: page.lines[i].text, rests };
      continue;
    }
    if (answer.kind === 'drop') {
      const rests = notYetDropped(present, sent, hash);
      for (const i of block) lines[i] = rests ? { text: page.lines[i].text, rests } : null;
      continue;
    }
    for (const i of block) lines[i] = null;
    const paragraphs = paragraphsOf(answer.text);
    const files = present.filter((r) => !isFactKey(r.rel));
    const rels = files.map((r) => r.rel);
    const unread = kept(
      files.filter((r) => !sent.has(r.rel)),
      sent,
      hash,
    );
    const resting = guide
      .restingOf(store, paragraphs, index, rels.length ? rels : fallback, sent)
      .map((rests) => [...rests.filter((r) => !unread.some((u) => u.rel === r.rel)), ...unread]);
    instead.set(block[0], guide.linesOf(answer.text, resting));
  }
  const out: guide.Line[] = [];
  const put = (line: guide.Line): void => {
    // What was taken out leaves no run of empty lines.
    if (line.text.trim() !== '' || (out.length > 0 && out[out.length - 1].text.trim() !== '')) out.push(line);
  };
  for (const [i, line] of lines.entries()) {
    for (const l of instead.get(i) ?? []) put(l);
    if (line) put(line);
  }
  return out;
}

/** The text of new paragraphs as it is stored: no headings of its own, its code blocks closed. */
const paragraphText = (text: string): string =>
  guide.storedBody(
    text
      .split('\n')
      .map((l) => l.replace(/^\s*#{1,6}\s+/, ''))
      .join('\n'),
    PARAGRAPH_CHARS,
  );

const MAX_CHARS = (id: string): number =>
  id === 'system' ? guide.OPENING_CHARS : id === 'settings' ? 4 * guide.CHAPTER_CHARS : guide.PART_CHARS;

/** The headings of the sections that have no paragraph. */
function emptied(lines: readonly guide.Line[]): string[] {
  const out: string[] = [];
  let title: string | undefined;
  let filled = true;
  for (const l of lines) {
    if (l.text.startsWith('## ')) {
      if (title !== undefined && !filled) out.push(title);
      title = l.text.slice(3).trim();
      filled = false;
    } else if (l.text.trim() !== '') filled = true;
  }
  if (title !== undefined && !filled) out.push(title);
  return out;
}

/** A new part the reply describes, when the index holds it and no part goes by its name. */
function newPart(
  ctx: BuildContext,
  entry: RefreshReply['parts'][number],
  files: readonly string[],
): GuidePart | undefined {
  const held = heldPath(ctx.store.fileTable.contentHashes().map((f) => f.rel));
  const [part] = readOpening(`# The parts\n### ${entry.title}\n${entry.fields}`, held).parts;
  const taken = part && ctx.store.topics.get(part.id);
  // The name of a part that left is free: the one that was moved, or came back, is written under it.
  if (!part || (taken && taken.status !== 'dropped')) return undefined;
  return part.files.length ? part : { ...part, files: [...files] };
}

const entryOf = (p: GuidePart): string =>
  `### ${p.title}\nPeople say: ${p.says.join('; ')}\nIn the code: ${p.inCode.join(', ')}\nFiles: ${p.files.join(', ')}`;

/** Adds the parts to the map, as planned ones; their pages follow in the same transaction. */
function addTopics(store: Store, parts: readonly GuidePart[]): void {
  const now = Date.now();
  const topics: Topic[] = parts.map((p) => ({
    id: p.id,
    kind: 'functionality',
    parent: null,
    title: p.title,
    summary: '',
    importance: 3,
    aliases: p.says,
    depth: 0,
    status: 'planned',
    updatedAt: now,
  }));
  const current = readMap(store);
  const ids = new Set(parts.map((p) => p.id));
  store.topics.replaceMap(
    [...current.topics.filter((t) => !ids.has(t.id)), ...topics],
    [
      ...current.files.filter((f) => !ids.has(f.topicId)),
      ...parts.flatMap((p) =>
        p.files.map((rel, i) => ({ topicId: p.id, rel, role: i === 0 ? ('entry' as const) : ('core' as const) })),
      ),
    ],
    current.edges,
  );
  store.meta.set('map-coverage', JSON.stringify(coverage(importantFiles(store), readMap(store).files)));
}

/** Stores what one reply wrote, after the checks of the guide, in one transaction. */
async function apply(
  ctx: BuildContext,
  group: Group,
  numbers: ReadonlyMap<number, [string, number]>,
  reply: string,
  cutShort: boolean,
  facts: readonly Fact[],
  /** How many calls of this run held each new file and were answered. */
  answered: Map<string, number>,
  stored?: (noteId: string) => void,
): Promise<StopReason | null> {
  const { store, tree } = ctx;
  const read = readRefreshReply(reply, new Set(numbers.keys()), cutShort);
  const newFiles = group.units.flatMap((u) => u.newFiles);
  if (!read.answers.size && !read.additions.length && !read.parts.length && !read.nothing) return null;
  for (const rel of newFiles) if (group.sent.has(rel)) answered.set(rel, (answered.get(rel) ?? 0) + 1);

  const written = [...read.answers].flatMap(([n, a]) => (a.kind === 'new' ? [{ n, text: paragraphText(a.text) }] : []));
  const added = newFiles.length ? read.additions.map((a) => ({ ...a, text: paragraphText(a.text) })) : [];
  const fresh = newFiles.length ? read.parts.map((p) => ({ ...p, text: paragraphText(p.text) })) : [];
  const { texts, index } = await guide.checked(
    store,
    ctx.redact,
    [...written, ...added, ...fresh].map((t) => t.text),
    facts,
  );
  const entries = await ctx.redact(fresh.flatMap((p) => [p.title, p.fields]));
  await breathe();

  const answers = new Map<string, Map<number, Answer>>();
  const of = (noteId: string) => {
    let map = answers.get(noteId);
    if (!map) answers.set(noteId, (map = new Map()));
    return map;
  };
  for (const [n, a] of read.answers) {
    const [noteId, para] = numbers.get(n)!;
    const at = written.findIndex((w) => w.n === n);
    of(noteId).set(para, a.kind === 'new' ? { kind: 'new', text: texts[at] } : a);
  }
  const addedText = added.map((a, i) => ({ part: a.part, text: texts[written.length + i] }));
  const live = liveTopics(store);
  const parts: Array<{ part: GuidePart; text: string }> = [];
  for (let i = 0; i < fresh.length; i++) {
    const entry = { title: entries[2 * i], fields: entries[2 * i + 1], text: texts[written.length + added.length + i] };
    const same = live.find((t) => titleKey(t.title) === titleKey(entry.title));
    // A part the guide has is added to, not made a second time.
    if (same) addedText.push({ part: same.title, text: entry.text });
    const part = same ? undefined : newPart(ctx, entry, newFiles);
    if (part && !parts.some((p) => p.part.id === part.id) && live.length + parts.length < MAX_TOPICS)
      parts.push({ part, text: entry.text });
  }
  const extra = new Map<string, string[]>();
  for (const a of addedText) {
    const topic = store.topics.all().find((t) => titleKey(t.title) === titleKey(a.part) && t.status !== 'dropped');
    if (!topic || !tree.node(topic.id) || readDue(store).parts.includes(topic.id)) continue;
    extra.set(topic.id, [...(extra.get(topic.id) ?? []), a.text]);
    of(topic.id);
  }
  if (parts.length) of('system');

  // Reading the history of a topic goes through the file table, so it is done before the transaction.
  const whys = new Map<string, ReturnType<typeof whyOfTopic>>();
  for (const id of [...answers.keys(), ...parts.map((p) => p.part.id)]) {
    await breathe();
    if (store.topics.decisionsOfTopic(id).length) whys.set(id, whyOfTopic(store, id));
  }
  const stopped = ctx.checkStop();
  if (stopped) return stopped;

  const done: string[] = [];
  /** Those of `done` that only gained a paragraph: their text is as it was, so what is on record of it stays. */
  const addedTo = new Set<string>();
  store.atomically(() => {
    /** The files something that is stored now speaks of. */
    const about = new Set<string>();
    if (parts.length) {
      addTopics(
        store,
        parts.map((p) => p.part),
      );
      // A part that is back did not leave.
      const back = new Set(parts.map((p) => titleKey(p.part.title)));
      writeGone(
        store,
        readGone(store).filter((t) => !back.has(titleKey(t))),
      );
    }
    for (const { part, text } of parts) {
      const why = whys.get(part.id);
      guide.putNote(
        tree,
        store,
        ctx.llm.model,
        {
          id: part.id,
          kind: FUNCTIONALITY_NOTE_KIND,
          parent: 'system',
          title: part.title,
          text: withWhy(text, why?.lines ?? []),
          history: decisionLinks(why?.ids ?? []),
          related: [],
        },
        guide.restOf(store, text, index, part.files, group.sent),
      );
      for (const rel of part.files) about.add(rel);
      for (const a of store.anchors.ofNote(part.id)) about.add(a.rel);
      store.topics.setTopicState(part.id, { status: 'written', depth: 1, summary: guide.summaryOfPart(text) });
      done.push(part.id);
    }
    for (const [id, map] of answers) {
      const node = tree.node(id);
      if (!node) continue;
      const page = pageOf(store, node);
      const asked = group.units.find((u) => u.noteId === id);
      // The opening was asked about the parts that left; a reply that answered all of it wrote it about them.
      if (id === 'system' && asked && asked.paragraphs.every((p) => map.has(p.para))) writeGone(store, []);
      const files = store.topics.topicFiles(id).map((f) => f.rel);
      const fallback = [...files, ...newFiles];
      let lines = rewritten(store, page, map, index, fallback, group.sent);
      // A section with nothing left in it is written as a new one, and keeps its old text until then.
      const empty = id === 'settings' ? emptied(lines) : [];
      if (empty.length) {
        const due = readDue(store);
        const chapters = [...new Set([...due.chapters, ...empty])];
        store.meta.set(GUIDE_DUE_KEY, JSON.stringify({ parts: due.parts, chapters }));
        const others = new Map([...map].filter(([para]) => !empty.includes(chapterOf(page, para))));
        lines = rewritten(store, page, others, index, fallback, group.sent);
      }
      const whole = id !== 'settings' && paragraphsOf(lines.map((l) => l.text).join('\n')).length === 0;
      const more = extra.get(id);
      if (whole && !more) {
        if (id !== 'system') {
          const due = readDue(store);
          store.meta.set(GUIDE_DUE_KEY, JSON.stringify({ parts: [...due.parts, id], chapters: due.chapters }));
        }
        continue;
      }
      const added: guide.Line[] = [];
      for (const text of more ?? []) {
        const resting = guide.restingOf(store, paragraphsOf(text), index, [...newFiles, ...files], group.sent);
        added.push({ text: '' }, ...guide.linesOf(text, resting));
      }
      lines.push(...added);
      const kept = guide.cut(lines.map((l) => l.text).join('\n'), MAX_CHARS(id)).split('\n').length;
      lines = lines.slice(0, kept);
      const stays = new Set(lines);
      for (const line of added) if (stays.has(line)) for (const r of line.rests ?? []) about.add(r.rel);
      const why = whys.get(id);
      const tail =
        id === 'system' && parts.length
          ? `${page.tail.trimEnd()}\n\n${parts.map((p) => entryOf(p.part)).join('\n\n')}`
          : undefined;
      const related =
        tail === undefined
          ? page.node.related
          : [...page.node.related.filter((r) => r !== 'settings'), ...parts.map((p) => p.part.id), 'settings'];
      const isPart = id !== 'system' && id !== 'settings';
      putPage(ctx, { ...page, node: { ...page.node, related } }, lines, {
        index,
        history: why ? decisionLinks(why.ids) : page.node.history,
        ...(isPart ? { why: why?.lines ?? [] } : {}),
        ...(tail !== undefined ? { tail } : {}),
      });
      if (isPart)
        store.topics.setTopicState(id, {
          status: tree.node(id)!.status === 'stale' ? 'stale' : 'written',
          summary: guide.summaryOfPart(lines.map((l) => l.text).join('\n')),
        });
      if (!asked) addedTo.add(id);
      if (!asked || asked.paragraphs.every((p) => map.has(p.para))) done.push(id);
    }
    // A new file is done with when something stored speaks of it, when the writer says there is nothing to tell, or when
    // every ask of a run was answered and none placed it: asking again would be paid for and come to the same.
    seeImportant(
      store,
      read.nothing ? newFiles : newFiles.filter((rel) => about.has(rel) || (answered.get(rel) ?? 0) >= ASKS),
    );
    if (parts.length) attachDecisions(store);
    noLongerDue(ctx, { parts: done.filter((id) => !addedTo.has(id)), chapters: [] });
    store.meta.set(SYSTEM_FINAL_KEY, '0');
  });
  for (const id of done) stored?.(id);
  return null;
}

export interface RefreshOptions {
  /** The parts that may be written now. */
  wanted: ReadonlySet<string>;
  newFiles: readonly string[];
  facts: readonly Fact[];
  room: Room;
  concurrency: { now: number };
  /** Takes the id of each page whose call, alone, stayed refused with no reason ('' for the new files): not sent again. */
  refused: Set<string>;
  /** The header of a call that writes these parts. */
  paged(parts: readonly GuidePart[]): PageCall;
  stored?(noteId: string): void;
}

/** Whether nothing of these files is left to ask. */
function allSeen(store: Store, rels: readonly string[]): boolean {
  const seen = new Set(JSON.parse(store.meta.get('map-seen') ?? '[]') as string[]);
  return rels.every((rel) => seen.has(rel));
}

/**
 * Writes the paragraphs that rest on changed files again, in as few calls as hold them. The new files are shown in rounds:
 * the paragraphs go with the first, and the next round starts once the writer is done with every file of the last. A call that is declined, or stays
 * refused with no reason, is no stop: what a call about several pages asked is asked page by page. A page declined alone
 * goes on record; one refused alone stays out of date, and `refused` takes it.
 */
export async function runRefresh(ctx: BuildContext, o: RefreshOptions): Promise<StopReason | null> {
  const { room } = o;
  let asks = 0;
  let more = false;
  let before = Infinity;
  const answered = new Map<string, number>();
  /** The notes of the calls that were declined or refused, '' for the new files: each is asked about in a call of its own. */
  const alone = new Set<string>();
  const isAlone = (u: Unit): boolean => alone.has(u.noteId ?? '');
  /** Where in the new files this round begins. */
  let from = 0;
  for (;;) {
    const round = o.newFiles.slice(from, from + NEW_FILES);
    const units = unitsOf(ctx, o.wanted, round).filter(
      // The paragraphs had their asks in the first round.
      (u) => !o.refused.has(u.noteId ?? '') && (from === 0 || u.newFiles.length > 0),
    );
    // A run of calls that only went on with what did not fit, and got somewhere, is no asking again.
    const left = units.reduce((n, u) => n + u.paragraphs.reduce((s, p) => s + p.stale, u.newFiles.length), 0);
    if (!units.length || (!(more && left < before) && ++asks > ASKS)) {
      // A round that left a file unanswered is the last: the next run offers it again.
      from += NEW_FILES;
      if (from >= o.newFiles.length || !allSeen(ctx.store, round)) return null;
      const stopped = ctx.checkStop();
      if (stopped) return stopped;
      [asks, more, before] = [0, false, Infinity];
      continue;
    }
    before = left;
    const groups: Group[] = [];
    more = false;
    for (const set of [units.filter((u) => !isAlone(u)), ...units.filter(isAlone).map((u) => [u])]) {
      if (!set.length) continue;
      const grouping = await grouped(ctx, set, room.chars, o.facts);
      groups.push(...grouping.groups);
      more ||= grouping.more;
    }
    /** The size of the largest request of the round that a smaller room would cut, or 0. */
    let refused = 0;
    let split = false;
    const jobs: PoolJob[] = groups.map((group, i) => ({
      id: `refresh-${i}`,
      async run(): Promise<PageOutcome> {
        const { ask, numbers } = asking(ctx, group);
        const page = o.paged(
          group.units.flatMap((u) =>
            u.noteId && u.noteId !== 'system' && u.noteId !== 'settings'
              ? [{ id: u.noteId, title: u.title, says: [], inCode: [], files: [] }]
              : [],
          ),
        );
        const instructions = refreshSystem(group.code, renderFacts(group.facts).text);
        /** What the call asked together is asked page by page; `single` deals with a page that was alone. */
        const onePageEach = (single: (unit: Unit) => void): PageOutcome => {
          if (group.units.length === 1) single(group.units[0]);
          else {
            for (const u of group.units) alone.add(u.noteId ?? '');
            split = true;
          }
          return { result: 'failed' };
        };
        let r: Awaited<ReturnType<typeof runStage>>;
        for (let again = false; ; again = true) {
          try {
            r = await runStage(ctx, {
              name: 'refresh',
              ...(page.headers ? { headers: page.headers, onReply: page.replied } : {}),
              instructions,
              message: refreshMessage(ask),
              maxOutputTokens: OUTPUT_TOKENS,
              stream: true,
              cache: false, // every call holds other code
            });
            break;
          } catch (err) {
            page.failed(err);
            const end = endOfRun(ctx, err);
            if (end) return { result: end };
            if (classifyAgentError(err, ctx.llm.provider).category === 'declined')
              return onePageEach((unit) => recordRefusal(ctx, unit, group.sent));
            const size = Buffer.byteLength(instructions);
            const next = afterRefusal(ctx, err, room, again, size);
            if (next === 'again') continue;
            if (next === 'less') {
              refused = Math.max(refused, size);
              return { result: 'failed' };
            }
            let category: string | undefined;
            let retryAfter: number | undefined;
            failRun(ctx, err, '[guide] refresh', (c, after) => ([category, retryAfter] = [c, after]));
            if (category === 'request refused') return onePageEach((unit) => o.refused.add(unit.noteId ?? ''));
            return { result: 'error', category, retryAfterMs: retryAfter, replyBegan: replyBegan(err) };
          }
        }
        if (r.stop) return { result: r.stop };
        keepRoom(ctx, room);
        const stopped = await apply(
          ctx,
          group,
          numbers,
          (r.text ?? '').slice(0, REPLY_CHARS),
          r.cutShort === true,
          o.facts,
          answered,
          o.stored,
        );
        return { result: stopped ?? 'written' };
      },
    }));
    const pool = await runPool(jobs, { ctx, concurrency: o.concurrency, ended: () => ctx.progress?.() });
    if (pool.fatal !== undefined) throw pool.fatal;
    if (pool.stop) return pool.stop;
    if (refused) {
      // Asked again with less; a refused round is no repeat. At most HALVINGS times.
      halve(room, true, refused);
      asks--;
    }
    // Asking page by page what a call asked together is no repeat either.
    else if (split) asks--;
  }
}
