/** The skip reason for a file git lists as tracked that is not in the folder. Why it is not there (a partial or sparse clone, a deletion not yet committed) is not known, so nothing is said about it. */
export const MISSING_ON_DISK = 'missing-on-disk';

/** How a skip reason reads in the coverage text. The internal key stays the same. */
export const skipLabel = (reason: string): string =>
  reason === 'documentation' ? 'documentation (not used)' : reason === MISSING_ON_DISK ? 'not on disk' : reason;

/** How to bring a skipped file back. Documentation and secrets cannot be re-included, and neither can a file that is not on disk. */
export const REINCLUDE_HINT =
  'To include a skipped file, mark it -linguist-vendored or -linguist-generated in .gitattributes.';

/** Whether a skip reason has files that a mark in .gitattributes could bring back, so its examples come with the hint. */
export const canReinclude = (reason: string): boolean => reason !== MISSING_ON_DISK;

/** The sentence for `n` files git tracks that are not in the folder: only what is known, with no reason. */
export const missingFilesSentence = (n: number): string =>
  n === 1
    ? '1 file that git tracks is not in the folder, so it was not read.'
    : `${n} files that git tracks are not in the folder, so they were not read.`;
