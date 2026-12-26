// What an answer is made of: references, the finished answer and the events that carry it.

import type { Usage } from './llm';

/** What the app can show for one cited source. Always built from a block the app supplied. */
export interface CodeReference {
  kind: 'code';
  blockId: string;
  /** Project-relative, forward slashes. */
  path: string;
  startLine: number;
  endLine: number;
  /** File modification date, YYYY-MM-DD. */
  date: string;
}

export interface HistoryReference {
  kind: 'history';
  blockId: string;
  /** The session id; for a commit its full sha, for a memory note its file name. */
  sessionId: string;
  title: string;
  /** YYYY-MM-DD. */
  date: string;
  /** The indexed, redacted excerpt. */
  excerpt: string;
  /** Decision records only: the status the index holds (proposed, implemented, superseded or unknown). `title` is the record's title. */
  status?: string;
  /** Decision records only: up to five labelled sources (commits, conversations, memory notes), each with a YYYY-MM-DD date. */
  sources?: Array<{ label: string; date: string }>;
  /** Decision records and commits: the project-relative code files behind them that the index still holds. An answer that used the item lists them under it. */
  files?: string[];
}

/** A model-written project note (one `## ` section of it). Shown as its title and date; there is no file to open. */
export interface NoteReference {
  kind: 'note';
  blockId: string;
  noteId: string;
  title: string;
  /** Epoch milliseconds the note was written. */
  updatedAt: number;
  /** True when the code the note links to changed after it was written. */
  stale?: boolean;
  /** The commits, conversations and memory notes behind the note's "why" lines: a short label and a YYYY-MM-DD date each. */
  history?: Array<{ label: string; date: string }>;
  /** The project-relative code files the page was written from, each once, in the page's order. They are what an answer that used the page lists under it. */
  files?: string[];
}

export type Reference = CodeReference | HistoryReference | NoteReference;

export interface AnswerDone {
  usage: Usage | null;
  /** The final answer text (unknown `[S#]` labels removed); empty when `notFound` is set. */
  text: string;
  /** The question as the model understood it, when the evidence does not contain the answer. */
  notFound: string | null;
  references: Reference[];
  /** True when the provider stopped the answer before it was finished (the token limit): the text is real but incomplete, and the window says so. */
  cutShort: boolean;
  /** Present only in the Store build with the Howdunnit account: the id the window rates this answer by (`answer:feedback`). */
  feedbackId?: string;
}

/** A thumb on a finished answer. */
export type FeedbackRating = 'up' | 'down';

/**
 * Why an answer failed, when the window must treat it differently from other errors: `refused` is the provider declining, so no text of that
 * answer is kept; `nothing-heard` is a meeting Ask before anything was said, which is not a failure.
 */
export type AnswerErrorReason = 'refused' | 'nothing-heard';

/** How an `ask:start` call ended, returned in its reply so the window does not depend on event order. */
export type AskOutcome =
  | { kind: 'done'; done: AnswerDone }
  | { kind: 'error'; message: string; reason?: AnswerErrorReason }
  | { kind: 'superseded' };

/**
 * Every answer event carries the id the window gave its `ask:start`, so the window can drop events of a replaced
 * request. Ids are per window, never a global key. `answer:reference` events are provisional: the references in
 * `answer:done` are the authority and replace them.
 */
export type AnswerEvent<T> = { requestId: number } & T;

/** Sent to the bar before an answer to a heard question starts: the question main took from what was heard. */
export interface AnswerQuestion {
  requestId: number;
  question: string;
}
