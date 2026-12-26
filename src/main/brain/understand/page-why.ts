import type { Store } from '../index/store';
import { MAX_WHY_RECORDS, REPLACED_SENTENCE, WHY_HEADING } from './page-limits';
import { offBranchOfRecord, statusNoteSentence, type Decision } from './decisions';
import type { NoteTree } from './tree';
import type { HistoryLink } from '../model/note';
import { clean } from '../model/text';

// "Why it is this way" is not written by a page's writer. The app builds it, without a model call, from the topic's decision
// records (which the build mines from history and checks against the code in its own stage): records the code confirmed first,
// each a short paragraph (its title, the day it was decided in words when there is one, then the decision and its reason as the miner wrote them, whole); a
// record the code has not confirmed says so in a sentence, and a record another has replaced says that. A record with no reason is not shown:
// the section is about why, and the record stays in the index for history questions. It is built when a page is
// stored and built again whenever the records change later in the build.
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const WHY_SECTION = /^#{1,6}\s*(why it is this way|key decisions)\b/i;
const HEADING = /^#{1,6}\s/;
const BEFORE_WHY = /^#{1,6}\s*(gaps|why not recorded|said in meetings|everyday words)\b/i;

/** A day as people say it: 5 October 2026 (the UTC day). */
const day = (ts: number): string => {
  const d = new Date(ts);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};
const oneLine = (s: string): string => clean(s);
const stop = (s: string): string => (/[.!?]$/.test(s) ? s : `${s}.`);

/** The statuses a page shows, in order: records the code confirmed, then replaced ones as history. Proposed and unconfirmed records are left out. */
const SHOWN: Decision['status'][] = ['implemented', 'superseded'];

/** The words that carry a sentence's meaning: lower-case words of four letters or more. */
const contentWords = (s: string): Set<string> => new Set(s.toLowerCase().match(/\p{L}{4,}/gu) ?? []);
/** A reason whose content words are at least this share inside the statement says what the statement says. */
const REPEAT_SHARE = 0.8;

/** True when the reason adds nothing to the statement: all but a few of its content words are the statement's own. */
function repeatsStatement(statement: string, reason: string): boolean {
  const r = contentWords(reason);
  if (r.size === 0) return true;
  const s = contentWords(statement);
  let shared = 0;
  for (const w of r) if (s.has(w)) shared += 1;
  return shared / r.size >= REPEAT_SHARE;
}

/**
 * The paragraph of the section for a record: its title and the day, the decision and its reason as the miner wrote them, and what the code
 * did or did not confirm. The words are shown whole: the miner writes complete sentences short enough to show, and a record stored
 * longer is shown whole too. A record mined from a code comment may have no date, and then none is shown.
 */
function lineOf(d: Decision, offBranch: string | undefined): string | null {
  const title = oneLine(d.title).replace(/[.\s]+$/, '');
  const said = oneLine(d.statement ?? '');
  // A record that states nothing a reader can use is not shown.
  if (said === '') return null;
  const statement = stop(said);
  const reasonSaid = oneLine(d.reason ?? '');
  // A record with no reason says what was decided and not why, so it does not belong in a section about why; it stays in the index.
  if (reasonSaid === '') return null;
  const reason = !repeatsStatement(statement, reasonSaid) ? stop(reasonSaid) : '';
  const note = statusNoteSentence(d, offBranch);
  const status = d.status === 'implemented' ? '' : REPLACED_SENTENCE;
  const when = d.decidedAt > 0 ? day(d.decidedAt) : '';
  const opening =
    title === '' ? (when ? `Decided ${when}.` : '') : when ? `**${title}** (decided ${when}).` : `**${title}**.`;
  return [opening, statement, reason, status, d.status !== 'implemented' ? (note ?? '') : ''].filter(Boolean).join(' ');
}

/**
 * True when one of the record's anchors falls in the page's own files: an anchor that is the path of one of them, a name defined in them
 * (a bare name, or a qualified name of which every part is defined in them), or the file of the code the record was checked against. The
 * last part of a qualified name alone is not enough: the same method name is defined in many unrelated files. The files a record's commit
 * touched do not count: a commit reaches far beyond the one decision.
 */
