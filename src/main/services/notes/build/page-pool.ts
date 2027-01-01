/**
 * Topic pages written side by side: the default, and the most a caller may ask for. A rate limit or an overload halves it until answered calls bring it back.
 * Four: two builds ran at four without the provider slowing them, and a project of 1,702 files was ready in 11.7 minutes
 * where two at a time would have taken about 17 (docs/experiments.md).
 */
export const PAGE_CONCURRENCY = 4;
const MAX_PAGE_CONCURRENCY = 4;
/** A number from 1 to MAX_PAGE_CONCURRENCY; anything that is not a finite number gives the default. */
export const clampConcurrency = (n: unknown): number =>
  typeof n === 'number' && Number.isFinite(n)
    ? Math.min(MAX_PAGE_CONCURRENCY, Math.max(1, Math.floor(n)))
    : PAGE_CONCURRENCY;
