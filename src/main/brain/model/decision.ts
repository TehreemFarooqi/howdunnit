export type DecisionStatus = 'proposed' | 'implemented' | 'superseded' | 'unknown';
/** Why a record's status is `unknown`: a closed set. */
export const STATUS_NOTES = ['no-anchor', 'off-branch', 'code-gone', 'comment-unverified', 'not-found'] as const;
export type StatusNote = (typeof STATUS_NOTES)[number];
export type DecisionKind = 'architecture' | 'behaviour' | 'tooling' | 'process' | 'scope';
export const KINDS: readonly DecisionKind[] = ['architecture', 'behaviour', 'tooling', 'process', 'scope'];

export interface Decision {
  id: string;
  episode: string;
  title: string;
  statement: string;
  reason: string;
  alternatives: string[];
  kind: DecisionKind;
  anchors: string[];
  evidence: Array<{ ref: string; quote: string }>;
  status: DecisionStatus;
  /** Why the status is `unknown`; null for any other status. */
  statusNote?: StatusNote | null;
  decidedAt: number;
  /** The id of the record that replaced this one. */
  supersededBy: string | null;
  /** What this record says it replaces: a title when the model wrote it, the older record's id once the replacement is established. */
  replaces: string | null;
  /** The source's own words that say this choice replaced the earlier one, found in the source by `findQuote`; null when none was found. */
  replacesQuote?: string | null;
  /** The ref `replacesQuote` comes from, and the time of that ref's source. */
  replacesRef?: string | null;
  replacesAt?: number | null;
  /** The text presents the choice as a trial ("let's try", "for now"): it never supersedes another record. */
  tentative?: boolean;
  /** For a record stated in a code comment: the lines of the code that carry the choice out, found word for word in the code shown with the comment; null when none. */
  codeQuote?: string | null;
  /** The file `codeQuote` is in (project-relative). */
  codeFile?: string | null;
  model: string;
}

export const TITLE_CHARS = 120;
export const STATEMENT_CHARS = 400;
export const REASON_CHARS = 600;
/**
 * The lengths the mining prompt asks for. They sit below the caps above, because a model overshoots a length it
 * is asked for; a record written to the target is never cut.
 */
export const TITLE_TARGET = 80;
export const STATEMENT_TARGET = 300;
export const REASON_TARGET = 400;
export const ALTERNATIVES_MAX = 5;
export const ALTERNATIVE_CHARS = 200;
export const ANCHORS_MAX = 10;
export const ANCHOR_CHARS = 200;
export const EVIDENCE_MAX = 6;
export const QUOTE_CHARS = 400;
export const QUOTE_MIN_CHARS = 12;
/** The most records one episode may keep: the first valid ones. */
export const MAX_DECISIONS_PER_EPISODE = 6;
/**
 * The rules a stored record was checked under. Raise it when validation gets stricter: an episode stored under an older
 * version is mined again on the next build (inside the episode cap), and its old records are replaced by the new result.
 * Episodes stored before there was a version count as 0.
 */
export const DECISION_RULES_VERSION = 12;

/**
 * The files a record is tied to from its episode: the episode's files, or for a group of short commits only the files of
 * the commits the record's evidence cites (none when it cites none of them).
 */
export function recordFiles(
  episode: { files: string[]; refFiles?: Record<string, string[]> },
  evidence: Array<{ ref: string }>,
): string[] {
  const byRef = episode.refFiles;
  if (!byRef) return episode.files;
  return [...new Set(evidence.flatMap((e) => byRef[e.ref] ?? []))];
}

/** An episode being mined: its id and hash, the files it touched, the files its refs touched and the rules version it was mined under. */
export interface MinedEpisode {
  id: string;
  hash: string;
  files?: string[];
  refFiles?: Record<string, string[]>;
  rules?: number;
}

/** What a later episode adds to a stored record of another episode. */
export interface DecisionMerge {
  from: string;
  evidence: Decision['evidence'];
  codeQuote: string | null;
  codeFile: string | null;
  reason: string;
  files: string[];
  /** What the merged-in record says it replaces; taken over when the record has none and the merged-in one is not tentative. */
  replaces?: { title: string; quote: string | null; ref: string | null; at: number | null; tentative: boolean } | null;
}

/** The status fields of a stored record that the status pass rewrites together. */
export interface DecisionState {
  status: DecisionStatus;
  statusNote: StatusNote | null;
  supersededBy: string | null;
  replaces: string | null;
}
