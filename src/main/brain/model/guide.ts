/** One part of the system as the guide's opening names it. */
export interface GuidePart {
  id: string;
  title: string;
  /** What people say when they ask about it. */
  says: string[];
  /** The names it goes by in the code. */
  inCode: string[];
  /** Its main files, only those the index holds. */
  files: string[];
}

/** A piece of the guide that can be read alone. */
export interface GuidePassage {
  noteId: string;
  chapter: string;
  head: string;
  text: string;
  order: number;
  files: string[];
}
