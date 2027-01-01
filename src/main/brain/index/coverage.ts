import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  MISSING_ON_DISK,
  REINCLUDE_HINT,
  canReinclude,
  missingFilesSentence,
  skipLabel,
} from '../../../shared/skip-labels';
import type { CoverageSummary } from '../../../shared/types';
import type { Coverage, ExclusionReason, RepoProblem } from '../types';
import { computerWord } from '../../../shared/platform';
import { selfAndAncestors } from './paths';
import { Store } from './store';

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** A chat that could not be parsed, counted the same way other skipped items are. The number is the only variable part. */
export function unreadableChatLine(n: number): string {
  return `Skipped ${n} ${n === 1 ? 'chat' : 'chats'} that could not be read.`;
}

/** The window sentence for an index this version does not open: what is wrong and what to do. */
export const OTHER_VERSION =
  'This project’s index was made by another version of Howdunnit. Remove the project with Remove project in its menu, then add its folder again with Connect new project.';

/** The window sentence for an index file SQLite cannot read. */
export const INDEX_DAMAGED =
  'The index of this project is damaged. Remove the project with Remove project in its menu, then add its folder again with Connect new project.';

/** Window sentences for code that could not be read: what is wrong and what to do. */
const CODE_UNREAD: Record<RepoProblem, string> = {
  'no-git':
    'The code was not read, because Git is not installed or cannot be found. Install Git, restart Howdunnit, then try again.',
  'not-trusted':
    'The code was not read: Git does not trust this folder, because it belongs to another user. Make yourself its owner, or add {folder} to Git’s safe.directory setting (git config --global --add safe.directory), then try again.',
  remote:
    'The code was not read, because the folder’s Git settings point to a folder on another computer. Change those settings, or use a copy of the project that is all on this computer, then try again.',
  'not-own':
    'The code was not read, because the folder’s Git data belongs to another folder, so Howdunnit does not read it. If a worktree or its main folder was moved, run git worktree repair in the folder that was moved, then try again. Otherwise make a plain clone of the project with git clone and connect that folder.',
  other:
    'The code was not read, because Git could not read this folder. Run git status in the folder to see what Git says, then try again.',
  'nothing-read':
    'No code or settings that Howdunnit can read were found in this folder, and documents alone are not enough. Check that it is the right folder and that .gitignore does not leave its code out, then try again.',
};

/** Window sentences for a history source that could not be read. Chosen by source id. */
const HISTORY_UNREAD: Record<string, string> = {
  cursor: 'History not updated: Cursor history could not be read.',
  'claude-code': 'History not updated: the Claude Code history folder could not be read.',
};

/**
 * Shown once, after the first sync that adds Cursor chats to a project indexed before they were read. The agreement is
 * not asked for again: it covers the project's history. The number is the only variable part.
 */
export function cursorNoticeLine(n: number, platform = 'win32'): string {
  return `History now includes ${n} Cursor ${n === 1 ? 'chat' : 'chats'} for this folder. They are handled like Claude Code sessions: secrets removed, kept on this ${computerWord(platform)}, and sent to your AI provider only for the project notes and answers.`;
}

const REASONS: Record<ExclusionReason, string> = {
  'outside-folder': 'recorded outside this folder',
  'nested-repo': 'recorded in a separate git repository inside this folder',
  'no-cwd': 'with no recorded folder',
  'excluded-by-user': 'excluded by you',
};

