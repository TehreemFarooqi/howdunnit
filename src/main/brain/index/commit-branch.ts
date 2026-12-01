/** What a commit document's first line says when the commit is not on the checked-out branch. */
export const OFF_BRANCH_NOTE = 'not in the code in this folder';

/** Branch names are untrusted text: only plain names are used, and never one that could be read as an option or a range. */
export const MAX_BRANCH_CHARS = 200;
const BRANCH_NAME = new RegExp(`^[\\w./-]{1,${MAX_BRANCH_CHARS}}$`);
export const validBranchName = (name: string): boolean =>
  BRANCH_NAME.test(name) && !name.startsWith('-') && !name.includes('..');

/** The words before a branch name in a commit head line. */
export const ON_BRANCH = ', on branch ';
/** The SQL pattern that pre-filters commit documents not on the checked-out branch; `offBranchOf` decides. */
export const OFF_BRANCH_LIKE = `%${ON_BRANCH}%`;

/** The first line of a commit document: today's form for a commit on the checked-out branch, the labelled form for any other. */
export function commitHeadLine(sha: string, date: string, subject: string, branch?: string): string {
  const where = branch === undefined ? '' : `${ON_BRANCH}${branch}, ${OFF_BRANCH_NOTE}`;
  return `Commit ${sha.slice(0, 7)} (${date.slice(0, 10)}${where}): ${subject}`;
}

const OFF_BRANCH_HEAD = new RegExp(`^Commit \\w+ \\([^,)]*, on branch ([\\w./-]+), ${OFF_BRANCH_NOTE}\\)`);

/** The local branch a commit document's first line names, or undefined for a commit on the checked-out branch. */
export const offBranchOf = (headLine: string): string | undefined => OFF_BRANCH_HEAD.exec(headLine)?.[1];

export interface CommitHead {
  sha: string;
  inner: string;
  subject: string;
  date?: string;
  branch?: string;
}

/**
 * The parts of a commit document's head line as `commitHeadLine` writes it. `head` must be one line; the caller decides where a
 * line ends. `date` is set when the parenthesis starts with a day; `branch` when it names another branch.
 */
export function parseCommitHead(head: string): CommitHead | undefined {
  const m = /^Commit (\w+) \(([^)]*)\): (.*)$/.exec(head);
  if (!m) return undefined;
  const date = /^\d{4}-\d\d-\d\d/.exec(m[2])?.[0];
  const branch = offBranchOf(head);
  return { sha: m[1], inner: m[2], subject: m[3], ...(date ? { date } : {}), ...(branch ? { branch } : {}) };
}
