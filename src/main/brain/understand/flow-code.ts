import { createHash } from 'node:crypto';
import type { FileIndexRow, Store } from '../index/store';
import type { TopicFile } from '../model/topic';
import { commentFreeReader, numberedLines } from './comment-free';
import { settingsFilesOf } from './map';
import { isTestPath } from '../model/paths';
import { isSeedClass } from './seed-files';
import { flowWalk } from './flow-walk';
import type { FlowPart } from './page-notes';
import { clean } from '../model/text';

// The code a functionality page's writer is handed before it reads anything, in the order the functionality runs: the
// files in the order the walk over the call edges first reaches them (flow-walk.ts), then the rest of its files. When
// the index holds no calls for the functionality (a language it does not read calls in), the order is the files where
// it starts first, then the files they import that belong to the functionality (breadth first over the import edges
// the index holds), then the rest of its files by role. The writer reads it top down, the way the code is run, instead
// of by folder. The code is part of the writer's starting material, so it reads more only for what is not in it,
// instead of fetching one range per step and sending everything it has read again on every step.
//
// The text is the stored, already redacted code of the index, with comments blanked: the same lines, made by the same
// function (`numberedLines`), as `read_range` returns, so what is handed over and what a read returns are identical.
// Up to CODE_CHARS characters of code are handed over. A file that does not fit whole is cut at the end of a whole
// function or block where the parse gives one (else at a line) and says which lines it does not hold; a file that does
// not fit at all, and every file after the budget is used, is listed as not included, and the writer can read it with
// the tools. A file larger than CODE_CHARS, the whole of a page's budget, is not cut: it is listed with its size and
// the names of what it defines.

/** The most characters of code handed over for one page. */
export const CODE_CHARS = 200_000;
/** A file is cut only at a place where at least this many lines come before the cut. */
const MIN_CUT_LINES = 8;
/** The most files named in the "not included" lines of one page. The rest are counted. */
const MAX_NOT_INCLUDED = 30;

const ROLES: TopicFile['role'][] = ['entry', 'core', 'support'];

export interface HandedRange {
  file: string;
  from: number;
  to: number;
}

export interface FlowCode {
  /** The code with its notes on what is not included; empty when the functionality has nothing to hand over. */
  text: string;
  /** The files and line ranges that are in `text`, in order: what the writer saw without asking. */
  handed: HandedRange[];
  /** The outline of the flow (see flow-walk.ts), or the sentence saying it is not available. Absent when the functionality has no file. */
  outline?: string;
  /** The functions of the functionality that nothing reaches, one per line. Absent when there are none or no outline. */
  unreached?: string;
  /**
   * What a functionality too large for one run is split by, in the order of the flow: each starting function with the files its walk
   * reaches (whole), then the files nothing reaches as one part; with no outline, each file of the functionality in the order it is
   * handed. Present for the functionality's own files (flowCode), not for other hand-overs.
   */
  parts?: FlowPart[];
}

const oneLine = (s: string): string => clean(s, 300);

/** The most names of definitions listed in the outline of a file that is larger than the whole budget. */
const MAX_OUTLINE_NAMES = 40;

/** The heading of a file's block. */
const fileHead = (row: FileIndexRow, shown: string): string =>
  `File: ${oneLine(row.rel)} (${row.lines} lines${shown})\n`;

/** Files of role other and test files are never handed over (a writer may open a test with its tools). */
const neverHanded = (row: FileIndexRow): boolean => row.role === 'other' || isTestPath(row.rel);

/** What the outline of a file larger than the whole budget counts for when a functionality's code is measured. */
const OUTLINE_CHARS = 600;

/**
 * The characters each file would take in what a writer is handed (its whole block and the separator), by path: what `handCode` spends on
 * it. Files never handed over and files with no stored text count 0, and a file larger than CODE_CHARS counts as its outline.
 */
export function handedChars(store: Store, rows: readonly FileIndexRow[]): Map<string, number> {
  const reader = commentFreeReader(store);
  const out = new Map<string, number>();
  for (const row of rows) {
    if (neverHanded(row) || !reader.held(row).some(Boolean)) {
      out.set(row.rel, 0);
      continue;
    }
    const whole = fileHead(row, '') + numberedLines(reader, row, 1, row.lines).join('\n');
    out.set(row.rel, whole.length > CODE_CHARS ? OUTLINE_CHARS : whole.length + 2);
  }
  return out;
}

/** The line that ends the list of what the page does not hold. */
const READ_HINT = '(Read these with read_range when a rule depends on them.)';

/**
 * The files of a functionality in the order of its flow: the starting points, then what they import that belongs to it (breadth first),
 * then the rest by role. A functionality with no starting point that is in the index starts from its core files, in path order (the map's
 * files are stored by path, not in the order the planner listed them), and one with no core file from its support files. Only files the index holds are returned.
 */
export function flowOrder(store: Store, topicId: string): FileIndexRow[] {
  return orderOf(store, functionalityFiles(store, topicId));
}

