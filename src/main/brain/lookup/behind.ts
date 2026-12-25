import { parseCommitHead } from '../index/commit-branch';
import type { Store } from '../index/store';
import type { Decision } from '../model/decision';
import { ROUTINE, type Loaded } from './load';
import { idf } from './rank';
import { terms } from './words';

// What was changed and decided about the lines that are shown: the commits that last changed them and the recorded decisions
// about their files. Commit messages and records are text of the project and of a model: each is cut before it is searched.

/**
 * A line that names people has nothing to do with any question: these trailers always, and any other "...-by:" or "cc:" at
 * the start of a line when an address in angle brackets follows, without which it is the commit's own text.
 */
const NAMES_PEOPLE =
  /^\s*(signed-off-by|co-authored-by|reviewed-by|acked-by|tested-by|reported-by):|^\s*(?:(?:[a-z]+-)+by|cc):[^\n]*<[^<>\s@]+@[^<>\s]+>/i;
const QUESTION_CHARS = 2_000;
const SHOWN = 80;
const COMMITS = 4;
const DECISIONS = 5;
const TEXT_CHARS = 2_000;
/** A commit that changed more files than this is not told about single lines. */
const WIDE = 30;
/** The most of a commit's documents that is read, and of its message that is told. */
const BODY_CHARS = 4_000;
const SAID_CHARS = 350;

export interface Span {
  rel: string;
  l0: number;
  l1: number;
}

const flat = (text: string, n: number): string => {
  const t = text.slice(0, BODY_CHARS).replace(/\s+/g, ' ').trim();
  return t.length <= n ? t : `${t.slice(0, n)} ...`;
};

interface Commit {
  sha: string;
  date: string;
  subject: string;
  body: string;
  at: Span[];
  /** The place in the shown list of the first piece it changed. */
  rank: number;
  score: number;
}

/** One line about a commit or a decision, and which it is, so that it can be cited. */
export type Told = { text: string } & ({ commit: string } | { decision: Decision });

export function behindOf(loaded: Loaded, store: Store, question: string, shown: readonly Span[]): Told[] {
  const asked = new Set(terms(question.slice(0, QUESTION_CHARS)));
  const { rank: index } = loaded;
  const rarity = (t: string): number => {
    const n = index.post.words.get(t);
    return idf(index.size, n === undefined ? 0 : index.post.start[n + 1] - index.post.start[n]);
  };
  /** How much of the question's rarer words a text holds. */
  const fit = (text: string): number => {
    const held = new Set(terms(text));
    let sum = 0;
    for (const t of asked) if (held.has(t)) sum += rarity(t);
    return sum;
  };

  const bySha = new Map<string, Array<{ at: Span; rank: number }>>();
  const runs = new Map<string, Array<{ l0: number; l1: number; sha: string }>>();
  for (const [rank, span] of shown.slice(0, SHOWN).entries()) {
    let own = runs.get(span.rel);
    if (!own) {
      // The lines of an earlier content are other lines.
      const hash = store.files.fileHash(span.rel) ?? '';
      own = store.lineCommits.ofFile(span.rel).filter((r) => r.hash === hash);
      runs.set(span.rel, own);
    }
    for (const r of own) {
      if (r.l0 > span.l1 || r.l1 < span.l0) continue;
      let list = bySha.get(r.sha);
      if (!list) bySha.set(r.sha, (list = []));
      list.push({ rank, at: { rel: span.rel, l0: Math.max(r.l0, span.l0), l1: Math.min(r.l1, span.l1) } });
    }
  }

  const commits: Commit[] = [];
  for (const [sha, held] of bySha) {
    const docs = store.docs.docsByLocator('git', sha);
    const head = docs.length > 0 ? parseCommitHead(docs[0].text.slice(0, 600).split('\n', 1)[0]) : undefined;
    if (!head || ROUTINE.test(head.subject) || store.docs.commitFiles(sha).length > WIDE) continue;
    let body = '';
    for (const d of docs) {
      if (body.length >= BODY_CHARS) break;
      body += `${d.text.slice(d.text.indexOf('\n') < 0 ? d.text.length : d.text.indexOf('\n') + 1, BODY_CHARS)}\n`;
    }
    body = body
      .slice(0, BODY_CHARS)
      .split('\n')
      .filter((l) => !NAMES_PEOPLE.test(l))
      .join('\n');
    const rank = held[0].rank;
    commits.push({
      sha,
      date: head.date ?? '',
      subject: flat(head.subject, 200),
      body,
      at: held.map((h) => h.at),
      rank,
      score:
        fit(`${head.subject} ${head.subject} ${body.slice(0, 800)}`) / Math.sqrt(1 + (loaded.runs.get(sha) ?? 0) / 20) +
        3 / (1 + rank),
    });
  }

  const where = (spans: readonly Span[]): string =>
    [...new Set(spans.map((s) => `${s.rel}:${s.l0}-${s.l1}`))].slice(0, 3).join(', ');
  const top = commits.sort((x, y) => y.score - x.score || (x.date < y.date ? 1 : -1)).slice(0, COMMITS);
  const lines: Told[] = top
    .sort((x, y) => (x.date < y.date ? -1 : 1))
    .map((c) => {
      const why = flat(c.body, SAID_CHARS);
      const said = why ? `. It says: ${why}` : '';
      return {
        commit: c.sha,
        text: `- ${c.date}, commit ${c.sha.slice(0, 7)} "${c.subject}" last changed ${where(c.at)}${said}`,
      };
    });

  lines.push(...decisionLines(store, shown.slice(0, SHOWN), bySha, fit));
  const told: Told[] = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.text.length + 1 > TEXT_CHARS) continue;
    used += line.text.length + 1;
    told.push(line);
  }
  return told;
}

/** The decisions recorded about a shown file, or with a commit that changed a shown line among their evidence. */
function decisionLines(
  store: Store,
  shown: readonly Span[],
  shas: ReadonlyMap<string, unknown>,
  fit: (text: string) => number,
): Told[] {
  const rels = [...new Set(shown.map((s) => s.rel))];
  const found = new Map<string, { d: Decision; rels: string[] }>();
  const add = (d: Decision, rel?: string): void => {
    const o = found.get(d.id) ?? { d, rels: [] };
    if (rel && !o.rels.includes(rel)) o.rels.push(rel);
    found.set(d.id, o);
  };
  for (const rel of rels) for (const d of store.decisions.decisionsForFile(rel, DECISIONS)) add(d, rel);
  const short = new Set([...shas.keys()].map((s) => s.slice(0, 7)));
  for (const d of store.decisions.currentDecisions())
    if (d.evidence.some((e) => e.ref.startsWith('commit:') && short.has(e.ref.slice(7, 14)))) add(d);
  return [...found.values()]
    .sort((x, y) => fit(y.d.title.slice(0, 200)) - fit(x.d.title.slice(0, 200)) || y.d.decidedAt - x.d.decidedAt)
    .slice(0, DECISIONS)
    .map(({ d, rels: at }) => {
      const old = d.status === 'superseded' ? ' (replaced since)' : '';
      const about =
        at.length > 0 ? ` is about ${at.slice(0, 3).join(', ')}` : ' came with a commit that changed these lines';
      return { decision: d, text: `- the recorded decision "${flat(d.title, 200)}"${old}${about}` };
    });
}
