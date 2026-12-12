import type { LlmRequest } from '../../../shared/types';
import { parseCommitHead } from '../index/commit-branch';
import type { Store } from '../index/store';
import {
  ANSWER_KINDS,
  MAX_DECISION_SOURCES,
  MAX_HITS,
  buildEvidence,
  type DecisionInfo,
  type Evidence,
} from '../retrieve/evidence';
import { SESSION_KINDS, type SearchHit } from '../types';
import { lookupNotes } from '../retrieve/notes';
import { selectKnowledge, type Coverage } from '../retrieve/select';
import { historySupplement, retrieve } from '../retrieve/retrieve';
import { commentHoldsQuote, parseCodeRef, scanOptionsOf } from '../understand/code-comments';
import { decidedDay } from '../understand/decisions';
import type { HistoryLink } from '../model/note';
import { buildAnswerRequest, cleanTitle } from './prompt';

const LABEL_CHARS = 100;
/** The most characters of a record's commented lines shown as a code block. */
const CODE_REF_CHARS = 2_000;
const day = (ts: number): string => new Date(ts).toISOString().slice(0, 10);
const oneLine = (s: string): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > LABEL_CHARS ? `${t.slice(0, LABEL_CHARS - 3)}...` : t;
};

/** The label and date of a note's history link, read from the index; null when the index no longer holds it. */
export function historyLabeller(store: Store): (link: HistoryLink) => { label: string; date: string } | null {
  return (link) => {
    if (link.type === 'decision') {
      const d = store.decisions.get(link.id);
      return d ? { label: oneLine(d.title), date: decidedDay(d.decidedAt) } : null;
    }
    if (link.type === 'commit') {
      const first = store.docs.docsByLocator('git', link.sha)[0];
      if (!first) return null;
      // The label reads the head up to any line break, as it always has.
      const h = parseCommitHead(first.text.split(/[\n\r\u2028\u2029]/, 1)[0]);
      const onBranch = h !== undefined && h.branch === undefined && /^[0-9a-f]+$/.test(h.sha) && h.inner === h.date;
      const date = onBranch ? h.date : undefined;
      return { label: oneLine(onBranch ? `${h.sha} ${h.subject}` : link.sha.slice(0, 7)), date: date ?? day(first.ts) };
    }
    if (link.type === 'memory') {
      const source = store.docs.sourceOfLocator(link.locator, ['memory']);
      const first = source === undefined ? undefined : store.docs.docsByLocator(source, link.locator)[0];
      return first ? { label: oneLine(`Memory note ${link.locator}`), date: day(first.ts) } : null;
    }
    const source = store.docs.sourceOfLocator(link.locator, [...SESSION_KINDS]);
    const first = source === undefined ? undefined : store.docs.docsByLocator(source, link.locator)[0];
    const fallback = source?.includes('state.vscdb') ? 'Cursor session' : 'Claude Code session';
    return source === undefined || !first
      ? null
      : { label: oneLine(store.docs.sessionTitle(source) ?? fallback), date: day(first.ts) };
  };
}

/** The files a commit changed that the index still holds, in the index's own spelling: what a cited commit lists under an answer. */
export function commitFilesOf(store: Store): (sha: string) => string[] {
  return (sha) => store.docs.commitFiles(sha).flatMap((rel) => store.fileTable.indexedPath(rel) ?? []);
}

/**
 * A decision record as the answer shows it: title, status and date from its index row, and a label for each source its
 * evidence names, built like a note's history labels. Nothing comes from text a model wrote for the answer. A source the
 * index no longer holds is left out; null when the record itself is gone.
 */