/** Human summary of what the index holds. States only what was found locally, never who deleted what. */
export function formatCoverage(c: Coverage): string {
  const lines = [`Indexed ${c.projectDir} in ${(c.tookMs / 1000).toFixed(1)} s`];
  const skipped = Object.entries(c.repo.skipped)
    .filter(([, n]) => n > 0)
    .map(([why, n]) => `${n} ${skipLabel(why)}`)
    .join(', ');
  lines.push(
    c.repo.problem
      ? `  Code: not updated: ${c.repo.problem}. Code indexed by earlier runs is kept.`
      : `  Code: ${plural(c.repo.files, 'file')}${skipped ? ` (skipped: ${skipped})` : ''}`,
  );
  if (!c.repo.problem) {
    const examples = Object.entries(c.repo.skippedExamples ?? {}).filter(([, e]) => e.length);
    for (const [why, e] of examples.filter(([why]) => why !== MISSING_ON_DISK))
      lines.push(
        `    Skipped as ${skipLabel(why)}: ${c.repo.skipped[why] ?? e.length} (e.g. ${e.join(', ')}${(c.repo.skipped[why] ?? 0) > e.length ? ', …' : ''})`,
      );
    if (examples.some(([why]) => canReinclude(why)))
      lines.push(
        `    ${REINCLUDE_HINT.replace(/\.$/, '')}, or pass --exclude '!glob' for a minified, build-output or dependency path.`,
      );
    const missing = c.repo.skipped[MISSING_ON_DISK] ?? 0;
    if (missing > 0) lines.push(`    Not on disk: ${missingFilesSentence(missing)}`);
  }
  const big = c.repo.problem ? [] : (c.repo.tooLarge ?? []);
  if (big.length) {
    const more = big.length > 5 ? ` (+${big.length - 5} more)` : '';
    lines.push(`    Not indexed (too large): ${big.slice(0, 5).join(', ')}${more}`);
  }
  lines.push(`  Git: ${plural(c.commits, 'commit')}`);
  const s = c.sessions;
  if (!c.historyAvailable) {
    const found = c.excludedSessions.length;
    lines.push(
      `  Claude Code and Cursor history: ${found ? `${plural(found, 'session')} found, none used.` : 'none found for this folder.'} Code questions still work; answers will not include development history.`,
      '    If the project used to live in another folder, run again with --previous "<old folder>".',
    );
  } else {
    const range = s.oldest && s.newest ? ` (${s.oldest.slice(0, 10)} to ${s.newest.slice(0, 10)})` : '';
    const kept = s.keptFromDeleted ? `, plus ${s.keptFromDeleted} no longer on disk (kept from earlier runs)` : '';
    const subs = s.subagentRuns ? `, ${plural(s.subagentRuns, 'subagent run')}` : '';
    lines.push(
      `  Claude Code and Cursor history: ${plural(s.included, 'session')}${range}${kept}${subs}, ${plural(c.memoryFiles, 'memory note')}`,
    );
    if (c.oldestCommit && s.oldest && c.oldestCommit.slice(0, 10) < s.oldest.slice(0, 10)) {
      lines.push(
        `    Git history starts ${c.oldestCommit.slice(0, 10)} but the oldest session found is from ${s.oldest.slice(0, 10)}: earlier work has no session history here.`,
      );
    }
  }
  if (c.historyProblem) lines.push(`    Not updated this time: ${c.historyProblem}.`);
  for (const p of c.sharedHistoryWith ?? []) {
    lines.push(
      `    Memory notes not used: ${p} writes to the same Claude Code folder, so its notes can't be told apart from this project's.`,
      `    If ${p} was this project's earlier folder, run again with --previous "${p}".`,
    );
  }
  if (c.excludedSessions.length) {
    const counts = new Map<ExclusionReason, number>();
    for (const e of c.excludedSessions) counts.set(e.reason, (counts.get(e.reason) ?? 0) + 1);
    const why = [...counts].map(([reason, n]) => `${n} ${REASONS[reason]}`).join(', ');
    lines.push(`  Not used: ${plural(c.excludedSessions.length, 'session')} (${why}).`);
    const nested = new Map<string, string>();
    for (const e of c.excludedSessions)
      if (e.reason === 'nested-repo') for (const p of e.outsidePaths) nested.set(p.toLowerCase(), p);
    for (const p of nested.values())
      lines.push(`    ${p} is its own git repository: add it as a separate project to use its history.`);
    for (const p of c.suggestedPreviousLocations) {
      lines.push(
        `    Looks like a previous location of this project: ${p}`,
        `    If it is, run again with --previous "${p}" to include those sessions.`,
      );
    }
  }
  if (c.malformedLines) lines.push(`  Skipped ${plural(c.malformedLines, 'unreadable line')} in session files.`);
  if (c.unreadableChats) lines.push(`  ${unreadableChatLine(c.unreadableChats)}`);
  if (c.cursorNotice) lines.push(`  ${cursorNoticeLine(c.cursorNotice, process.platform)}`);
  const unknown = Object.entries(c.unknownRecordTypes);
  if (unknown.length)
    lines.push(`  Ignored unrecognised record types: ${unknown.map(([t, n]) => `${t} ×${n}`).join(', ')}`);
  return lines.join('\n');
}

/** The sentence for code that could not be read, with the folder Git wants to be told to trust: the repository's top. */
function codeUnreadLine(reason: RepoProblem, projectDir: string): string {
  const line = CODE_UNREAD[reason];
  if (reason !== 'not-trusted') return line;
  const top = selfAndAncestors(projectDir).find((dir) => existsSync(join(dir, '.git')));
  return line.replace('{folder}', () => top ?? projectDir);
}

const day = (iso: string | undefined): string | undefined => iso?.slice(0, 10);

