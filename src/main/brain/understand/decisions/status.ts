import { pathSkip } from '../../index/file-policy';
import { parseCommitHead } from '../../index/commit-branch';
import { redactDocs } from '../../index/redact';
import type { Store } from '../../index/store';
import type { NewDoc } from '../../types';
import { parseCodeRef, scanOptionsOf, viewOf, type FileView } from '../code-comments';
import type { DecisionStatus, StatusNote, Decision } from '../../model/decision';
import { normaliseQuote } from './parse';
import type { QualityCounts } from './counts';
import { contentWords } from './words';
import { day, renderDecision } from './render';

/** An anchor shorter than this is only looked up as a path or a symbol, never as a phrase. */
const PHRASE_MIN_CHARS = 3;
/** True when the thing a ref names is still in the index. */
function refExists(store: Store, ref: string): boolean {
  // A comment in the code is kept with its record whether or not the file is still there: the record then says `code-gone`.
  if (ref.startsWith('code:')) return true;
  if (ref.startsWith('commit:')) return store.docs.commitLocators(ref.slice(7), 1).length > 0;
  if (ref.startsWith('exchange:')) return store.history.exchangeByLocator(ref.slice(9)) !== undefined;
  if (ref.startsWith('memory:')) return store.docs.sourceOfLocator(ref.slice(7), ['memory']) !== undefined;
  return false;
}

function refLabel(store: Store, ref: string): string | null {
  if (ref.startsWith('decision:')) return store.decisions.get(ref.slice(9))?.title ?? null;
  if (ref.startsWith('code:')) {
    const p = parseCodeRef(ref);
    return p ? `${p.rel}:${p.start}-${p.end}` : null;
  }
  if (!refExists(store, ref)) return null;
  if (ref.startsWith('commit:')) {
    const sha7 = ref.slice(7);
    const full = store.docs.commitLocators(sha7, 1)[0];
    const head = store.docs.docsByLocator('git', full)[0]?.text.split('\n')[0] ?? '';
    const subject = parseCommitHead(head)?.subject;
    return subject ? `commit ${sha7} "${subject}"` : `commit ${sha7}`;
  }
  if (ref.startsWith('exchange:')) {
    const e = store.history.exchangeByLocator(ref.slice(9));
    return e ? `conversation on ${day(e.ts)}` : null;
  }
  return `memory note ${ref.slice(7)}`;
}

