import { GIT_LIST_MAX_BUFFER, runGit, SAFE_GIT, type GitRunner } from './git';

const NUL = '\0'; // `git check-attr -z` separates its fields with NUL

/** Runs `git check-attr` in a folder with the given stdin and resolves with its stdout. Rejects when git fails. */
export type AttrRunner = (root: string, stdin: string) => Promise<string>;

/** `git check-attr` through a git runner. The output is one record per path, so the cap is four list buffers; the buffer also holds stderr, so it is never unbounded. */
export const attrRunnerOver =
  (git: GitRunner): AttrRunner =>
  async (root, stdin) =>
    (
      await git(
        'git',
        [...SAFE_GIT, '-C', root, 'check-attr', '-z', '--stdin', 'linguist-generated', 'linguist-vendored'],
        { maxBuffer: 4 * GIT_LIST_MAX_BUFFER, input: stdin },
      )
    ).stdout;

export interface LinguistMarks {
  /** Paths with linguist-generated or linguist-vendored set. */
  marks: Map<string, 'generated' | 'vendored'>;
  /** Paths where either attribute is explicitly unset (`-linguist-vendored`): they skip the path rules, as on GitHub. */
  reincluded: Set<string>;
}

/** Reads linguist-generated and linguist-vendored for every path with one `git check-attr -z --stdin` call. */
export async function linguistMarks(
  root: string,
  rels: string[],
  runner: AttrRunner = attrRunnerOver(runGit),
): Promise<LinguistMarks> {
  const result: LinguistMarks = { marks: new Map(), reincluded: new Set() };
  if (rels.length === 0) return result;
  let stdout: string;
  try {
    stdout = await runner(root, rels.map((r) => `${r}${NUL}`).join(''));
  } catch {
    return result; // not a git repo, or git is missing
  }
  const parts = stdout.split(NUL);
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const [path, attr, value] = [parts[i], parts[i + 1], parts[i + 2]];
    if (attr !== 'linguist-generated' && attr !== 'linguist-vendored') continue;
    if (value === 'unset' || value === 'false') result.reincluded.add(path);
    else if (value !== 'set' && value !== 'true')
      continue; // unspecified
    else if (attr === 'linguist-generated') result.marks.set(path, 'generated');
    else if (!result.marks.has(path)) result.marks.set(path, 'vendored');
  }
  return result;
}
