import type { Store } from '../index/store';
import type { Decision, DecisionStatus } from '../understand/decisions';
import { isTopicPage } from '../understand/map';
import { PAGE_LIMIT } from '../understand/page-text';
import { OPENING_CHARS } from '../understand/guide/notes';
import type { NoteNode } from '../model/note';
import { matchQuery } from '../model/text';
import { NoteTree, sectionsOf } from '../understand/tree';
import { noteSections } from './evidence';
import { fuseRanks, pagesOfSections, sectionKey, splitSectionKey } from './semantic';
import { STEPS } from './steps';
import { isWhyQuestion } from './why';

/** Hard bound on the system page, so a hand-edited or corrupt index cannot make an oversized prompt: the most the guide's opening holds. */
export const SYSTEM_PAGE_MAX_CHARS = OPENING_CHARS;
/** The notes (the system page and the pages) are sent whole while their text is at most this many characters; above it the pages are chosen per question. */
export const NOTES_BUDGET_CHARS = 60_000;
/**
 * Above NOTES_BUDGET_CHARS the best sections of the notes, not whole pages, are sent, within this many characters, the system page
 * included. Measured on 21 questions with labelled sections: every needed section was sent for 17 at 45,000 and at
 * 60,000, against 15 for whole pages at 60,000, and the first word came as fast as with whole pages (docs/experiments.md).
 */
export const SECTION_BUDGET_CHARS = 45_000;
/**
 * The most of the system page that counts against these two budgets. The guide's opening may be far longer than this and is
 * sent whole, in room of its own: the pages keep theirs, and a meeting's coverage is judged by them.
 */
const OPENING_COUNTED_CHARS = 13_500;
const counted = (system: NoteNode | null): number => Math.min(system?.text.length ?? 0, OPENING_COUNTED_CHARS);

/** An active topic gets this share of the best text score, and at least ACTIVE_TOPIC_FLOOR. */
export const ACTIVE_TOPIC_SHARE = 0.5;
/** A topic one edge away from an active topic gets this share of the best text score. */
export const NEIGHBOUR_SHARE = 0.2;
export const ACTIVE_TOPIC_FLOOR = 2;

export type Coverage = 'covered' | 'thin' | 'none';
export type CoverageReason =
  'no-match' | 'uncovered-term' | 'stale-page' | 'page-says-not-covered' | 'no-decision' | 'no-steps';

export interface SelectContext {
  /** Topic ids the current work touches. */
  activeTopics?: readonly string[];
  /** Page ids ranked by meaning for this question, best first. Absent: the pages of `semanticSections`, in the order of their best section. */
  semantic?: readonly string[];
  /** The sections of the notes ranked by meaning for this question, best first, as `sectionKey`s from `semanticSections`. Absent or empty: keywords only. */
  semanticSections?: readonly string[];
}

export interface Selection {
  system: NoteNode | null;
  /** In id order: every page whole when the notes fit NOTES_BUDGET_CHARS; otherwise each page that has a chosen section, holding only its chosen sections. */
  pages: NoteNode[];
  /** False when all the notes were sent. */
  perQuestion: boolean;
  /** The topics of the best ranked pages, best first, each once, at most 5. */
  topicIds: string[];
  /** For a why question, at most 8. */
  decisions: Decision[];
  coverage: Coverage;
  reasons: CoverageReason[];
  /** True when a section of the system page matches the question (by keywords, or by meaning when its section vectors exist). Such a match is an answer's ground even when no topic page matched. */
  systemMatch: boolean;
}

const SECTION_HITS = 100;
const MAX_TOPIC_IDS = 5;
const MAX_ACTIVE = 8;
const COVERAGE_TOPICS = 3;
const DECISION_TOPICS = 3;
const DECISION_SEARCH = 5;
const MAX_DECISIONS = 8;
const MAX_TERMS = 12;
/** The most single-row symbol and file lookups for the specific terms of one question, in all. */
const MAX_TERM_LOOKUPS = 12;
const STEPS_SECTION_MIN_CHARS = 200;

