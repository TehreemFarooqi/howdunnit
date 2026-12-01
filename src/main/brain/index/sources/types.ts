import type { NewDoc } from '../../types';
import type { Exchange, ExchangeDrops } from './exchanges';

export interface SessionFile {
  path: string;
  sessionId: string;
  /** Parent session id when this file is a subagent run. */
  subagentOf?: string;
  /** True when the file sits in the history folder named exactly after one of the roots. */
  inProjectDir: boolean;
  /** Name of the history folder the file sits in (set by discover). */
  folderName?: string;
  size: number;
  mtimeMs: number;
}

export interface DiscoverResult {
  files: SessionFile[];
  /** Folders that exist but could not be listed now. Sessions stored from them are neither deleted nor changed. */
  unreadable: string[];
}

export interface ParsedSession {
  sessionId: string;
  docs: NewDoc[];
  /** Every working folder the file records, original spelling, once each. */
  cwds: string[];
  firstTs?: number;
  lastTs?: number;
  title?: string;
  unknownTypes: Record<string, number>;
  malformedLines: number;
  /** Typed prompts with their visible replies; empty for a subagent file. */
  exchanges: Exchange[];
  /** Records and exchanges left out of the exchanges, by rule. Absent for a subagent file. */
  exchangeDrops?: ExchangeDrops;
}

/** One coding agent's history. v0.1 ships the Claude Code source only. */
export interface HistorySource {
  readonly id: string;
  /** Candidate session files for these folders, and the folders that could not be read. Reads folder listings only. */
  discover(roots: string[]): Promise<DiscoverResult>;
  /** `roots`: the project's folders. Tool calls on anything outside them keep only their name and description. */
  parse(file: SessionFile, roots: string[], opts?: { sharedNames?: string[] }): Promise<ParsedSession>;
  /** Folders of agent-written notes that belong to these folders. */
  memoryDirs(roots: string[]): Promise<string[]>;
  /** Why this agent's history cannot be read now (its folder missing or unreadable); undefined when it can. A problem leaves the stored history as it is. */
  readProblem(): Promise<string | undefined>;
  /** Whether a stored session file came from this source. */
  owns(path: string): boolean;
  /** A stored document of a session the agent has deleted, cut to what the rules allow now; undefined drops it. */
  restrictStored(doc: NewDoc, cwd: string, roots: string[], scope: { sharedNames?: string[] }): NewDoc | undefined;
}
