import type { Store } from '../../index/store';
import type { Fact } from '../../model/fact';
import type { NewNote, NoteLink } from '../../model/note';
import { clipWords } from '../../index/sources/exchanges';
import { incompleteFacts } from '../facts/incomplete';
import { renderFacts } from '../facts/render';
import type { NoteTree } from '../tree';
import { anchorsOf, namedFiles, paragraphLines, paragraphsOf, writtenHash, type Resting } from './anchors';
import { checkText } from './check';
import { projectIndex, type ProjectIndex } from './citations';
import { factHash, factsNamed, isFactKey } from './fact-anchors';
import { spelled, titleKey } from './opening';

// The guide as it is stored in notes, for the writing of it and the writing anew of single paragraphs: what a reply's text
// becomes before it is stored, and what each paragraph of a note rests on.

export const CHAPTERS = [
  'What can be set',
  'Easily mixed up',
  'What it does not do',
  'Building, running and releasing',
] as const;

/** The most stored of the opening, of a part and of a chapter; each well above the measured ones. */
export const OPENING_CHARS = 40_000;
export const PART_CHARS = 16_000;
export const CHAPTER_CHARS = 12_000;
const TOPIC_SUMMARY_CHARS = 300;
const MAX_LINKS = 40;

const breathe = (): Promise<void> => new Promise((done) => setImmediate(done));

/**
 * A file's content hash now, or that of a fact's text for the key of a fact; '' when it is gone. `was` is the hash an anchor
 * holds: a fact that is not known, as after a reading of the facts that failed, counts as it was written.
 */
export const hashNow =
  (store: Store): ((rel: string, was?: string) => string) =>
  (rel, was = '') =>
    isFactKey(rel) ? (factHash(store, rel) ?? writtenHash(was)) : (store.files.fileHash(rel) ?? '');

/** Which paths the index holds: a file that is not among them has left the project. */
export function heldFiles(store: Store): (rel: string) => boolean {
  const held = new Set(store.fileTable.contentHashes().map((f) => f.rel));
  return (rel) => held.has(rel);
}

/** The paragraphs of a note's text that rest on a file changed since they were written, each on one line. */
export function staleParagraphs(store: Store, noteId: string, text: string): string[] {
  const hash = hashNow(store);
  const stale = new Set(store.anchors.ofNote(noteId).flatMap((a) => (a.hash === hash(a.rel, a.hash) ? [] : [a.para])));
  if (!stale.size) return [];
  return paragraphsOf(text).flatMap((p, i) => (stale.has(i) ? [p.replace(/\s+/g, ' ')] : []));
}

/** The texts redacted again like a page before it is stored, and compared with the project, which is gone through once. */
export async function checked(
  store: Store,
  redact: (texts: string[]) => Promise<string[]>,
  texts: string[],
  facts: readonly Fact[],
): Promise<{ texts: string[]; index: ProjectIndex }> {
  const redacted = await redact(texts);
  const index = await projectIndex(store, redacted);
  await breathe();
  const incomplete = new Set([...incompleteFacts(store), ...renderFacts(facts).incomplete]);
  return { texts: redacted.map((t) => spelled(checkText(t, index, facts, incomplete), index.held)), index };
}

/**
 * What the paragraphs of a note rest on, as it was when each was written, the links of the note, and the hash each linked
 * file had. A text that waits is stored with these, so that a file changed meanwhile leaves it out of date.
 */
export interface Rest {
  paragraphs: Resting[][];
  links: NoteLink[];
  hashes: Record<string, string>;
}

/**
 * The links of a text: the files it names, of those the index holds. Only the files the text names are looked up: a
 * transaction that read the whole file table would hold the process.
 */
function linksOf(store: Store, paragraphs: readonly string[], index: ProjectIndex): Pick<Rest, 'links' | 'hashes'> {
  const named = new Set<string>();
  for (const p of paragraphs) for (const f of namedFiles(p, index)) named.add(f);
  const hash = hashNow(store);
  const links: NoteLink[] = [];
  const hashes: Record<string, string> = {};
  for (const path of named) {
    if (links.length === MAX_LINKS) break;
    hashes[path] = hash(path);
    links.push({ path, start: 1, end: index.lines(path), section: '' });
  }
  return { links, hashes };
}

/**
 * What each paragraph of a text written just now rests on; one that cites nothing rests on `fallback`. `given` are the
 * files the writer had.
 */
export function restingOf(
  store: Store,
  paragraphs: readonly string[],
  index: ProjectIndex,
  fallback: readonly string[],
  given: ReadonlySet<string>,
): Resting[][] {
  const hash = hashNow(store);
  return anchorsOf(paragraphs, index, fallback, given).map((files, i) =>
    [...files, ...factsNamed(store, paragraphs[i])].map((rel) => ({ rel, hash: hash(rel) })),
  );
}

/** What `body`, the text whose paragraphs are counted, rests on now. */
export function restOf(
  store: Store,
  body: string,
  index: ProjectIndex,
  fallback: readonly string[],
  given: ReadonlySet<string>,
): Rest {
  const paragraphs = paragraphsOf(body);
  return { paragraphs: restingOf(store, paragraphs, index, fallback, given), ...linksOf(store, paragraphs, index) };
}

/** The lines of a text, each with what it rests on. A heading or an empty line rests on nothing. */
export interface Line {
  text: string;
  rests?: readonly Resting[];
}

/** The lines of a stored text with what its paragraphs rest on. */
export function linesOf(text: string, paragraphs: ReadonlyArray<readonly Resting[]>): Line[] {
  const lines = text.split('\n');
  const out: Line[] = lines.map((t) => ({ text: t }));
  for (const [para, block] of paragraphLines(lines).entries())
    for (const i of block) out[i].rests = paragraphs[para] ?? [];
  return out;
}

