import { isInside, leafName, pathKey, rebaseProfile, selfAndAncestors } from './paths';
import type { ExclusionReason } from '../types';

export interface Classification {
  included: boolean;
  reason?: ExclusionReason;
  outsidePaths: string[];
}

/**
 * A session belongs to the project only if every working folder it recorded is the project, a subfolder,
 * a registered worktree or a previous location the user confirmed. Anything uncertain is excluded, not guessed.
 * A subfolder that is its own git repository (`isRepo`) holds a separate project's history: excluded too.
 * `own` are the roots whose history folder holds the session: there, a recorded folder that is the same path under
 * another Windows profile name (`C:\Users\<other>\...`, identical remainder) counts as that root. Nothing else is relaxed.
 */
export function classifySession(
  rawCwds: string[],
  roots: string[],
  isRepo: (dir: string) => boolean = () => false,
  own: string[] = [],
): Classification {
  if (rawCwds.length === 0) return { included: false, reason: 'no-cwd', outsidePaths: [] };
  const cwds = rawCwds.map((c) =>
    roots.some((r) => isInside(c, r)) ? c : (own.map((r) => rebaseProfile(c, r)).find((x) => x !== undefined) ?? c),
  );
  const outside = new Map<string, string>();
  for (const c of cwds) if (!roots.some((r) => isInside(c, r))) outside.set(pathKey(c), c);
  if (outside.size) return { included: false, reason: 'outside-folder', outsidePaths: [...outside.values()] };
  const nested = new Map<string, string>();
  for (const c of cwds) {
    // Only folders below the closest root count: a worktree inside the project is a root, not a nested repo.
    const root = roots.filter((r) => isInside(c, r)).sort((a, b) => pathKey(b).length - pathKey(a).length)[0];
    const repo = selfAndAncestors(c)
      .filter((d) => pathKey(d) !== pathKey(root) && isInside(d, root) && isRepo(d))
      .pop(); // the outermost one: the folder to add as its own project
    if (repo) nested.set(pathKey(repo), repo);
  }
  return nested.size
    ? { included: false, reason: 'nested-repo', outsidePaths: [...nested.values()] }
    : { included: true, outsidePaths: [] };
}

/** Outside folders (or their ancestors) carrying the project's folder name: shown to the user as possible previous locations, never used automatically. */
export function previousLocationCandidates(outsidePaths: string[], projectDir: string): string[] {
  const name = leafName(projectDir);
  const found = new Map<string, string>();
  for (const p of outsidePaths) {
    const hit = selfAndAncestors(p).find((a) => leafName(a) === name);
    if (hit) found.set(pathKey(hit), hit);
  }
  return [...found.values()];
}
