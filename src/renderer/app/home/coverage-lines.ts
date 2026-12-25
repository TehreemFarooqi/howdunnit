import { MISSING_ON_DISK, REINCLUDE_HINT, canReinclude, skipLabel } from '../../../shared/skip-labels';
import type { CoverageSummary } from '../../../shared/types';
import { plural } from '../../common/format';

/** One line per skip reason that has example paths, then how to re-include where that applies. Reasons without examples (secrets) show only in the count. */
export function skipExampleLines(skipped: CoverageSummary['skipped']): string[] {
  const lines = skipped.flatMap(({ reason, count, examples }) =>
    examples && examples.length > 0 && reason !== MISSING_ON_DISK
      ? [
          `Skipped as ${skipLabel(reason)}: ${count} (e.g. ${examples.join(', ')}${count > examples.length ? ', …' : ''})`,
        ]
      : [],
  );
  const hint = skipped.some((x) => (x.examples?.length ?? 0) > 0 && canReinclude(x.reason));
  return hint ? [...lines, REINCLUDE_HINT] : lines;
}

/** What the index found, one line each, for the What was read list on a project card. Numbers and dates only. */
export function summaryLines(s: CoverageSummary): string[] {
  const skipped = s.skipped.map((x) => `${x.count} ${skipLabel(x.reason)}`).join(', ');
  const lines = [`Code: ${plural(s.codeFiles, 'file')}${skipped ? ` (skipped: ${skipped})` : ''}`];
  lines.push(...skipExampleLines(s.skipped));
  if (s.tooLarge > 0) lines.push(`Not indexed (too large): ${plural(s.tooLarge, 'file')}`);
  lines.push(`Git: ${plural(s.commits, 'commit')}`);
  if (!s.historyAvailable) {
    lines.push(
      'Claude Code and Cursor history: none found for this folder. Code questions still work; answers will not include development history.',
    );
  } else {
    const range = s.oldestSession && s.newestSession ? ` (${s.oldestSession} to ${s.newestSession})` : '';
    const kept = s.sessionsKeptFromDeleted
      ? `, plus ${s.sessionsKeptFromDeleted} no longer on disk (kept from earlier runs)`
      : '';
    const subs = s.subagentRuns ? `, ${plural(s.subagentRuns, 'subagent run')}` : '';
    lines.push(
      `Claude Code and Cursor history: ${plural(s.sessions, 'session')}${range}${kept}${subs}, ${plural(s.memoryNotes, 'memory note')}`,
    );
  }
  if (s.sessionsNotUsed > 0)
    lines.push(`Not used: ${plural(s.sessionsNotUsed, 'session')} (recorded outside this folder, or excluded)`);
  lines.push(...(s.notices ?? []));
  lines.push(...s.problems);
  return lines;
}
