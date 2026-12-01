import type { Store } from '../index/store';
import { isTestPath } from '../model/paths';

// What the page writer read. For each page the build keeps the tool calls the writer made while writing it: which file and
// line range a read returned, what a search or a symbol lookup asked for, how large the answer was and whether it was cut.
// Never the text that came back. The record lives in the project's index (meta key `page-reads:<page id>`), so it stays on
// this PC, is replaced when the page is written again and is removed with the page (NoteTree) and with the index.

/** One tool call. `file`, `from` and `to` are what a read_range call returned, which can be less than it asked for. */
export interface PageRead {
  tool: string;
  input: unknown;
  chars: number;
  cut: boolean;
  file?: string;
  from?: number;
  to?: number;
}

/** At most this many calls are kept for a page (a page run is at most 30 steps, several calls each). */
export const MAX_PAGE_READS = 300;
/** A string in a call's arguments is kept to this many characters, so the record stays small whatever the writer sends. */
const MAX_INPUT_STRING = 160;
/** The head line of a read_range answer: the file, the lines returned and the file's length. */
const RANGE_HEAD = /^(.{1,300}) lines (\d+)-(\d+) of \d+/;
/** The words a tool's answer carries when it was cut (see the tools in tools.ts). */
const CUT_MARK = /result cut at|capped at/;

/** The `tool` of an entry that is a range handed over in the starting material. */
export const HANDED_TOOL = 'handed';

export const pageReadsKey = (pageId: string): string => `page-reads:${pageId}`;

const bounded = (value: unknown): unknown => {
  if (typeof value === 'string') return value.slice(0, MAX_INPUT_STRING);
  if (Array.isArray(value)) return value.slice(0, 10).map(bounded);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 10)
        .map(([k, v]) => [k, bounded(v)]),
    );
  return value;
};

/** A file range the page's starting material held, so an audit knows what the writer saw without asking. It is not a tool call. */
export function handedOf(h: { file: string; from: number; to: number }): PageRead {
  return { tool: HANDED_TOOL, input: { file: h.file }, chars: 0, cut: false, file: h.file, from: h.from, to: h.to };
}

/** The record of one call, from what the tool was given and what it answered. */
export function readOf(tool: string, input: unknown, result: unknown): PageRead {
  const text = String(result);
  const head = tool === 'read_range' ? RANGE_HEAD.exec(text) : null;
  return {
    tool,
    input: bounded(input),
    chars: text.length,
    cut: CUT_MARK.test(text),
    ...(head ? { file: head[1], from: Number(head[2]), to: Number(head[3]) } : {}),
  };
}

/**
 * How many of the files a functionality owns no one saw while its page was written: files of the index that are not tests and not of
 * role other (generated files are never indexed), that were neither handed over in the starting material nor returned by a read.
 * A measure of the build; nothing acts on it.
 */
export function unreadFiles(store: Store, topicId: string, reads: readonly PageRead[]): number {
  const seen = new Set(reads.flatMap((r) => (r.file !== undefined ? [r.file] : [])));
  const indexed = new Map(store.fileTable.fileIndexRows().map((r) => [r.rel, r] as const));
  return store.topics.topicFiles(topicId).filter((f) => {
    const row = indexed.get(f.rel);
    return row !== undefined && row.role !== 'other' && !isTestPath(f.rel) && !seen.has(f.rel);
  }).length;
}

/**
 * The files a page was written from: those handed over in its starting material and those a read_range call returned. A file a search
 * or a symbol lookup only mentioned is not one the writer saw, so it is not counted. Each file once, in the order first seen.
 */
export function writtenFromOf(reads: readonly PageRead[]): string[] {
  return [
    ...new Set(
      reads.flatMap((r) =>
        r.file !== undefined && (r.tool === HANDED_TOOL || r.tool === 'read_range') ? [r.file] : [],
      ),
    ),
  ];
}

/** Keeps the record of a page (replacing an earlier one). */
export function savePageReads(store: Store, pageId: string, reads: PageRead[]): void {
  store.meta.set(pageReadsKey(pageId), JSON.stringify(reads.slice(0, MAX_PAGE_READS)));
}

/** The record of a page, or an empty list when there is none or it cannot be read. */
export function pageReads(store: Store, pageId: string): PageRead[] {
  try {
    const raw = store.meta.get(pageReadsKey(pageId));
    const parsed: unknown = raw === undefined ? [] : JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PageRead[]) : [];
  } catch {
    return [];
  }
}