export function decisionLabeller(store: Store): (id: string) => DecisionInfo | null {
  const label = historyLabeller(store);
  return (id) => {
    const d = store.decisions.get(id);
    if (!d) return null;
    const sources: DecisionInfo['sources'] = [];
    const code: NonNullable<DecisionInfo['code']> = [];
    for (const e of d.evidence) {
      let found: { label: string; date: string } | null = null;
      const comment = e.ref.startsWith('code:') ? parseCodeRef(e.ref) : null;
      if (comment) {
        // A comment in the code: its source is the file and lines, and its reference a code reference to them, read from the index.
        const file = store.fileTable.indexedFile(comment.rel);
        const text = file
          ? file.lines
              .slice(comment.start - 1, comment.end)
              .join('\n')
              .slice(0, CODE_REF_CHARS)
          : '';
        // The lines are shown only while they still hold the comment: after an edit the same numbers may be other code.
        const holds =
          file !== undefined &&
          d.evidence.some(
            (x) =>
              x.ref === e.ref &&
              commentHoldsQuote(file.lines, scanOptionsOf(file.row), comment.start, comment.end, x.quote),
          );
        // The date is the one the page gives the record: the file's last commit in the index, not the time it was checked out.
        const dated = decidedDay(store.docs.lastCommitTs(comment.rel) ?? 0);
        if (file && holds && text.trim() !== '') {
          found = { label: `${comment.rel}:${comment.start}-${comment.end}`, date: dated };
          if (!code.some((c) => c.path === comment.rel && c.startLine === comment.start && c.endLine === comment.end))
            code.push({ path: comment.rel, startLine: comment.start, endLine: comment.end, date: dated, text });
        }
      } else if (e.ref.startsWith('commit:')) {
        const sha = store.docs.commitLocators(e.ref.slice(7), 1)[0];
        found = sha ? label({ type: 'commit', sha }) : null;
      } else if (e.ref.startsWith('memory:')) {
        found = label({ type: 'memory', locator: e.ref.slice(7) });
      } else if (e.ref.startsWith('exchange:')) {
        const locator = e.ref.slice(9);
        found = label({ type: 'session', locator });
        if (!found) {
          const ex = store.history.exchangeByLocator(locator);
          found = ex ? { label: `conversation on ${day(ex.ts)}`, date: day(ex.ts) } : null;
        }
      }
      if (found && !sources.some((s) => s.label === found.label && s.date === found.date)) sources.push(found);
      if (sources.length === MAX_DECISION_SOURCES) break;
    }
    // The files of the commits or sessions behind the record, kept only while the index holds them, in the index's own spelling.
    const files = store.decisions.decisionFiles(id).flatMap((rel) => store.fileTable.indexedPath(rel) ?? []);
    return {
      title: d.title,
      status: d.status,
      date: decidedDay(d.decidedAt),
      sources,
      files,
      ...(code.length > 0 ? { code } : {}),
    };
  };
}

/** What one answer's evidence was made of. Numbers and fixed words only: never a question, a page title or any text. */
export interface AnswerTrace {
  /** `no-notes` when there are no project notes to judge by (none are written, or they were not sent). */
  coverage: Coverage | 'no-notes';
  reasons: string[];
  pages: number;
  decisions: number;
  historyHits: number;
  /** Characters of the system page and the pages. */
  noteChars: number;
  /** Characters of code and history blocks (the notes are outside this). */
  evidenceChars: number;
}

export interface PreparedAsk {
  evidence: Evidence;
  trace: AnswerTrace;
  /** null when the lookup found nothing to show a model: the answer is NOT_FOUND without a model call. */
  request: LlmRequest | null;
  /** The topics the selection chose, best first (at most 5); empty without notes. */
  topicIds: string[];
  /** Titles of the active topics (at most 3, in the order given), resolved here because the store closes after this call. */
  likelyAbout: string[];
}

