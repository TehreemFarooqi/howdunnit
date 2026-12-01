// The history references that a page of the project notes can rest on: its why section is built from the decision records (page-why.ts), and the answer reads it back as these links.

/** A history link: a commit (full sha), a Claude Code conversation or memory locator, or a decision record id. */
export type HistoryLink =
  | { type: 'commit'; sha: string }
  | { type: 'session'; locator: string }
  | { type: 'memory'; locator: string }
  | { type: 'decision'; id: string };

export type NoteKind = 'system' | 'feature';

export interface NoteLink {
  /** Path relative to the project folder, forward slashes. */
  path: string;
  start: number;
  end: number;
  /** The heading of the part of the page the link backs ('' for the lead). */
  section: string;
}

export interface NoteNode {
  id: string;
  kind: NoteKind;
  parent: string | null;
  title: string;
  text: string;
  links: NoteLink[];
  related: string[];
  /** Validated history links of the why lines (commits, conversations). */
  history: HistoryLink[];
  status: string;
  model: string;
  /** When the note was written. */
  updatedAt: number;
  /** When it was marked stale or dropped by a refresh; null while it is current. */
  staleAt: number | null;
}

export type NewNote = Omit<NoteNode, 'history' | 'updatedAt' | 'staleAt' | 'parent'> & {
  parent?: string | null;
  history?: HistoryLink[];
};

export interface CatalogueEntry {
  id: string;
  kind: NoteKind;
  title: string;
  status: string;
  updatedAt: number;
}