const usable = (n: NoteNode | undefined): n is NoteNode =>
  n !== undefined && n.status !== 'failed' && n.status !== 'dropped';
const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Cut at the last line boundary within the limit (a hard cut when one line is longer than the limit). */
function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf('\n', max);
  return text.slice(0, cut > 0 ? cut : max);
}
const capped = (n: NoteNode | undefined, max: number): NoteNode | undefined =>
  n ? { ...n, text: capText(n.text, max) } : n;

export const PAST = /\b(used to|originally|before|previously|earlier|changed|no longer)\b|\bstop/i;
const STATUS_RANK: Record<DecisionStatus, number> = { implemented: 0, unknown: 1, proposed: 2, superseded: 3 };

const letterCount = (w: string): number => (w.match(/\p{L}/gu) ?? []).length;
const normOf = (s: string): string => s.toLowerCase().replace(/[_$]/g, '');
const longWords = (s: string): Set<string> =>
  new Set((s.toLowerCase().match(/\p{L}+/gu) ?? []).filter((w) => w.length >= 4));

interface SectionHit {
  noteId: string;
  section: string;
  score: number;
}
interface Section {
  section: string;
  body: string;
}

/** The usable pages of the notes: the system page and the topic pages. Each topic page is its own topic. */
interface NoteSet {
  system: NoteNode | null;
  /** Every usable topic page, in id order. */
  all: NoteNode[];
  pageById: Map<string, NoteNode>;
}

/** What the question matched by keywords. */
interface Scores {
  score: ReadonlyMap<string, number>;
  sectionHits: SectionHit[];
  systemMatch: boolean;
}

interface Ranking {
  ranked: string[];
  /** What the question itself matched, before any prior: a page chosen by the prior alone is not a match. */
  matchedPages: ReadonlySet<string>;
  semanticSectionKeys: string[];
  semanticIds: string[];
  sectionsByPage: Map<string, Section[]>;
}

/**
 * Deterministic choice of the knowledge to send for a question, no model. The unit is the page: every usable topic page is
 * scored by its own section matches and, when `semantic` is given, by its own section vectors; the topic pages of the topics
 * the work touches get a prior. Notes that fit the budget are sent whole whatever the scores; above it the best sections
 * are packed, best first. The prior then changes only `topicIds`. The coverage verdict says whether the chosen pages look
 * able to answer.
 */
export function selectKnowledge(store: Store, question: string, ctx: SelectContext = {}): Selection {
  const tree = new NoteTree(store);
  const noteSet = loadNotes(tree);
  const { system } = noteSet;
  const scores = keywordScores(store, noteSet, question);

  const importance = new Map(store.topics.all().map((t) => [t.id, t.importance] as const));
  // A page that is not a topic page (the system page) has no importance of its own and gets the default.
  const imp = (pageId: string): number => importance.get(pageId) ?? 3;
  const ranking = rankPages(store, noteSet, scores, ctx, imp);
  const matched = ranking.matchedPages;
  const topicIds = ranking.ranked.slice(0, MAX_TOPIC_IDS);
  const { pages, perQuestion } = packPages(noteSet, ranking, scores, ctx, imp);

  const why = isWhyQuestion(question);
  const decisions = why ? chooseDecisions(store, question, question, topicIds) : [];
  // The verdict reads only the pages that are sent, of the first topics: a page ranked and skipped for size counts for nothing.
  const firstTopics = topicIds.slice(0, COVERAGE_TOPICS);
  const units = pages.filter((n) => firstTopics.includes(n.id));
  const leadTopic = firstTopics.find((id) => units.some((n) => n.id === id));
  const { systemMatch } = scores;
  const { coverage, reasons } = judge(store, {
    question,
    units: systemMatch && system ? [system, ...units] : units,
    leadTopic,
    matched,
    why,
    decisionCount: decisions.length,
    systemMatch,
  });
  return { system, pages, perQuestion, topicIds, decisions, coverage, reasons, systemMatch };
}