function orderOf(store: Store, files: ReturnType<typeof functionalityFiles>): FileIndexRow[] {
  const { rows, listed, starting } = files;
  const members = new Set(listed.map((f) => f.rel));
  const byId = new Map([...rows.values()].map((r) => [r.id, r] as const));

  const out: string[] = [];
  const seen = new Set<string>();
  const queue: string[] = [];
  const take = (rel: string): void => {
    if (seen.has(rel)) return;
    seen.add(rel);
    out.push(rel);
    queue.push(rel);
  };
  for (const f of starting) take(f.rel);
  while (queue.length > 0) {
    const row = rows.get(queue.shift()!);
    if (!row) continue;
    for (const dst of store.imports.importTargets(row.id)) {
      const to = byId.get(dst);
      if (to && members.has(to.rel)) take(to.rel);
    }
  }
  for (const role of ROLES) for (const f of listed) if (f.role === role) take(f.rel);
  return out.map((rel) => rows.get(rel)!);
}

/** The index's files by path, the files of a functionality the index holds, and the ones where it starts (entry, else core, else support). */
function functionalityFiles(
  store: Store,
  topicId: string,
): { rows: Map<string, FileIndexRow>; listed: TopicFile[]; starting: TopicFile[] } {
  const rows = new Map(store.fileTable.fileIndexRows().map((r) => [r.rel, r] as const));
  const listed = store.topics.topicFiles(topicId).filter((f) => rows.has(f.rel));
  const starting = ROLES.map((role) => listed.filter((f) => f.role === role)).find((l) => l.length > 0) ?? [];
  return { rows, listed, starting };
}

/**
 * The code of a functionality in flow order within `budget` characters, with a note for every file or part of a file left out. Files of
 * role other, test files and files with no stored text are never handed over (a writer may open a test with its tools).
 */
export function flowCode(store: Store, topicId: string, o: { budget?: number } = {}): FlowCode {
  // The index's file table is read once for the order and the walk.
  const files0 = functionalityFiles(store, topicId);
  const order = orderOf(store, files0);
  const { listed, starting, rows } = files0;
  const walk = flowWalk(store, topicId, { members: new Set(listed.map((f) => f.rel)), starting, rows });
  // With a flow, the files come in the order the walk first reached them, then the ones nothing reached in today's order. Without one, today's order.
  let files = order;
  if (walk.available) {
    const byRel = new Map(order.map((r) => [r.rel, r] as const));
    const reached = walk.files.flatMap((rel) => byRel.get(rel) ?? []);
    const seen = new Set(reached.map((r) => r.rel));
    files = [...reached, ...order.filter((r) => !seen.has(r.rel))];
  }
  const handed = handCode(store, files, o.budget ?? CODE_CHARS);
  let parts: FlowPart[];
  if (walk.available) {
    const reached = new Set(walk.roots.flatMap((r) => r.files));
    parts = walk.roots.map((r) => ({ head: r.head, files: r.files }));
    const rest = files.map((r) => r.rel).filter((rel) => !reached.has(rel));
    if (rest.length > 0) parts.push({ head: null, files: rest });
  } else parts = files.map((r) => ({ head: null, files: [r.rel] }));
  return {
    ...handed,
    parts,
    ...(walk.outline ? { outline: walk.outline } : {}),
    ...(walk.unreached ? { unreached: walk.unreached } : {}),
  };
}

/**
 * The code of `files`, in the order given, within `budget` characters, with a note for every file or part of a file left out. The one
 * routine behind every message to a writer of the notes that hands code over: a functionality page, the settings page and the system page.
 */