/** The numbers and dates of a sync result, with no paths, for a window to show. */
export function coverageSummary(c: Coverage): CoverageSummary {
  // Fixed wording only: the upstream text (git stderr, folder paths) stays in the local CLI output.
  const missing = c.repo.problem ? 0 : (c.repo.skipped[MISSING_ON_DISK] ?? 0);
  // A folder that was read and holds nothing carries a reason and no problem of git's.
  const reason = c.repo.problemReason ?? (c.repo.problem ? 'other' : undefined);
  const codeProblem = reason && codeUnreadLine(reason, c.projectDir);
  const problems = [
    codeProblem,
    missing > 0 && missingFilesSentence(missing),
    c.historyProblem && (HISTORY_UNREAD[c.historyProblemSource ?? 'claude-code'] ?? HISTORY_UNREAD['claude-code']),
    (c.unreadableChats ?? 0) > 0 ? unreadableChatLine(c.unreadableChats ?? 0) : undefined,
  ].filter((p): p is string => typeof p === 'string');
  return {
    codeFiles: c.repo.files,
    skipped: Object.entries(c.repo.skipped)
      .filter(([, n]) => n > 0)
      .map(([reason, count]) => {
        const examples = c.repo.skippedExamples?.[reason];
        return examples?.length ? { reason, count, examples } : { reason, count };
      }),
    tooLarge: c.repo.tooLarge?.length ?? 0,
    filesNotOnDisk: missing,
    commits: c.commits,
    sessions: c.sessions.included,
    sessionsKeptFromDeleted: c.sessions.keptFromDeleted,
    subagentRuns: c.sessions.subagentRuns,
    memoryNotes: c.memoryFiles,
    oldestSession: day(c.sessions.oldest),
    newestSession: day(c.sessions.newest),
    historyAvailable: c.historyAvailable,
    sessionsNotUsed: c.excludedSessions.length,
    unreadableChats: c.unreadableChats ?? 0,
    ...(c.cursorNotice ? { notices: [cursorNoticeLine(c.cursorNotice, process.platform)] } : {}),
    problems,
    ...(codeProblem ? { codeProblem } : {}),
    ...(reason === 'nothing-read' ? { nothingRead: true as const } : {}),
    tookMs: c.tookMs,
  };
}

/** The sentence when the last read found nothing to write a guide from, or null: nothing is then sent to a provider. */
export function nothingToRead(store: Store): string | null {
  const raw = store.meta.get('coverage');
  if (!raw) return null;
  const { repo } = JSON.parse(raw) as Coverage;
  return repo.problemReason === 'nothing-read' ? CODE_UNREAD['nothing-read'] : null;
}

export const CURSOR_NOTICE_KEY = 'cursor-notice';

/**
 * Marks a pending Cursor notice as delivered so the next sync drops it while keeping it visible until then.
 * Returns true when the notice is settled (no longer pending).
 */
export function markCursorNoticeDelivered(store: Store): boolean {
  if (store.meta.get(CURSOR_NOTICE_KEY) === 'pending') store.meta.set(CURSOR_NOTICE_KEY, 'delivered');
  return true;
}

/**
 * Best-effort mark of a pending Cursor notice outside the read path, on the main thread: it never waits for a write
 * lock. Write errors (a lock held by an index job) are ignored and leave the notice pending for the next list, so a
 * failed mark never hides a project's stored summary. Returns true when the notice is settled, false when not.
 */
export function markCursorNoticeDeliveredAtPath(dbPath: string): boolean {
  if (!existsSync(dbPath)) return false;
  let store: Store | undefined;
  try {
    store = new Store(dbPath, { waitForLockMs: 0 });
    return markCursorNoticeDelivered(store);
  } catch {
    // Keep pending; a future delivery after the lock clears will mark it.
    return false;
  } finally {
    try {
      store?.close();
    } catch {
      // Ignore close failure.
    }
  }
}

/**
 * The summary of the last sync stored in an index file. Null when the file is missing, was never synced, or cannot be
 * read (locked, corrupt): one bad index must not break listing the other projects.
 */
export function storedCoverageSummary(dbPath: string): CoverageSummary | null {
  if (!existsSync(dbPath)) return null;
  let store: Store | undefined;
  try {
    store = new Store(dbPath);
    const raw = store.meta.get('coverage');
    if (!raw) return null;
    return {
      ...coverageSummary(JSON.parse(raw) as Coverage),
      codeRoleFiles: store.fileTable.countFilesWithRole('code'),
    };
  } catch {
    return null;
  } finally {
    try {
      store?.close();
    } catch {
      // Nothing useful to do with a failed close.
    }
  }
}

/** One line on how symbols were found, so a parser that failed to load shows on the first index instead of silently degrading every file. */
export function formatExtraction(counts: Record<string, number>, failedGrammars: string[]): string {
  const names: Record<string, string> = {
    'tree-sitter': 'tree-sitter',
    regex: 'line patterns',
    keys: 'config keys',
    none: 'no symbols',
  };
  const parts = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([m, n]) => `${n} by ${names[m] ?? m}`);
  const failed = failedGrammars.length
    ? ` Parser could not load: ${failedGrammars.join(', ')} (those files use line patterns).`
    : '';
  return `Symbols: ${parts.join(', ') || 'none'}.${failed}`;
}