function loadNotes(tree: NoteTree): NoteSet {
  const capSys = capped(tree.node('system'), SYSTEM_PAGE_MAX_CHARS);
  const system = usable(capSys) ? capSys : null;

  // The usable topic pages. Each page is ranked and packed on its own.
  const entries = tree.catalogue().filter((e) => e.status !== 'failed' && e.status !== 'dropped');
  const pages: NoteNode[] = [];
  for (const e of entries) {
    if (!isTopicPage(e.kind)) continue;
    const n = capped(tree.node(e.id), PAGE_LIMIT);
    if (usable(n)) pages.push(n);
  }
  const all = pages.sort(byId);
  const pageById = new Map(all.map((n) => [n.id, n] as const));
  return { system, all, pageById };
}

function keywordScores(store: Store, noteSet: NoteSet, text: string): Scores {
  const { system, pageById } = noteSet;
  const score = new Map<string, number>();
  // A page scores by its best section, as it does by meaning: a long part page does not outrank a short page by repeating a word.
  const add = (noteId: string, relevance: number): void => {
    if (!pageById.has(noteId)) return;
    score.set(noteId, Math.max(score.get(noteId) ?? 0, relevance));
  };
  const sectionHits = store.notes.searchSections(text, SECTION_HITS);
  // The system page is not one of the pages that are chosen between, but a keyword match in one of its sections is still a match. Meaning cannot decide this: with vectors every section has a score, so it would match every question.
  const systemSections = new Set(system ? sectionsOf(system.text, system.title).map((s) => s.section) : []);
  const systemMatch =
    system !== null && sectionHits.some((h) => h.noteId === 'system' && systemSections.has(h.section) && h.score < 0);
  for (const h of sectionHits) add(h.noteId, -h.score);
  return { score, sectionHits, systemMatch };
}

/** Equal scores go to the more important topic, then the lower page id. */
const tieOf =
  (imp: (id: string) => number) =>
  (a: string, b: string): number =>
    imp(b) - imp(a) || (a < b ? -1 : a > b ? 1 : 0);

/** A section key names a section of a usable page, or it is ignored. */
const knownIn =
  (sectionsByPage: ReadonlyMap<string, readonly Section[]>) =>
  (key: string): boolean => {
    const [id, name] = splitSectionKey(key);
    return sectionsByPage.get(id)?.some((s) => s.section === name) === true;
  };

function rankPages(
  store: Store,
  noteSet: NoteSet,
  s: Scores,
  ctx: SelectContext,
  imp: (id: string) => number,
): Ranking {
  const { all, pageById } = noteSet;
  const score = new Map(s.score);
  // Each usable page's sections, as the section index holds them.
  const sectionsByPage = new Map(all.map((n) => [n.id, sectionsOf(n.text, n.title)] as const));
  const known = knownIn(sectionsByPage);
  const semanticSectionKeys = (ctx.semanticSections ?? []).filter(known);
  const semanticIds = [...new Set(ctx.semantic ?? pagesOfSections(semanticSectionKeys))].filter((id) =>
    pageById.has(id),
  );
  const active = [...new Set(ctx.activeTopics ?? [])].filter((id) => pageById.has(id)).slice(0, MAX_ACTIVE);
  // What the question itself matched, before any prior: a page chosen by the prior alone is not a match.
  const matchedPages = new Set([...s.score].filter(([, v]) => v > 0).map(([id]) => id));
  const tie = tieOf(imp);
  const scoreOf = (id: string): number => score.get(id) ?? 0;

  let ranked: string[];
  if (semanticIds.length > 0) {
    // With meaning: the semantic, keyword and active lists are fused by rank. No neighbour or score boost; the active topics count through their list.
    const keywordIds = [...matchedPages].sort((a, b) => scoreOf(b) - scoreOf(a) || tie(a, b));
    ranked = fuseRanks([semanticIds, keywordIds, active], tie);
  } else {
    // The prior: the topic pages of the topics the work touches, then those of their neighbours. It is added to this ranking's copy of the scores.
    const best = Math.max(0, ...score.values());
    const activeSet = new Set(active);
    const boost = new Map<string, number>();
    for (const id of active) boost.set(id, Math.max(ACTIVE_TOPIC_FLOOR, ACTIVE_TOPIC_SHARE * best));
    for (const id of active) {
      for (const e of store.topics.topicEdges(id)) {
        const other = e.src === id ? e.dst : e.src;
        if (activeSet.has(other) || !pageById.has(other)) continue;
        boost.set(other, NEIGHBOUR_SHARE * best);
      }
    }
    for (const [id, b] of boost) score.set(id, scoreOf(id) + b);
    ranked = [...score.keys()].filter((id) => scoreOf(id) > 0).sort((a, b) => scoreOf(b) - scoreOf(a) || tie(a, b));
  }
  return { ranked, matchedPages, semanticSectionKeys, semanticIds, sectionsByPage };
}