/** An anchor is present when it is an indexed path, a symbol, or a phrase the code documents contain. */
export function anchorPresent(store: Store, anchor: string): boolean {
  const a = anchor.trim();
  if (!a) return false;
  if (store.fileTable.hasIndexedPath(a.replaceAll('\\', '/').replace(/^\.\//, ''))) return true;
  const names = [a, ...(a.split(/\.|::/).length > 1 ? [a.split(/\.|::/).pop() as string] : [])];
  for (const name of names) {
    if (!name) continue;
    const rows = store.symbols.symbolsByNorm(name.toLowerCase().replace(/[_$]/g, ''), 200);
    if (rows.some((r) => r.name.toLowerCase() === name.toLowerCase())) return true;
  }
  if (a.length < PHRASE_MIN_CHARS) return false;
  return store.docs.search(`"${a.replaceAll('"', '""')}"`, 1, ['code']).length > 0;
}

/** The full hashes of the commits a record rests on: the commit it was mined from, and the commits it cites. */
function commitsOfRecord(store: Store, d: Decision): string[] {
  const shas = new Set<string>();
  if (d.episode.startsWith('commit:') && store.docs.commitLocators(d.episode.slice(7), 1).length > 0)
    shas.add(d.episode.slice(7));
  for (const e of d.evidence) {
    if (!e.ref.startsWith('commit:')) continue;
    const full = store.docs.commitLocators(e.ref.slice(7), 1)[0];
    if (full !== undefined) shas.add(full);
  }
  return [...shas];
}

/**
 * The local branch a record's commits are on, when every commit it rests on (the commit it was mined from, and the
 * commits it cites) is off the checked-out branch; undefined when any of them is on it, or none is in the index.
 */
export function offBranchOfRecord(store: Store, d: Decision, off: Map<string, string>): string | undefined {
  if (off.size === 0) return undefined;
  const shas = commitsOfRecord(store, d);
  if (shas.length === 0 || !shas.every((s) => off.has(s))) return undefined;
  return off.get([...shas].sort()[0]);
}

const anchorPath = (a: string): string => a.trim().replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase();

/**
 * The test for an anchor that is known to have been a path: a file the commits the record rests on touched, a path the
 * index held when the record was mined (its `decision_files`), or a file a sync saw deleted. An environment name, a
 * package name or a prose document the index never held is not.
 */
function pathTest(store: Store, d: Decision, deleted: Set<string>): (anchor: string) => boolean {
  const known = new Set(store.decisions.decisionFiles(d.id).map(anchorPath));
  for (const sha of commitsOfRecord(store, d)) for (const f of store.docs.commitFiles(sha)) known.add(anchorPath(f));
  return (a) => known.has(anchorPath(a)) || deleted.has(anchorPath(a));
}

/** The part of an anchor after its last `/` or `\`. */
const lastPart = (a: string): string => a.trim().split(/[\\/]/).pop() ?? '';

/** An anchor as a project-relative path with forward slashes. */
const relOf = (a: string): string => a.trim().replaceAll('\\', '/').replace(/^\.\//, '');

/** A file name ends in a dot and 1 to 5 letters or digits. */
const FILE_NAME_END = /\.[A-Za-z0-9]{1,5}$/;

/** The extensions of documents, spreadsheets, archives and images: a last part ending in one is a file whatever else it holds. */
const DOCUMENT_END = /\.(?:md|txt|pdf|docx?|xlsx?|pptx?|csv|zip|png|jpe?g|gif|svg)$/i;

/**
 * An anchor is file-like when the index knows it as a file (an indexed path, or a path a sync saw deleted); or it holds a
 * path separator, its last part ends in a dot and 1 to 5 letters or digits, and it holds no whitespace ("docs/notes.md",
 * "src/a/b.ts"); or its last part ends in the extension of a document, spreadsheet, archive or image, spaces and all
 * ("Billing Pipeline.xlsx"). Anything else is a name, looked up in the code: "user.id", "this.props", "next.js", "@scope/pkg",
 * "read/write", "curveSteps".
 */
function fileLike(store: Store, deleted: Set<string>, a: string): boolean {
  if (store.fileTable.hasIndexedPath(relOf(a)) || deleted.has(anchorPath(a))) return true;
  const last = lastPart(a);
  if (DOCUMENT_END.test(last)) return true;
  return /[\\/]/.test(a.trim()) && FILE_NAME_END.test(last) && !/\s/.test(a.trim());
}

/**
 * An anchor that counts: a name, or a file-like anchor the product could index. A file the file policy would never index
 * (build output, a dependency folder, a lockfile) is no anchor, nor is a document, spreadsheet, archive or image unless the
 * index holds it.
 */
function countsAsAnchor(store: Store, deleted: Set<string>, a: string): boolean {
  if (!fileLike(store, deleted, a)) return true;
  const rel = relOf(a);
  if (store.fileTable.hasIndexedPath(rel)) return true;
  return !DOCUMENT_END.test(lastPart(a)) && pathSkip(rel) === null;
}

/**
 * A record's status from the record and the current code only. Only anchors the product could index count (see
 * `countsAsAnchor`). `implemented`: an anchor is in the code and every anchor that is a name (not file-like) is. `proposed`: it has
 * anchors, none is in the code, none was ever a path, and its evidence is conversations or memory notes only.
 * `unknown`, with a note saying why: nothing to look up (`no-anchor`), only a commit that is not on the checked-out
 * branch (`off-branch`), an anchor that was a path and is not in the code now (`code-gone`: a missing file does not show
 * what replaced the choice), a commit among the evidence and nothing it names in the code (`not-found`: a committed
 * change is not a proposal), or an anchor that is not a path and is missing while another is present (`not-found`).
 * `superseded` only when another record replaces it.
 */
function historyStatus(
  store: Store,
  d: Decision,
  superseded: boolean,
  offBranch: string | undefined,
  deleted: Set<string>,
): { status: DecisionStatus; statusNote: StatusNote | null } {
  // A commit that is not in the code in this folder says nothing about how the project works now, whatever its anchors do.
  if (offBranch !== undefined) return { status: 'unknown', statusNote: 'off-branch' };
  if (superseded) return { status: 'superseded', statusNote: null };
  const anchors = d.anchors.filter((a) => countsAsAnchor(store, deleted, a));
  if (anchors.length === 0) return { status: 'unknown', statusNote: 'no-anchor' };
  const isPath = pathTest(store, d, deleted);
  const present = anchors.map((a) => anchorPresent(store, a));
  if (present.some(Boolean)) {
    return anchors.some((a, i) => !present[i] && !fileLike(store, deleted, a))
      ? { status: 'unknown', statusNote: 'not-found' }
      : { status: 'implemented', statusNote: null };
  }
  // Gone only counts when the anchor was a path the index held or a commit touched; anything else proves nothing.
  if (anchors.some(isPath)) return { status: 'unknown', statusNote: 'code-gone' };
  return d.evidence.some((e) => e.ref.startsWith('commit:'))
    ? { status: 'unknown', statusNote: 'not-found' }
    : { status: 'proposed', statusNote: null };
}

/** What the files named by code evidence hold now, read once per recompute; null for a file that is not in the index. */
type FileViews = Map<string, FileView | null>;

function viewFor(store: Store, rel: string, views: FileViews): FileView | null {
  let v = views.get(rel);
  if (v === undefined) {
    const f = store.fileTable.indexedFile(rel);
    v = f ? viewOf(f.lines, scanOptionsOf(f.row)) : null;
    views.set(rel, v);
  }
  return v;
}

/**
 * What the code says about a record whose evidence includes a comment (`code:` ref), judged from the current indexed text
 * alone, with no model: `implemented` when its code quote is still in the file outside comment blocks; else
 * `comment-unverified` when the comment is still there; else `code-gone` (the file, or both quotes, are gone). Null when the
 * record cites no comment.
 */
function codeVerdict(
  store: Store,
  d: Decision,
  views: FileViews,
): 'implemented' | 'comment-unverified' | 'code-gone' | null {
  const comments = d.evidence.filter((e) => e.ref.startsWith('code:'));
  if (comments.length === 0) return null;
  const codeView = d.codeQuote && d.codeFile ? viewFor(store, d.codeFile, views) : null;
  if (d.codeQuote && codeView?.code.includes(normaliseQuote(d.codeQuote))) return 'implemented';
  const stillThere = comments.every((e) => {
    const rel = parseCodeRef(e.ref)?.rel;
    const v = rel === undefined ? null : viewFor(store, rel, views);
    return v !== null && v.comments.includes(normaliseQuote(e.quote));
  });
  return stillThere ? 'comment-unverified' : 'code-gone';
}

/**
 * The status a record has on its own. A comment is evidence of what the developer meant, not of what the code does: a
 * record resting on one is `implemented` only through its verified code quote (see `codeVerdict`), never `proposed`, and
 * never `superseded` because something disappeared. A record with other evidence too (a commit, a conversation) is
 * `implemented` by its code quote or by its anchors, and otherwise has the status those give.
 */
function statusOf(
  store: Store,
  d: Decision,
  superseded: boolean,
  offBranch: string | undefined,
  deleted: Set<string>,
  views: FileViews,
): { status: DecisionStatus; statusNote: StatusNote | null } {
  const verdict = codeVerdict(store, d, views);
  if (verdict === null) return historyStatus(store, d, superseded, offBranch, deleted);
  if (verdict === 'implemented') return { status: 'implemented', statusNote: null };
  const std = historyStatus(store, d, superseded, offBranch, deleted);
  if (!d.evidence.some((e) => !e.ref.startsWith('code:')))
    return superseded ? std : { status: 'unknown', statusNote: verdict };
  return std.status === 'unknown' && std.statusNote === 'no-anchor' ? { status: 'unknown', statusNote: verdict } : std;
}

/** At least this share of the content words of `replaces` must be in the title and statement of an older record found by content. */
export const REPLACES_SHARE = 0.75;
/** Two records are the same decision when this share of the words of one is in the other. */
const SAME_DECISION_SHARE = 0.6;

/** The share of `words` that is in `have`; 0 for no words. */
function shareOf(words: Set<string>, have: Set<string>): number {
  if (words.size === 0) return 0;
  let found = 0;
  for (const w of words) if (have.has(w)) found++;
  return found / words.size;
}

/** The numbers in a text: runs of at least 2 characters, a `,` between digits taken out ("25,000" is 25000), a version or a decimal kept with its dots ("2.0.0.6", "2.5"). */
function numbersOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\d+(?:[.,]\d+)*/g)) {
    const n = m[0].replaceAll(',', '');
    if (n.length >= 2) out.add(n);
  }
  return out;
}

/** The identifiers of a phrase: tokens (split at whitespace, punctuation around them removed) with an underscore, a capital after a lower-case letter, a dot between letters (not one whose parts are all single letters, as in "e.g"), or a trailing "()". Lower-cased, without the "()". */
function identifiersOf(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\s+/)) {
    const call = /\(\)[^\p{L}\p{N}_]*$/u.test(raw);
    const t = raw.replace(/^[^\p{L}\p{N}_]+/u, '').replace(/[^\p{L}\p{N}_]+$/u, '');
    if (t === '') continue;
    // A dotted token whose parts are all single letters ("e.g", "i.e", "a.m") is an abbreviation, not an identifier.
    const dotted = /\p{L}\.\p{L}/u.test(t) && !t.split('.').every((part) => /^\p{L}$/u.test(part));
    if (call || t.includes('_') || /\p{Ll}\p{Lu}/u.test(t) || dotted) out.push(t.toLowerCase());
  }
  return out;
}

