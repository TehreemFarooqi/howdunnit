// Shared shapes for the project index ("brain"). Electron-free: runs in the
// main process, in Vitest and in the CLI.

export type DocKind = 'message' | 'action' | 'summary' | 'title' | 'memory' | 'code' | 'doc' | 'commit' | 'decision';

/** The kinds that make up a Claude Code session (not memory notes, not commits). */
export const SESSION_KINDS: readonly DocKind[] = ['message', 'action', 'summary', 'title'];

/** One searchable piece of evidence. */
export interface NewDoc {
  kind: DocKind;
  /** Absolute file path the text came from, or 'git' for commits. */
  source: string;
  /** Where inside the source: "L12-71", "<sessionId>#<recordUuid>", or a commit SHA. */
  locator: string;
  /** Epoch ms: when it was said or done (file mtime for repo files). */
  ts: number;
  text: string;
}

export interface SearchHit extends NewDoc {
  id: number;
  score: number;
}

export type ExclusionReason = 'outside-folder' | 'nested-repo' | 'no-cwd' | 'excluded-by-user';

export interface ExcludedSession {
  file: string;
  sessionId: string;
  reason: ExclusionReason;
  /** Recorded working folders that are not this project, a worktree or a confirmed previous location. */
  outsidePaths: string[];
}

/** Why the files of a git repository could not be listed. */
export type RepoProblem = 'no-git' | 'not-trusted' | 'remote' | 'not-own' | 'other' | 'nothing-read';

/** What the index knows about a project, reported after every sync. */
export interface Coverage {
  projectDir: string;
  sessions: {
    included: number;
    /** Sessions Claude Code has since deleted whose indexed snippets were kept. */
    keptFromDeleted: number;
    subagentRuns: number;
    oldest?: string;
    newest?: string;
  };
  excludedSessions: ExcludedSession[];
  /** Folders that look like where this project used to live. Never used until the user confirms them. */
  suggestedPreviousLocations: string[];
  memoryFiles: number;
  /**
   * `problem` is set when the code could not be listed this time (e.g. git could not read the repo).
   * `skippedExamples` holds up to three relative paths per skip reason (none for secret-path and secret-file), sorted.
   * `tooLarge` names the files left out for size: the index must not imply it read the whole repository.
   */
  repo: {
    files: number;
    skipped: Record<string, number>;
    skippedExamples?: Record<string, string[]>;
    tooLarge?: string[];
    problem?: string;
    /** Why, as a code: what a window says is chosen by this. */
    problemReason?: RepoProblem;
  };
  /** Commits on the checked-out branch (up to 500 back, shared with the other branches). */
  commits: number;
  /** Further commits only other local branches hold: read, labelled with their branch, but not in the code in this folder. */
  commitsOtherBranches?: number;
  /** Date of the oldest commit read (up to 500 back): history older than the oldest session has no session evidence. */
  oldestCommit?: string;
  unknownRecordTypes: Record<string, number>;
  /**
   * Per session, how many records or exchanges were left out of its exchanges, by rule (counts only; sessions that left
   * nothing out are not listed): injected blocks, records not typed by a person, expanded command prompts, one-shot automated sessions.
   */
  exchangeDrops?: Array<{
    sessionId: string;
    injected: number;
    nonHuman: number;
    expansion: number;
    automated: number;
  }>;
  malformedLines: number;
  /** Chats whose parse threw this sync. Their stored documents stay. The count is shown; the path is not. */
  unreadableChats?: number;
  /** Set once, on the sync that first includes Cursor chats in an index made before they were read: how many. */
  cursorNotice?: number;
  /** False when no Claude Code or Cursor sessions or memory were found: answers must rely on code only. */
  historyAvailable: boolean;
  /** Set when a history source could not be read this time; the index keeps what earlier runs found. */
  historyProblem?: string;
  /** Source id the problem belongs to (`cursor`, `claude-code`). The window sentence is chosen from this, not from the text. */
  historyProblemSource?: string;
  /** Other folders that write to this project's Claude Code history folder; its memory notes are then left out. */
  sharedHistoryWith?: string[];
  tookMs: number;
}