function packPages(
  noteSet: NoteSet,
  r: Ranking,
  s: Scores,
  ctx: SelectContext,
  imp: (id: string) => number,
): { pages: NoteNode[]; perQuestion: boolean } {
  const { system, all, pageById } = noteSet;
  const { sectionsByPage, semanticSectionKeys, semanticIds } = r;
  const used = counted(system) + all.reduce((a, n) => a + n.text.length, 0);
  if (used <= NOTES_BUDGET_CHARS) return { pages: all, perQuestion: false };

  // The best sections, not whole pages: a page is many sections and its other sections would take the room of the section
  // that answers. Sections are ranked by keywords and by meaning, fused by rank, and taken best first until the budget is
  // used; a section that does not fit is skipped and smaller ones after it may still be taken.
  const known = knownIn(sectionsByPage);
  const allOf = (id: string): string[] => (sectionsByPage.get(id) ?? []).map((sec) => sectionKey(id, sec.section));
  // Equal keyword scores go to the more important topic, then the lower page id, as pages did.
  const keyword = [...s.sectionHits]
    .sort(
      (a, b) =>
        a.score - b.score || imp(b.noteId) - imp(a.noteId) || (a.noteId < b.noteId ? -1 : a.noteId > b.noteId ? 1 : 0),
    )
    .map((h) => sectionKey(h.noteId, h.section))
    .filter(known);
  const meaning = ctx.semanticSections ? semanticSectionKeys : semanticIds.flatMap(allOf);
  const order = meaning.length > 0 ? fuseRanks([meaning, keyword]) : [...new Set(keyword)];
  let room = SECTION_BUDGET_CHARS - counted(system);
  const chosen = new Map<string, Set<string>>();
  for (const key of order) {
    const [id, name] = splitSectionKey(key);
    // Every key here passed `known`, so the section is always found; the check only narrows the type.
    const found = sectionsByPage.get(id)?.find((sec) => sec.section === name);
    if (!found) continue;
    const cost = found.body.length + name.length + 4;
    if (cost > room) continue;
    room -= cost;
    chosen.set(id, (chosen.get(id) ?? new Set()).add(name));
  }
  const pages = [...chosen]
    .flatMap(([id, names]) => {
      const n = pageById.get(id);
      if (!n) return [];
      const kept = (sectionsByPage.get(id) ?? [])
        .filter((sec) => names.has(sec.section))
        .map((sec) => `## ${sec.section}\n${sec.body}`);
      return [{ ...n, text: kept.join('\n\n') }];
    })
    .sort(byId);
  return { pages, perQuestion: true };
}

