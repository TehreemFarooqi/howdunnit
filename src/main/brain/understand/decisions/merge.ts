import type { Store } from '../../index/store';
import { recordFiles, type Decision } from '../../model/decision';
import { contentWords, mostlyIn } from './words';

/** The share of a new record's statement that an existing record's evidence must support for the two to be one record. */
export const MERGE_SHARE = 2 / 3;

const citesComment = (d: Pick<Decision, 'evidence'>): boolean => d.evidence.some((e) => e.ref.startsWith('code:'));

/**
 * A choice stated in a code comment and in history is one record. A new record whose statement is supported (at least
 * two thirds of its content words, read as the support check reads) by the evidence of a stored record of another episode
 * on the same file, where exactly one of the two cites a comment, adds its evidence to that record instead of being stored.
 * Returns the records that were not merged. `episode` is the one the records came from; its own earlier records are
 * about to be replaced and are never a target.
 */
export function mergeIntoExisting(
  store: Store,
  records: Decision[],
  episode: { id: string; files: string[]; refFiles?: Record<string, string[]> },
): Decision[] {
  const kept: Decision[] = [];
  for (const d of records) {
    const rels = new Set<string>(recordFiles(episode, d.evidence).map((f) => f.replaceAll('\\', '/')));
    if (d.codeFile) rels.add(d.codeFile);
    for (const a of d.anchors) {
      const real = store.fileTable.indexedPath(a.replaceAll('\\', '/').replace(/^\.\//, ''));
      if (real !== undefined) rels.add(real);
    }
    const words = contentWords(d.statement);
    let target: Decision | undefined;
    for (const rel of rels) {
      target = store.decisions
        .decisionsForFile(rel, 200)
        .find(
          (o) =>
            o.episode !== episode.id &&
            citesComment(o) !== citesComment(d) &&
            mostlyIn(words, contentWords(o.evidence.map((e) => e.quote).join(' ')), MERGE_SHARE),
        );
      if (target) break;
    }
    if (!target) {
      kept.push(d);
      continue;
    }
    store.decisions.mergeIntoDecision(target.id, {
      from: episode.id,
      evidence: d.evidence,
      codeQuote: d.codeQuote ?? null,
      codeFile: d.codeFile ?? null,
      reason: d.reason,
      files: [...rels],
      replaces: d.replaces
        ? {
            title: d.replaces,
            quote: d.replacesQuote ?? null,
            ref: d.replacesRef ?? null,
            at: d.replacesAt ?? null,
            tentative: d.tentative === true,
          }
        : null,
    });
  }
  return kept;
}