/** Lookup (no model), packaging and prompt for one typed question. Shared by the app and the live smoke script. */
export function prepareAsk(
  store: Store,
  o: {
    projectDir: string;
    question: string;
    model: string;
    maxTokens: number;
    nativeCitations: boolean;
    heard?: string[];
    written?: boolean;
    /**
     * Answer from the project notes too. The caller decides, from the folder's consent and the answering provider;
     * leaving it out gives the code and history lookup alone.
     */
    notes?: { workingContext?: readonly string[]; semantic?: readonly string[]; semanticSections?: readonly string[] };
  },
): PreparedAsk {
  let evidence: Evidence;
  let hits: SearchHit[];
  let supplement: SearchHit[];
  let topicIds: string[] = [];
  let trace: Pick<AnswerTrace, 'coverage' | 'reasons' | 'pages' | 'noteChars'> = {
    coverage: 'no-notes',
    reasons: [],
    pages: 0,
    noteChars: 0,
  };
  if (o.notes) {
    const found = lookupNotes(store, o.question, { kinds: ANSWER_KINDS, k: MAX_HITS, ...o.notes });
    hits = found.hits;
    supplement = found.supplement;
    topicIds = found.topicIds;
    if (!found.noNotes) {
      trace = {
        coverage: found.coverage,
        reasons: [...found.reasons],
        pages: found.features.length,
        noteChars: (found.system?.text.length ?? 0) + found.features.reduce((a, n) => a + n.text.length, 0),
      };
    }
    // The system page alone is not a match, but a section of it that matches the question is: a question nothing found anywhere is
    // NOT_FOUND without a model call, as without notes.
    const nothing =
      found.features.length === 0 && found.hits.length === 0 && found.supplement.length === 0 && !found.systemMatch;
    evidence = nothing
      ? { documents: [], references: {}, totalChars: 0 }
      : buildEvidence(found.hits, {
          projectDir: o.projectDir,
          sessionTitle: (s) => store.docs.sessionTitle(s),
          historyLabel: historyLabeller(store),
          decision: decisionLabeller(store),
          commitFiles: commitFilesOf(store),
          notes: { system: found.system, features: found.features, perQuestion: found.perQuestion },
          supplement: found.supplement,
          question: o.question,
        });
  } else {
    hits = retrieve(store, o.question, MAX_HITS, { kinds: ANSWER_KINDS });
    supplement = historySupplement(store, o.question, ANSWER_KINDS);
    evidence = buildEvidence(hits, {
      projectDir: o.projectDir,
      sessionTitle: (s) => store.docs.sessionTitle(s),
      decision: decisionLabeller(store),
      commitFiles: commitFilesOf(store),
      supplement,
      question: o.question,
    });
  }
  // Counted from the hits that were looked up; a hit the packaging left out for the budget still counts.
  const counted = [...hits, ...supplement];
  const full: AnswerTrace = {
    ...trace,
    decisions: counted.filter((h) => h.kind === 'decision').length,
    historyHits: counted.filter((h) => h.kind !== 'code' && h.kind !== 'decision').length,
    evidenceChars: evidence.totalChars,
  };
  const likelyAbout: string[] = [];
  for (const id of o.notes?.workingContext ?? []) {
    const title = store.topics.get(id)?.title;
    // A title that cleans to nothing (only separators or invisible characters) does not take one of the three slots.
    if (title && cleanTitle(title) !== '' && !likelyAbout.includes(title)) likelyAbout.push(title);
    if (likelyAbout.length === 3) break;
  }
  if (evidence.documents.length === 0) return { evidence, trace: full, request: null, likelyAbout, topicIds };
  return {
    evidence,
    trace: full,
    likelyAbout,
    topicIds,
    request: buildAnswerRequest({
      question: o.question,
      evidence,
      model: o.model,
      maxTokens: o.maxTokens,
      nativeCitations: o.nativeCitations,
      heard: o.heard,
      written: o.written,
      likelyAbout,
    }),
  };
}

/** The output the cache request asks for: small, but not so small that a model which reserves some output for its own reasoning refuses it. */
const CACHE_REQUEST_MAX_TOKENS = 16;
/** A fixed stand-in for the heard text of the loading request: the request has the shape of a meeting answer, and nothing that was heard. */
const CACHE_PREFIX_HEARD = ['Others: (loading the cache)'];

/**
 * The request that loads the provider's prompt cache with the part of a meeting answer that does not change from one question to the next:
 * the rules, and either all the notes (when they fit the budget, so every answer sends them byte for byte) or the system page (when pages are
 * chosen for each question). It is built by the same functions an answer uses, from a selection made with no question, so the bytes up to the
 * cache mark equal what every answer sends. After the mark it carries a fixed word and nothing heard, and it asks for the fewest tokens a model that reserves some output for its own reasoning still accepts (`CACHE_REQUEST_MAX_TOKENS`). Null when the
 * project has no notes. Pure: the caller decides whether and where to send it.
 */
export function buildCachePrefixRequest(
  store: Store,
  o: { projectDir: string; model: string; nativeCitations: boolean },
): LlmRequest | null {
  const sel = selectKnowledge(store, '');
  if (sel.system === null && sel.pages.length === 0) return null;
  const evidence = buildEvidence([], {
    projectDir: o.projectDir,
    sessionTitle: (s) => store.docs.sessionTitle(s),
    historyLabel: historyLabeller(store),
    decision: decisionLabeller(store),
    commitFiles: commitFilesOf(store),
    notes: { system: sel.system, features: sel.pages, perQuestion: sel.perQuestion },
    question: '',
  });
  if (evidence.documents.length === 0) return null;
  return buildAnswerRequest({
    question: 'Load the cache.',
    evidence,
    model: o.model,
    maxTokens: CACHE_REQUEST_MAX_TOKENS,
    nativeCitations: o.nativeCitations,
    heard: CACHE_PREFIX_HEARD,
  });
}