function chooseDecisions(store: Store, question: string, text: string, topicIds: string[]): Decision[] {
  const found = new Map<string, Decision>();
  for (const id of topicIds.slice(0, DECISION_TOPICS)) {
    for (const d of store.topics.decisionsOfTopic(id)) if (!found.has(d.id)) found.set(d.id, d);
  }
  const match = matchQuery(text);
  if (match !== '') {
    for (const h of store.docs.search(match, DECISION_SEARCH, ['decision'])) {
      if (found.has(h.locator)) continue;
      const d = store.decisions.get(h.locator);
      if (d) found.set(d.id, d);
    }
  }
  const past = PAST.test(question);
  return [...found.values()]
    .filter((d) => past || d.status !== 'superseded')
    .sort(
      (a, b) =>
        STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
        b.decidedAt - a.decidedAt ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .slice(0, MAX_DECISIONS);
}

interface JudgeInput {
  question: string;
  /** The sent pages of the first chosen topics. */
  units: NoteNode[];
  leadTopic: string | undefined;
  matched: ReadonlySet<string>;
  why: boolean;
  decisionCount: number;
  systemMatch: boolean;
}

/** The verdict: could the pages that are sent for this question answer it? */
function judge(store: Store, i: JudgeInput): { coverage: Coverage; reasons: CoverageReason[] } {
  const { question, units, leadTopic, matched, why, decisionCount, systemMatch } = i;
  // Nothing sent for the chosen topics, or nothing the question itself matched (a topic the work touches is a prior, not a match): none.
  // A matching section of the system page is a match; `units` then holds the system page.
  if (units.length === 0 || (!systemMatch && !units.some((n) => matched.has(n.id))))
    return { coverage: 'none', reasons: ['no-match'] };
  const reasons: CoverageReason[] = [];

  // A specific term of the question that none of the pages mention.
  const bodyWords = new Set(normOf(units.map((n) => n.text).join('\n')).match(/[\p{L}\p{N}]+/gu) ?? []);
  const terms: string[] = [];
  for (const w of question.match(/[\p{L}\p{N}_$]+/gu) ?? []) {
    if ((/\d/.test(w) || letterCount(w) >= 4) && !terms.includes(w.toLowerCase())) terms.push(w.toLowerCase());
    if (terms.length >= MAX_TERMS) break;
  }
  // A term counts as covered only as a whole word of the pages. For the others, the symbol lookup comes first and the
  // file lookup only when it finds nothing; the lookups of one question stop at MAX_TERM_LOOKUPS in all.
  let lookups = MAX_TERM_LOOKUPS;
  const uncovered = terms.some((w) => {
    const norm = normOf(w);
    if (bodyWords.has(norm)) return false;
    if (/\d/.test(w)) return true;
    if (lookups <= 0) return false;
    lookups--;
    if (store.symbols.symbolsByNorm(norm, 1).length > 0) return true;
    if (lookups <= 0) return false;
    lookups--;
    return store.fileTable.filesByStem(w, 1).length > 0;
  });
  if (uncovered) reasons.push('uncovered-term');

  if (units.some((n) => n.status === 'stale')) reasons.push('stale-page');

  const asked = longWords(question);
  const notCovered = units.some((t) =>
    t.text.split(/\r?\n/).some((line) => {
      const m = /^\s*Not covered here:(.*)$/i.exec(line);
      return m !== null && [...longWords(m[1])].some((w) => asked.has(w));
    }),
  );
  if (notCovered) reasons.push('page-says-not-covered');

  if (why && decisionCount === 0) reasons.push('no-decision');

  if (!why && STEPS.test(question)) {
    // The "How it goes" section of the leading topic's page. The system page is no topic: when no page of the first topics
    // was sent there is no leading topic, and the steps section of the system page (the only unit then) is the one that counts.
    const lead = leadTopic === undefined ? units : units.filter((n) => n.id === leadTopic);
    const works = lead.some((n) =>
      noteSections(n.text).some((s) => /^##\s+how it goes\b/i.test(s) && s.length >= STEPS_SECTION_MIN_CHARS),
    );
    if (!works) reasons.push('no-steps');
  }
  return { coverage: reasons.length > 0 ? 'thin' : 'covered', reasons };
}