/** The text the lines make and what its paragraphs rest on, with its links. */
export function assemble(store: Store, lines: readonly Line[], index: ProjectIndex): { text: string } & Rest {
  const texts = lines.map((l) => l.text);
  const hash = hashNow(store);
  const blocks = paragraphLines(texts);
  const paragraphs = blocks.map((block) => {
    const rests = new Map<string, string>();
    for (const i of block)
      for (const r of lines[i].rests ?? [])
        // Where two runs of lines are one paragraph now, a file that changed for one of them stays changed.
        if (!rests.has(r.rel) || r.hash !== hash(r.rel, r.hash)) rests.set(r.rel, r.hash);
    return [...rests].map(([rel, h]) => ({ rel, hash: h }));
  });
  return {
    text: texts.join('\n'),
    paragraphs,
    ...linksOf(
      store,
      blocks.map((block) => block.map((i) => texts[i]).join('\n')),
      index,
    ),
  };
}

/** Stores a note with the files each of its paragraphs rests on, at the hashes they had when it was written. */
export function putNote(
  tree: NoteTree,
  store: Store,
  model: string,
  note: Omit<NewNote, 'links' | 'status' | 'model'>,
  rest: Rest,
): void {
  const now = hashNow(store);
  const hashes = new Map(Object.entries(rest.hashes));
  for (const rests of rest.paragraphs)
    // A fact is no file the note was written from: only the anchors keep it.
    for (const r of rests)
      if (!isFactKey(r.rel) && (!hashes.has(r.rel) || r.hash !== now(r.rel))) hashes.set(r.rel, r.hash);
  const writtenFrom = [...hashes.keys()];
  for (const [rel, hash] of hashes) if (hash === '') hashes.delete(rel);
  tree.put({ ...note, links: rest.links, status: 'ok', model }, Date.now(), { writtenFrom, hashes });
  store.anchors.replaceOfNote(
    note.id,
    rest.paragraphs.flatMap((rests, para) => rests.map((r) => ({ para, ...r }))),
  );
}

/** The text cut to whole lines within `max` characters. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = text.lastIndexOf('\n', max);
  return text.slice(0, end > 0 ? end : max).trimEnd();
}

/** A line that opens or closes a code block. */
const FENCE = /^[ \t]*(```|~~~)/;

/** The title of a `## ` line as it is compared, or undefined for another line. */
const titleLine = (line: string): string | undefined =>
  line.startsWith('## ') ? titleKey(line.slice(3, 203)) : undefined;

/**
 * The lines that stand in a code block, and the block that is never closed. A line opens a block only when it holds no
 * further mark, and a `## ` title that was asked for ends an open one, so that a block left open in one part does not pair
 * with a mark in the next.
 */
function codeLines(
  lines: readonly string[],
  asked?: ReadonlyMap<string, string>,
): { inside: Set<number>; open?: { at: number; mark: string } } {
  const inside = new Set<number>();
  let open: { at: number; mark: string } | undefined;
  for (const [i, line] of lines.entries()) {
    if (open && asked?.has(titleLine(line) ?? '')) open = undefined;
    const fence = FENCE.exec(line);
    if (!fence) continue;
    const mark = fence[1];
    if (!open) {
      if (!line.includes(mark, fence[0].length)) open = { at: i, mark };
    } else if (open.mark === mark) {
      for (let k = open.at; k <= i; k++) inside.add(k);
      open = undefined;
    }
  }
  return { inside, open };
}

/**
 * The `## title` blocks of a reply for the titles that were asked for, each under the title as it was asked. Only such a
 * line, outside a code block, begins one; everything else belongs to the block it stands in. The last one of a reply that
 * was cut short is not whole and is left out.
 */
export function sectionsIn(
  reply: string,
  asked: readonly string[],
  cutShort: boolean,
): Array<{ title: string; body: string }> {
  const byKey = new Map(asked.map((t) => [titleKey(t), t] as const));
  const lines = reply.split('\n');
  const { inside } = codeLines(lines, byKey);
  const out: Array<{ title: string; lines: string[] }> = [];
  for (const [i, line] of lines.entries()) {
    const title = inside.has(i) ? undefined : byKey.get(titleLine(line) ?? '');
    if (title !== undefined) out.push({ title, lines: [] });
    else out[out.length - 1]?.lines.push(line);
  }
  if (cutShort) out.pop();
  return out.map((s) => ({ title: s.title, body: s.lines.join('\n').trim() })).filter((s) => s.body !== '');
}

/** The marks of a heading that the app reads as its own section, and would later take out or move with its text. */
const APP_HEADING =
  /^#{1,6}[^\S\n]*(?=(?:why it is this way|key decisions|gaps|why not recorded|said in meetings|everyday words)\b)/i;

/** A part or chapter as it is stored: within `max` characters, its code blocks closed, the app's headings left to the app. */
export function storedBody(body: string, max: number): string {
  const lines = body.split('\n');
  const { inside, open } = codeLines(lines);
  // The lines of a block that is never closed are code too: it is closed below.
  const plain = lines.map((line, i) =>
    inside.has(i) || (open && i >= open.at) ? line : line.replace(APP_HEADING, ''),
  );
  const text = cut(plain.join('\n'), max);
  const left = codeLines(text.split('\n')).open;
  return left ? `${text}\n${left.mark}` : text;
}

/** The first sentences of a part, as its topic's summary. */
export const summaryOfPart = (body: string): string =>
  clipWords(
    body
      .slice(0, 2 * TOPIC_SUMMARY_CHARS)
      .replace(/[#*`]/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
    TOPIC_SUMMARY_CHARS,
  );
