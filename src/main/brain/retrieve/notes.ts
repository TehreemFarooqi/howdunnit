import type { Store } from '../index/store';
import type { Decision } from '../understand/decisions';
import type { NoteNode } from '../model/note';
import type { DocKind, SearchHit } from '../types';
import { MAX_HITS } from './evidence';
import { historySupplement, retrieve } from './retrieve';
import { selectKnowledge, type Coverage, type CoverageReason } from './select';

export { NOTES_BUDGET_CHARS, SYSTEM_PAGE_MAX_CHARS } from './select';

/** A note counts as a match when its relevance (the negated BM25 score) is at least this. Used by the meeting tracker and conversation search, not by the answer lookup. */
export const NOTE_MATCH_FLOOR = 0;

export interface NoteLookupOptions {
  kinds?: ReadonlySet<DocKind>;
  /**
   * Topic ids the current work touches. They give those topics (and their neighbours) a head start when pages are chosen
   * for large notes. They never reorder the notes: notes that fit the budget are sent whole, in id order, whatever the
   * working context, so the notes block stays byte-identical across questions.
   */
  workingContext?: readonly string[];
  /** Page ids ranked by meaning for this question, best first. Passed to the selection. */
  semantic?: readonly string[];
  /** The sections of the notes ranked by meaning for this question (from `semanticSections`), best first. Passed to the selection. */
  semanticSections?: readonly string[];
  /** Hits asked of the lookup. */
  k?: number;
}

export interface NoteLookup {
  /** The `system` note, or null when it is missing or failed. Always first. */
  system: NoteNode | null;
  /** The pages sent, ordered by id: every usable page when the notes fit the budget, else the whole pages (each ranked on its own) chosen for the question. */
  features: NoteNode[];
  /** True when the pages were chosen for this question. The cache marker then sits after the system page, not after the last page. */
  perQuestion: boolean;
  /** The chosen topics, best first, at most 5. */
  topicIds: string[];
  /** For a why question, the decision records to read first (at most 8). */
  decisions: Decision[];
  coverage: Coverage;
  reasons: CoverageReason[];
  /** A section of the system page matches the question (see `Selection.systemMatch`). */
  systemMatch: boolean;
  /**
   * The history evidence: for a why question the selection's decisions first, then the lookup of the kinds the caller allows.
   */
  hits: SearchHit[];
  /** History for a question that is not a "why" question (see `historySupplement`); packed apart from `hits`, in its own budget. Empty for a why question. */
  supplement: SearchHit[];
  /** True when the notes are empty: no system page and no page. Coverage then says nothing. */
  noNotes: boolean;
}

/** A decision record from the selection as a hit, from its rendered document; null when the index holds no document for it. */
function decisionHit(store: Store, id: string): SearchHit | null {
  const doc = store.docs.docsByLocator('decisions', id)[0];
  return doc ? { ...doc, id: 0, score: 0 } : null;
}

/**
 * Deterministic lookup, no model. The page choice is `selectKnowledge`; the history lookup runs for every question.
 */
export function lookupNotes(store: Store, question: string, o: NoteLookupOptions = {}): NoteLookup {
  const sel = selectKnowledge(store, question, {
    activeTopics: o.workingContext,
    ...(o.semantic ? { semantic: o.semantic } : {}),
    ...(o.semanticSections ? { semanticSections: o.semanticSections } : {}),
  });
  const noNotes = sel.system === null && sel.pages.length === 0;
  const k = o.k ?? MAX_HITS;
  const found = retrieve(store, question, k, { kinds: o.kinds });
  const lead = (!o.kinds || o.kinds.has('decision') ? sel.decisions : [])
    .map((d) => decisionHit(store, d.id))
    .filter((h): h is SearchHit => h !== null);
  const seen = new Set(lead.map((h) => h.locator));
  const hits = [...lead, ...found.filter((h) => h.kind !== 'decision' || !seen.has(h.locator))];
  return {
    system: sel.system,
    features: sel.pages,
    perQuestion: sel.perQuestion,
    topicIds: sel.topicIds,
    decisions: sel.decisions,
    coverage: sel.coverage,
    reasons: sel.reasons,
    systemMatch: sel.systemMatch,
    hits,
    supplement: historySupplement(store, question, o.kinds),
    noNotes,
  };
}
