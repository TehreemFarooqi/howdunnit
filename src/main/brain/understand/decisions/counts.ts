/** Why records were dropped in one pass. Each dropped record is counted once, by the first rule that dropped it. Numbers only. */
export interface DropCounts {
  unknownRef: number;
  quoteNotFound: number;
  quoteTooShort: number;
  notStated: number;
  noGround: number;
  overLimit: number;
  /** A statement, or a reason that was the record's only ground, held a negation the sentences around the quotes lack (see `keepsNegation`). */
  negation: number;
}
export const emptyDrops = (): DropCounts => ({
  unknownRef: 0,
  quoteNotFound: 0,
  quoteTooShort: 0,
  notStated: 0,
  noGround: 0,
  overLimit: 0,
  negation: 0,
});
export function addDrops(into: DropCounts, from: DropCounts): void {
  for (const k of Object.keys(into) as Array<keyof DropCounts>) into[k] += from[k];
}

/** What the checks repaired or settled in one pass, for the records that were kept. Numbers only. */
export interface QualityCounts {
  /** Quotes stored as the source's words although the model's were not word for word, by the rule that found them. */
  quoteFormatting: number;
  quoteEllipsis: number;
  quoteNearExact: number;
  quoteParaphrase: number;
  /** Records kept with no reason, because no quote stated one. */
  reasonEmpty: number;
  /** Replacements the evidence establishes, and those that were mentioned but not established. */
  replacementEstablished: number;
  replacementNotEstablished: number;
  /** Records whose established older record was found by what `replaces` says, not by id or exact title. */
  replacementByContent: number;
  /** Kept records with at least one evidence quote widened to whole neighbouring sentences, and with a reason quote widened so. */
  quotesGrown: number;
  reasonQuotesGrown: number;
}
export const emptyQuality = (): QualityCounts => ({
  quoteFormatting: 0,
  quoteEllipsis: 0,
  quoteNearExact: 0,
  quoteParaphrase: 0,
  reasonEmpty: 0,
  replacementEstablished: 0,
  replacementNotEstablished: 0,
  replacementByContent: 0,
  quotesGrown: 0,
  reasonQuotesGrown: 0,
});
export function addQuality(into: QualityCounts, from: QualityCounts): void {
  for (const k of Object.keys(into) as Array<keyof QualityCounts>) into[k] += from[k];
}
