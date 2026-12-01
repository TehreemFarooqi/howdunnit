// Onboarding priority: which files to card first when a project is connected (progressive indexing). Uses only free
// signals available at once: import-link PageRank (scaled by file count so 1.0 is an average file), entry-point and
// configuration file names, top-level docs, and a penalty for tests.

export const ENTRY =
  /(^|\/)(main|app|cli|server|index|__main__|manage|urls|routes?|router|wsgi|asgi|program|startup|bootstrap|entrypoint)\.[a-z]+$/i;
export const CONFIG =
  /(^|\/)(settings|config|configuration|options|env)[\w.-]*\.(py|ts|js|json|ya?ml|toml|ini|go|rb|cs)$|(^|\/)(package\.json|pyproject\.toml|go\.mod|Cargo\.toml|Dockerfile|docker-compose[\w.-]*\.ya?ml|\.env\.example)$/i;
export const TOPDOC = /^(README|CLAUDE|AGENTS|ARCHITECTURE|CONTRIBUTING|RUNBOOK)[\w.-]*\.md$|^docs\/[^/]+\.md$/i;
export const TEST =
  /(^|\/)(tests?|__tests__|spec|fixtures?)\/|\.(test|spec)\.[a-z]+$|_test\.(py|go)$|(^|\/)test_[^/]+\.py$/i;

export type Links = Map<string, { uses: string[]; usedBy: string[] }>;

export function pagerank(files: string[], link: Links): Map<string, number> {
  const n = files.length;
  if (n === 0) return new Map();
  let pr = new Map(files.map((f) => [f, 1 / n]));
  for (let it = 0; it < 30; it++) {
    const next = new Map(files.map((f) => [f, 0.15 / n]));
    for (const f of files) {
      const out = (link.get(f)?.uses ?? []).filter((g) => next.has(g));
      if (!out.length) continue;
      for (const g of out) next.set(g, (next.get(g) ?? 0) + (0.85 * (pr.get(f) ?? 0)) / out.length);
    }
    pr = next;
  }
  return pr;
}

/** The onboarding priority of every file: import PageRank scaled so 1.0 is an average file, plus name-based bonuses. */
export function priorityScores(files: string[], link: Links): Map<string, number> {
  const pr = pagerank(files, link);
  return new Map(
    files.map((f) => [
      f,
      (pr.get(f) ?? 0) * files.length +
        (ENTRY.test(f) ? 3 : 0) +
        (CONFIG.test(f) ? 3 : 0) +
        (TOPDOC.test(f) ? 4 : 0) -
        (TEST.test(f) ? 2 : 0),
    ]),
  );
}

/** Files from most to least worth carding first. Ties keep path order, so the result is deterministic. */
export function priorityOrder(files: string[], link: Links): string[] {
  const s = priorityScores(files, link);
  return [...files].sort((a, b) => (s.get(b) as number) - (s.get(a) as number) || (a < b ? -1 : a > b ? 1 : 0));
}
