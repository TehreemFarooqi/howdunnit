/** What the model reads for one piece of history, and the source text a quote must come from. */
export interface Episode {
  /** 'commit:<sha>' | 'commits:<firstSha>' (short-message commits grouped) | 'disc:<session>:<firstSeq>' | 'memory:<name>' | 'code:<rel>' (the rationale comments of one file) */
  id: string;
  kind: 'commit' | 'discussion' | 'memory' | 'code';
  ts: number;
  signal: number;
  /** What the model reads, at most EPISODE_CHARS. */
  text: string;
  /** ref -> the exact source text a quote must come from. */
  refs: Record<string, string>;
  /**
   * For an exchange ref, the same text in two parts: the developer's own typed words (pasted material left out) and the
   * assistant's reply. A quote from `prompt` is the developer's own statement. Other refs have no entry.
   */
  parts?: Record<string, { prompt: string; reply: string }>;
  /** ref -> the time of that ref's own source (the commit's date, the exchange's time, the note's time); a ref missing here has the episode's `ts`. */
  refTimes?: Record<string, number>;
  /** Of `text`. */
  hash: string;
  /** The names of the files the commit (or the grouped commits) touched, or the one file of a code episode; empty for the other kinds. */
  files: string[];
  /** For a group of short commits: the files of each commit by its `commit:<sha7>` ref, so a record is tied only to the commits it cites. */
  refFiles?: Record<string, string[]>;
}
