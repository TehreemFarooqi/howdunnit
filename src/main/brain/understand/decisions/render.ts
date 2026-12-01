import { OFF_BRANCH_NOTE } from '../../index/commit-branch';
import type { Decision } from '../../model/decision';

export const day = (ts: number): string => new Date(ts).toISOString().slice(0, 10);
/** The day a record was decided, or `no date` for one mined from a comment of a file with no commit in the index (`decidedAt` 0). */
export const decidedDay = (ts: number): string => (ts > 0 ? day(ts) : 'no date');

/** The line a record without a quoted reason shows; the page writer and the answer prompt receive it as it is. */
export const NO_REASON = 'Reason: not recorded in the sources.';
export const CODE_GONE_NOTE = 'The code this refers to is no longer in this folder.';
export const COMMENT_UNVERIFIED_NOTE = 'Stated in a comment; the code was not confirmed to do this.';
export const NOT_FOUND_NOTE = 'What it names was not found in the code in this folder.';

/** The one fixed sentence that says why a record's status is not `implemented`, or undefined when there is nothing to add. */
export function statusNoteSentence(d: Pick<Decision, 'statusNote'>, offBranch?: string): string | undefined {
  if (d.statusNote === 'off-branch' && offBranch !== undefined) return `On branch ${offBranch}, ${OFF_BRANCH_NOTE}.`;
  if (d.statusNote === 'code-gone') return CODE_GONE_NOTE;
  if (d.statusNote === 'comment-unverified') return COMMENT_UNVERIFIED_NOTE;
  if (d.statusNote === 'not-found') return NOT_FOUND_NOTE;
  return undefined;
}

/** The record as one searchable document. `label` names a source ref, or a `decision:<id>` ref, and returns null for one that is gone. */
export function renderDecision(d: Decision, label: (ref: string) => string | null, offBranch?: string): string {
  const lines = [`Decision (${d.status}, ${decidedDay(d.decidedAt)}): ${d.title}`, d.statement];
  if (offBranch !== undefined) lines.push(`On branch ${offBranch}, ${OFF_BRANCH_NOTE}.`);
  if (d.statusNote === 'code-gone') lines.push(CODE_GONE_NOTE);
  if (d.statusNote === 'comment-unverified') lines.push(COMMENT_UNVERIFIED_NOTE);
  if (d.statusNote === 'not-found') lines.push(NOT_FOUND_NOTE);
  lines.push(d.reason ? `Reason: ${d.reason}` : NO_REASON);
  if (d.alternatives.length > 0) lines.push(`Rejected: ${d.alternatives.join('; ')}`);
  if (d.supersededBy) {
    const by = label(`decision:${d.supersededBy}`);
    if (by) lines.push(`Replaced by: ${by}`);
  }
  const sources = [...new Set(d.evidence.map((e) => label(e.ref)).filter((l): l is string => l !== null))];
  if (sources.length > 0) lines.push(`Sources: ${sources.join('; ')}`);
  return lines.join('\n');
}