function anchoredIn(store: Store, d: Decision, own: ReadonlySet<string>, ownIds: ReadonlySet<number>): boolean {
  if (d.codeFile && own.has(d.codeFile.replaceAll('\\', '/'))) return true;
  const definedHere = (name: string): boolean => {
    const norm = name.toLowerCase().replace(/[_$]/g, '');
    return norm.length > 0 && store.symbols.symbolsByNorm(norm, 20).some((s) => ownIds.has(s.fileId));
  };
  for (const anchor of d.anchors) {
    const path = anchor
      .replaceAll('\\', '/')
      .replace(/^(\.\/)+/, '')
      .trim();
    if (path === '') continue;
    if (own.has(path) || [...own].some((rel) => rel.endsWith(`/${path}`))) return true;
    const parts = path.split(/[./:]|::|#/).filter((x) => x !== '');
    if (definedHere(path) || (parts.length > 0 && parts.every(definedHere))) return true;
  }
  return false;
}

/** The records the section shows for a topic, in order, and the lines that state them. Empty when the topic has none. */
export function whyOfTopic(store: Store, topicId: string): { lines: string[]; ids: string[] } {
  const off = store.docs.offBranchCommits();
  const own = new Set(store.topics.topicFiles(topicId).map((f) => f.rel));
  // Looked up file by file: the whole table read once for each topic holds the main process.
  const ownIds = new Set([...own].flatMap((rel) => store.fileTable.fileIndexId(rel) ?? []));
  const candidates = store.topics
    .decisionsOfTopic(topicId)
    .filter((d) => SHOWN.includes(d.status) && anchoredIn(store, d, own, ownIds))
    .sort(
      (a, b) =>
        SHOWN.indexOf(a.status) - SHOWN.indexOf(b.status) || b.decidedAt - a.decidedAt || a.id.localeCompare(b.id),
    );
  const lines: string[] = [];
  const ids: string[] = [];
  for (const d of candidates) {
    if (lines.length === MAX_WHY_RECORDS) break;
    const line = lineOf(d, offBranchOfRecord(store, d, off));
    if (line === null) continue;
    lines.push(line);
    ids.push(d.id);
  }
  return { lines, ids };
}

/** The page text with its "Why it is this way" section replaced by `lines`, or with none when there are none. Every other line stays. */
export function withWhy(text: string, lines: string[]): string {
  const all = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < all.length; i++) {
    if (WHY_SECTION.test(all[i])) {
      i += 1;
      while (i < all.length && !HEADING.test(all[i])) i += 1;
      i -= 1;
      continue;
    }
    out.push(all[i]);
  }
  if (lines.length > 0) {
    const at = out.findIndex((l) => BEFORE_WHY.test(l));
    const section = [`## ${WHY_HEADING}`, lines.join('\n\n'), ''];
    if (at < 0) out.push('', ...section);
    else out.splice(at, 0, ...section);
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const decisionLinks = (ids: string[]): HistoryLink[] => ids.map((id) => ({ type: 'decision', id }));

/**
 * Builds the why section again for every topic page, from the decision records as they are now, and stores a page whose
 * section changed. `redact` is the build's redaction: the records'
 * words pass through it as the page's own words do. The page's links, snapshot and written date stay as they were.
 */
export async function rebuildWhySections(
  store: Store,
  tree: NoteTree,
  o: { topicIds: string[]; redact: (texts: string[]) => Promise<string[]> },
): Promise<number> {
  let changed = 0;
  for (const id of o.topicIds) {
    const node = tree.node(id);
    if (!node || node.kind === 'system' || node.status !== 'ok') continue;
    const why = whyOfTopic(store, id);
    // The section is joined into the page first; the redactor then runs on the page as it will be stored.
    const [text] = await o.redact([withWhy(node.text, why.lines)]);
    const history = decisionLinks(why.ids);
    if (text === node.text && JSON.stringify(history) === JSON.stringify(node.history)) continue;
    tree.put({ ...node, text, history }, node.updatedAt, { keepSnapshot: true });
    changed += 1;
  }
  return changed;
}
