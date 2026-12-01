const SEED_NAMES =
  /^(dockerfile[\w.-]*|docker-compose[\w.-]*\.ya?ml|compose[\w.-]*\.ya?ml|makefile|procfile|package\.json|pyproject\.toml|setup\.py|requirements\.txt|go\.mod|cargo\.toml|pom\.xml|build\.gradle(\.kts)?|gemfile|composer\.json|manage\.py|__main__\.py|(main|index|app|server|cli)\.(ts|tsx|js|mjs|cjs|py|go|rs|rb|java|cs))$/i;

/** Files that seed the system page: containers, CI, infrastructure, manifests, entry scripts. */
export function isSeedClass(rel: string): boolean {
  const norm = rel.replace(/\\/g, '/');
  if (/(^|\/)\.github\/workflows\/[^/]+$/i.test(norm) || /\.tf$/i.test(norm)) return true;
  return SEED_NAMES.test(norm.slice(norm.lastIndexOf('/') + 1));
}