export interface RecomputeOptions {
  prune: boolean;
  /** Receives the replacements established and not established in this recompute. */
  quality?: QualityCounts;
}

/**
 * Recompute every record's status from the index, with no model, and re-render the `decisions` documents.
 * Only with `prune` is a record deleted when all its evidence is gone from the index: a sync that could not read git
 * or the history folder must not read as "everything was deleted".
 *
 * A record is superseded only when a replacement is established (see `replacementEstablished`): the newer record's
 * `replaces` names the older (by id, by exact title first in the same episode and then among records sharing a file or a
 * topic, else by the content words of `replaces` among earlier records of the same component or sharing an anchor), and the
 * evidence stored on the newer record supports it. A later `decidedAt` decides nothing.
 */
export async function recomputeStatuses(store: Store, opts: RecomputeOptions): Promise<void> {
  if (opts.prune) {
    for (const d of store.decisions.all())
      if (d.evidence.length > 0 && d.evidence.every((e) => !refExists(store, e.ref)))
        store.decisions.deleteDecision(d.id);
  }
  // Only records made under the current rules take part: one kept from older rules neither replaces nor is replaced, and does not make a title ambiguous.
  const all = store.decisions.currentDecisions();
  const byId = new Map(all.map((d) => [d.id, d]));
  const files = new Map(all.map((d) => [d.id, new Set(store.decisions.decisionFiles(d.id))]));
  const topics = store.topics.decisionTopicIds();
  const intersects = (a: Set<string> | undefined, b: Set<string> | undefined): boolean =>
    a !== undefined && b !== undefined && [...a].some((x) => b.has(x));
  /** The same component: the same episode, a shared file, or a shared topic. */
  const sameComponent = (a: Decision, b: Decision): boolean =>
    a.episode === b.episode ||
    intersects(files.get(a.id), files.get(b.id)) ||
    intersects(topics.get(a.id), topics.get(b.id));
  const off = store.docs.offBranchCommits();
  const deleted = new Set(
    store.files
      .pendingChanges()
      .filter((c) => c.change === 'deleted')
      .map((c) => anchorPath(c.rel)),
  );
  // The status each record has on its own, before any replacement.
  const views: FileViews = new Map();
  const own = new Map(
    all.map((d) => [d.id, statusOf(store, d, false, offBranchOfRecord(store, d, off), deleted, views)]),
  );
  const present = new Map<string, boolean>();
  const anyPresent = (d: Decision): boolean => {
    let v = present.get(d.id);
    if (v === undefined) {
      v = d.anchors.some((a) => anchorPresent(store, a));
      present.set(d.id, v);
    }
    return v;
  };
  const anchorKeys = new Map(
    all.map((d) => [d.id, new Set(d.anchors.map((a) => a.trim().toLowerCase()).filter((a) => a !== ''))]),
  );
  const sharesAnchor = (a: Decision, b: Decision): boolean => intersects(anchorKeys.get(a.id), anchorKeys.get(b.id));
  const wordsOf = new Map<string, Set<string>>();
  const recordWords = (o: Decision): Set<string> => {
    let w = wordsOf.get(o.id);
    if (w === undefined) {
      w = contentWords(`${o.title} ${o.statement}`);
      wordsOf.set(o.id, w);
    }
    return w;
  };
  interface Match {
    record: Decision;
    byContent: boolean;
  }
  // The older records a record's `replaces` names: by id once resolved, else by exact title, else by content.
  const target = (d: Decision): Match[] => {
    if (!d.replaces) return [];
    const named = byId.get(d.replaces);
    // A replacement found by content is stored as the older record's id once established; it must stay established on the next recompute, so the id keeps the shared-anchor allowance.
    if (named && named.id !== d.id) return [{ record: named, byContent: true }];
    const titled = all.filter((o) => o.id !== d.id && o.title === d.replaces);
    const sameEpisode = titled.filter((o) => o.episode === d.episode);
    if (sameEpisode.length > 0) return sameEpisode.length === 1 ? [{ record: sameEpisode[0], byContent: false }] : [];
    const near = titled.filter((o) => sameComponent(d, o));
    if (near.length > 0) return near.length === 1 ? [{ record: near[0], byContent: false }] : [];
    const wanted = contentWords(d.replaces);
    const identifiers = identifiersOf(d.replaces);
    // Without an identifier to pin the phrase down, two plain words are too few: they match an unrelated record.
    if (wanted.size < (identifiers.length > 0 ? 2 : 3)) return [];
    const numbers = numbersOf(d.replaces);
    const mine = recordWords(d);
    const before = d.replacesAt ?? d.decidedAt;
    // The one record that states what `replaces` says, with every number it names, and is not the newer record's own decision again.
    let best: { record: Decision; share: number; titleShare: number } | null = null;
    for (const o of all) {
      if (o.id === d.id || o.decidedAt >= before || !(sameComponent(d, o) || sharesAnchor(d, o))) continue;
      const have = recordWords(o);
      const share = shareOf(wanted, have);
      if (share < REPLACES_SHARE) continue;
      const held = numbersOf(`${o.title} ${o.statement}`);
      if (![...numbers].every((n) => held.has(n))) continue;
      if (identifiers.length > 0) {
        const text = `${o.title} ${o.statement} ${o.anchors.join(' ')}`.toLowerCase();
        if (!identifiers.every((i) => text.includes(i))) continue;
      }
      if (shareOf(mine, have) >= SAME_DECISION_SHARE || shareOf(have, mine) >= SAME_DECISION_SHARE) continue;
      const titleShare = shareOf(wanted, contentWords(o.title));
      const better =
        best === null ||
        share > best.share ||
        (share === best.share &&
          (titleShare > best.titleShare ||
            (titleShare === best.titleShare &&
              (o.decidedAt > best.record.decidedAt ||
                (o.decidedAt === best.record.decidedAt && o.id < best.record.id)))));
      if (better) best = { record: o, share, titleShare };
    }
    return best === null ? [] : [{ record: best.record, byContent: true }];
  };
  const targets = new Map<string, Match[]>(all.map((d) => [d.id, target(d)]));
  /** True when the evidence on `d` establishes that it replaced `older`. */
  const established = (d: Decision, older: Decision, byContent: boolean): boolean => {
    if (!d.replacesQuote) return false;
    if (!sameComponent(d, older) && !(byContent && sharesAnchor(d, older))) return false;
    const mine = own.get(d.id);
    if (d.tentative || mine?.status === 'proposed' || mine?.statusNote === 'off-branch') return false;
    // The code says the opposite: the older record names things that are in the code now, the newer names things and none is.
    return !(anyPresent(older) && d.anchors.length > 0 && !anyPresent(d));
  };
  const replacedBy = new Map<string, Decision>(); // older id -> the record that replaces it
  const resolved = new Map<string, string | null>(); // id -> the value `replaces` is stored with
  for (const d of all) {
    const matches = targets.get(d.id) ?? [];
    if (!d.replaces) {
      resolved.set(d.id, null);
      continue;
    }
    const done = matches.filter((m) => {
      // Two records that name each other: only the one whose replacement words come from the later source can stand. With equal or missing times neither does.
      const mutual = (targets.get(m.record.id) ?? []).some((x) => x.record.id === d.id);
      const later = d.replacesAt != null && m.record.replacesAt != null && d.replacesAt > m.record.replacesAt;
      return !(mutual && !later) && established(d, m.record, m.byContent);
    });
    if (done.length === 0) {
      // The older record may be mined in a later pass: keep the stored note (and its quote) until it arrives.
      resolved.set(d.id, d.replaces);
      if (opts.quality) opts.quality.replacementNotEstablished += 1;
      continue;
    }
    resolved.set(d.id, done[0].record.id);
    if (opts.quality) {
      opts.quality.replacementEstablished += 1;
      if (done[0].byContent && !byId.has(d.replaces)) opts.quality.replacementByContent += 1;
    }
    for (const { record: older } of done) {
      const prior = replacedBy.get(older.id);
      const at = d.replacesAt ?? d.decidedAt;
      const priorAt = prior ? (prior.replacesAt ?? prior.decidedAt) : 0;
      if (!prior || at > priorAt || (at === priorAt && d.id < prior.id)) replacedBy.set(older.id, d);
    }
  }
  for (const d of all) {
    const mine = own.get(d.id) as { status: DecisionStatus; statusNote: StatusNote | null };
    const superseded = replacedBy.has(d.id) && mine.statusNote !== 'off-branch';
    store.decisions.setDecisionState(d.id, {
      ...(superseded ? { status: 'superseded' as const, statusNote: null } : mine),
      supersededBy: superseded ? (replacedBy.get(d.id)?.id ?? null) : null,
      replaces: resolved.get(d.id) ?? null,
    });
  }
  const label = (ref: string): string | null => refLabel(store, ref);
  const docs: NewDoc[] = store.decisions.currentDecisions().map((d) => ({
    kind: 'decision',
    source: 'decisions',
    locator: d.id,
    ts: d.decidedAt,
    text: renderDecision(d, label, offBranchOfRecord(store, d, off)),
  }));
  store.docs.replaceSource('decisions', await redactDocs(docs));
}
