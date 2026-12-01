import { clipWords } from '../index/sources/exchanges';
import type { Store } from '../index/store';
import type { Topic } from '../model/topic';
import { sectionsOf } from './tree';
import { clean } from '../model/text';

// The pages of the project notes: one page per functionality. This file holds what the page writer is given about its functionality before it reads
// any code (its own entry: code facts only, no decision records and no history) and the small readers of a stored page. The writer
// itself is in services/notes/build/stage-page.ts; what it hands in is page-text.ts.

export const SUMMARY_CHARS = 300;
/** The most starting-point files and neighbouring functionalities named in an entry. */
const MAX_STARTS = 20;
const MAX_NEIGHBOURS = 8;

const oneLine = (s: string, max: number): string => clipWords(clean(s), max);

/** The Summary section of a page (the lead of a page of the current shape) as one line of at most 300 characters; empty when the page has none. */
export function summaryOf(pageText: string): string {
  const s = sectionsOf(pageText, '').find((x) => x.section.trim().toLowerCase() === 'summary');
  if (!s) return '';
  const text = s.body
    .replace(/\[(?:commit|session|memory|decision):[^\]]*\]/g, '')
    .replace(/\[[^\s[\]]*:[0-9][0-9\-–]*\]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?)])/g, '$1')
    .trim();
  return clipWords(text, SUMMARY_CHARS);
}

/**
 * What the writer is given about its functionality, apart from the code: its title, summary, the phrases people use for it, the
 * functionalities around it and its starting points with the functions where it begins. Code facts only: no decision record, no commit
 * message and no history.
 */
export function functionalityEntry(store: Store, topicId: string): string {
  const t = store.topics.get(topicId);
  if (!t) return '';
  const lines = [`Functionality: ${oneLine(t.title, 80)}`, `Planned summary: ${oneLine(t.summary, 300)}`];
  if (t.aliases.length > 0) lines.push(`Everyday phrases: ${t.aliases.map((a) => oneLine(a, 60)).join('; ')}`);

  const live = (id: string): Topic | undefined => {
    const x = store.topics.get(id);
    return x && x.status !== 'dropped' ? x : undefined;
  };
  const edges = store.topics.topicEdges(topicId);
  const named = (list: string[]): string =>
    [...new Set(list)]
      .filter((id) => id !== topicId)
      .map(live)
      .filter((x): x is Topic => x !== undefined)
      .slice(0, MAX_NEIGHBOURS)
      .map((x) => oneLine(x.title, 80))
      .join('; ');
  const groups: Array<[string, string]> = [
    ['Part of', named(t.parent ? [t.parent] : [])],
    ['Depends on', named(edges.filter((e) => e.kind === 'depends-on' && e.src === topicId).map((e) => e.dst))],
    ['Depended on by', named(edges.filter((e) => e.kind === 'depends-on' && e.dst === topicId).map((e) => e.src))],
    ['Related to', named(edges.filter((e) => e.kind === 'related').map((e) => (e.src === topicId ? e.dst : e.src)))],
  ];
  for (const [name, list] of groups) if (list !== '') lines.push(`${name}: ${list}`);

  const rows = new Map(store.fileTable.fileIndexRows().map((r) => [r.rel, r] as const));
  const entry = store.topics.topicFiles(topicId).filter((f) => f.role === 'entry');
  if (entry.length > 0) {
    lines.push('Starting points (where it begins):');
    for (const f of entry.slice(0, MAX_STARTS)) {
      const row = rows.get(f.rel);
      const size = row ? ` (${row.lines} lines)` : '';
      const starts = (f.starts ?? []).length > 0 ? `: ${(f.starts ?? []).map((s) => oneLine(s, 120)).join(', ')}` : '';
      lines.push(`- ${oneLine(f.rel, 400)}${size}${starts}`);
    }
    if (entry.length > MAX_STARTS) lines.push(`- and ${entry.length - MAX_STARTS} more starting-point files`);
  }
  return lines.join('\n');
}