export function handCode(store: Store, files: readonly FileIndexRow[], budget: number): FlowCode {
  const reader = commentFreeReader(store);
  const blocks: string[] = [];
  const handed: HandedRange[] = [];
  const notes: string[] = [];
  let omitted = 0;
  let room = budget;
  /** A block and the separator before it count against the budget. */
  const cost = (block: string): number => block.length + (blocks.length > 0 ? 2 : 0);
  const leave = (note: string): void => {
    if (notes.length < MAX_NOT_INCLUDED) notes.push(note);
    else omitted += 1;
  };

  for (const row of files) {
    if (neverHanded(row)) continue;
    const held = reader.held(row);
    if (!held.some(Boolean)) continue; // no stored text: a read returns none either
    const name = oneLine(row.rel);
    const numbered = numberedLines(reader, row, 1, row.lines);
    // Cost of lines 1..n as they would be written: `upTo[n]`.
    const upTo: number[] = [0];
    let run = 0;
    let at = 0;
    for (let n = 1; n <= row.lines; n++) {
      if (held[n - 1]) run += numbered[at++].length + 1;
      upTo[n] = run;
    }
    const head = (shown: string): string => fileHead(row, shown);
    const whole = head('') + numbered.join('\n');
    if (whole.length > CODE_CHARS) {
      // Larger than everything a functionality page's writer is handed (whatever this caller's budget): its path, its size and what it defines; the writer reads the parts it needs.
      const names = [
        ...new Set(
          store.symbols
            .symbolsOfFile(row.id)
            .filter((s) => s.kind !== 'heading' && s.kind !== 'key')
            .sort((a, b) => a.startLine - b.startLine)
            .map((s) => oneLine(s.name)),
        ),
      ];
      const shown = names.slice(0, MAX_OUTLINE_NAMES).join(', ');
      const more = names.length > MAX_OUTLINE_NAMES ? `, and ${names.length - MAX_OUTLINE_NAMES} more` : '';
      leave(
        `Not included: ${name}, ${row.lines} lines, ${whole.length} characters${names.length > 0 ? `. It defines: ${shown}${more}` : ''}`,
      );
      continue;
    }
    if (cost(whole) <= room) {
      blocks.push(whole);
      room -= cost(whole);
      handed.push({ file: row.rel, from: 1, to: row.lines });
      continue;
    }

    // It does not fit whole: the first lines that fit, ending where a whole top-level function or block ends when the parse gives one.
    const space = room - (blocks.length > 0 ? 2 : 0) - head(', lines 1-99999 below').length;
    let fit = 0;
    for (let n = 1; n <= row.lines; n++) if (upTo[n] <= space) fit = n;
    const symbols = store.symbols.symbolsOfFile(row.id).filter((s) => s.kind !== 'heading' && s.kind !== 'key');
    const depth = symbols.length > 0 ? Math.min(...symbols.map((s) => s.depth)) : 0;
    const ends = symbols
      .filter((s) => s.depth === depth && s.endLine <= fit && s.endLine >= MIN_CUT_LINES)
      .map((s) => s.endLine);
    let last = ends.length > 0 ? Math.max(...ends) : fit;
    while (last > 0 && !held[last - 1]) last -= 1;
    if (last < 1) {
      leave(`Not included: ${name}, ${row.lines} lines`);
      continue;
    }
    let first = 1;
    while (!held[first - 1]) first += 1;
    const block = head(`, lines ${first}-${last} below`) + numberedLines(reader, row, first, last).join('\n');
    if (cost(block) > room) {
      leave(`Not included: ${name}, ${row.lines} lines`);
      continue;
    }
    blocks.push(block);
    room -= cost(block);
    handed.push({ file: row.rel, from: first, to: last });
    if (first > 1) leave(`Not included: ${name} lines 1-${first - 1} of ${row.lines}`);
    if (last < row.lines) leave(`Not included: ${name} lines ${last + 1}-${row.lines} of ${row.lines}`);
  }

  if (omitted > 0) notes.push(`Not included: ${omitted} more files or parts of files`);
  const tail = notes.length > 0 ? `${notes.join('\n')}\n${READ_HINT}` : '';
  return { text: [blocks.join('\n\n'), tail].filter(Boolean).join('\n\n'), handed };
}

const signatureKey = (pageId: string): string => `page-code:${pageId}`;

/**
 * What a page was written from: the files and line ranges of the code handed over and the hash of each file. A page is written again
 * when this changes (a file was placed on its functionality, or a file it was written from changed).
 */
export function codeSignature(store: Store, code: Pick<FlowCode, 'handed'>): string {
  const h = createHash('sha256');
  for (const r of code.handed) h.update(`${r.file}:${r.from}-${r.to}:${store.files.fileHash(r.file) ?? ''}\n`);
  return h.digest('hex');
}
export const saveCodeSignature = (store: Store, pageId: string, signature: string): void =>
  store.meta.set(signatureKey(pageId), signature);
export const storedCodeSignature = (store: Store, pageId: string): string | undefined =>
  store.meta.get(signatureKey(pageId));

/** The most characters of code handed to the system page's writer: the build, deployment and starting-point files. */
export const SYSTEM_CODE_CHARS = 40_000;

/** The code of the files the map named as defining settings, in the order named, in full up to CODE_CHARS. Empty when it named none. */
export function settingsCode(store: Store): FlowCode {
  const rows = new Map(store.fileTable.fileIndexRows().map((r) => [r.rel, r] as const));
  const files = settingsFilesOf(store).flatMap((rel) => {
    const row = rows.get(rel);
    return row ? [row] : [];
  });
  return handCode(store, files, CODE_CHARS);
}

/**
 * The code of the system page's writer: the build and deployment files the index knows (containers, CI, infrastructure, manifests; the
 * ones `isSeedClass` names), then the starting points of the live functionalities, each file once, up to SYSTEM_CODE_CHARS.
 */
export function systemCode(store: Store): FlowCode {
  const rows = store.fileTable.fileIndexRows();
  const byRel = new Map(rows.map((r) => [r.rel, r] as const));
  const files: FileIndexRow[] = rows.filter((r) => isSeedClass(r.rel)).sort((a, b) => a.rel.localeCompare(b.rel));
  const seen = new Set(files.map((f) => f.rel));
  const live = store.topics
    .all()
    .filter((t) => t.status !== 'dropped')
    .sort((a, b) => b.importance - a.importance || a.id.localeCompare(b.id));
  for (const t of live) {
    for (const f of store.topics.topicFiles(t.id)) {
      const row = byRel.get(f.rel);
      if (f.role !== 'entry' || !row || seen.has(f.rel)) continue;
      seen.add(f.rel);
      files.push(row);
    }
  }
  return handCode(store, files, SYSTEM_CODE_CHARS);
}
