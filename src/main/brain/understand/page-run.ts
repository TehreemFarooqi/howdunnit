import type { Store } from '../index/store';
import type { PageMeasures } from './page-measures';
import { PAGE_LIMIT } from './page-text';

// How one page was written, so a slow build can be read page by page: the model's seconds, its steps and what the app counted in the
// hand-in without asking the writer again (fenced code blocks in the prose, sources that named no indexed file) and what the page was
// measured for (page-measures.ts: tool markup, sentences about the writer's own reading, code identifiers, length). Never page text or file
// content. The record lives in the project's index (meta key `page-run:<page id>`), so it stays on this PC, is replaced when the page is
// written again and is removed with the page (NoteTree) and with the index.

export interface PageRun {
  /** Seconds the page's run took, to one decimal. */
  seconds: number;
  /** Model steps. */
  steps: number;
  /** Fenced code blocks in the prose of the page. They stay in the text. */
  codeBlocks: number;
  /** Sources whose file is not an indexed file. The page is stored all the same. */
  unresolvedSources: number;
  /** Tool markup or raw structured data in the text (page-measures.ts). A measure only: nothing is sent back and nothing is changed. */
  markup: number;
  /** Sentences about the writer's own reading. */
  readingSentences: number;
  /** Words shaped like code that the page does not give as a name of a setting, table or file. */
  identifiers: number;
  /** Characters of the page as the writer handed it in. */
  chars: number;
  /** The page limit the page was written under (PAGE_LIMIT then). 0 for a record that has none. Answers cut a page at this, never at a later build's limit. */
  pageLimit: number;
  /** True when the page is longer than its target. */
  overTarget: boolean;
  /** Files the functionality owns that were neither handed over nor read while the page was written (page-reads.ts, `unreadFiles`). A measure only. */
  unreadFiles: number;
  /** Notes taken while the functionality was traced (their text is kept apart, under `page-notes:<page id>`). */
  notes: number;
  /** Tracing runs: 1, or the number of groups of a large functionality; 0 for a page written by the single run. */
  traceRuns: number;
  /** Model steps of the tracing runs, in all. */
  traceSteps: number;
  /** True when tracing took no note, so the page was written by the single run that reads the material. */
  singleRun: boolean;
  /** Tracing runs of a split page that failed twice: the page was written from the notes of the others. */
  traceFailedRuns: number;
}

/** What the page's run did in its two phases (see build/stage-page.ts). */
export interface TraceRecord {
  notes: number;
  runs: number;
  steps: number;
  singleRun: boolean;
  failedRuns?: number;
  /** The notes as the writing run was given them (renderNotes). Kept with the page so a wrong page can be traced back to its notes or its writing. */
  text?: string;
}

/** The bounds keep the record small whatever is sent. */
const MAX_NUMBER = 1_000_000;

export const pageRunKey = (pageId: string): string => `page-run:${pageId}`;
/** The notes a page was written from: model output about the project's code, the same kind of text as the page, kept on this PC with it. */
export const pageNotesKey = (pageId: string): string => `page-notes:${pageId}`;

/** The most characters of kept notes: the most notes a page takes, each at its longest with its step and lines. */
const MAX_NOTES_TEXT = 120 * 1800;

/** The notes the page was written from, or null when it was written without notes. */
export function pageNotes(store: Store, pageId: string): string | null {
  return store.meta.get(pageNotesKey(pageId)) ?? null;
}

const count = (n: unknown): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(MAX_NUMBER, Math.max(0, n)) : 0;

/** Keeps the record of a page (replacing an earlier one). `ms` is the run's milliseconds. */
export function savePageRun(
  store: Store,
  pageId: string,
  run: {
    ms: number;
    steps: number;
    codeBlocks: number;
    unresolvedSources: number;
    measures: PageMeasures;
    unreadFiles?: number;
    trace?: TraceRecord;
  },
): void {
  const record: PageRun = {
    seconds: Math.round(count(run.ms) / 100) / 10,
    steps: Math.round(count(run.steps)),
    codeBlocks: Math.round(count(run.codeBlocks)),
    unresolvedSources: Math.round(count(run.unresolvedSources)),
    markup: Math.round(count(run.measures.markup)),
    readingSentences: Math.round(count(run.measures.readingSentences)),
    identifiers: Math.round(count(run.measures.identifiers)),
    chars: Math.round(count(run.measures.chars)),
    pageLimit: PAGE_LIMIT,
    overTarget: run.measures.overTarget,
    unreadFiles: Math.round(count(run.unreadFiles)),
    notes: Math.round(count(run.trace?.notes)),
    traceRuns: Math.round(count(run.trace?.runs)),
    traceSteps: Math.round(count(run.trace?.steps)),
    singleRun: run.trace?.singleRun === true,
    traceFailedRuns: Math.round(count(run.trace?.failedRuns)),
  };
  store.meta.set(pageRunKey(pageId), JSON.stringify(record));
  const text = run.trace?.text;
  if (text !== undefined && text !== '') store.meta.set(pageNotesKey(pageId), text.slice(0, MAX_NOTES_TEXT));
  else store.meta.delete(pageNotesKey(pageId));
}

/** The record of a page, or null when there is none or it cannot be read. */
export function pageRun(store: Store, pageId: string): PageRun | null {
  try {
    const raw = store.meta.get(pageRunKey(pageId));
    if (raw === undefined) return null;
    const p = JSON.parse(raw) as Partial<PageRun>;
    return {
      seconds: count(p.seconds),
      steps: count(p.steps),
      codeBlocks: count(p.codeBlocks),
      unresolvedSources: count(p.unresolvedSources),
      markup: count(p.markup),
      readingSentences: count(p.readingSentences),
      identifiers: count(p.identifiers),
      chars: count(p.chars),
      pageLimit: Math.round(count(p.pageLimit)),
      overTarget: p.overTarget === true,
      unreadFiles: Math.round(count(p.unreadFiles)),
      notes: Math.round(count(p.notes)),
      traceRuns: Math.round(count(p.traceRuns)),
      traceSteps: Math.round(count(p.traceSteps)),
      singleRun: p.singleRun === true,
      traceFailedRuns: Math.round(count(p.traceFailedRuns)),
    };
  } catch {
    return null;
  }
}
