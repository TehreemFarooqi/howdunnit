import { createHash } from 'node:crypto';
import {
  codeBelow,
  codeRef,
  commentLineSet,
  commentText,
  findCommentBlocks,
  implRef,
  isCandidate,
  scanOptionsOf,
} from './code-comments';
import { DECISION_RULES_VERSION } from './decisions';
import { clipWords, typedText, type Exchange } from '../index/sources/exchanges';
import { parseCommitHead } from '../index/commit-branch';
import type { Store } from '../index/store';
import type { Episode } from '../model/episode';
import { hasWholeWords, topicNames } from './map';
import { rankedCodeFiles } from './important-files';

export const EPISODE_CHARS = 24_000;
/** The cut of each prompt and reply shown in a discussion episode. */
export const EXCHANGE_TEXT_CHARS = 1_500;
/** Exchanges in one discussion run, the most characters it holds, and the signal a run needs to become an episode. */
export const DISCUSSION_EXCHANGES = 8;
export const DISCUSSION_CHARS = 12_000;
export const DISCUSSION_MIN_SIGNAL = 3;
/** A commit whose message body is shorter than this is read with others; the number of such commits in one episode. */
export const SHORT_BODY_CHARS = 200;
export const COMMIT_GROUP = 20;
/** Names of touched files shown with one commit, and with each commit of a group. */
export const COMMIT_FILES_SHOWN = 40;
const GROUP_FILES_SHOWN = 10;
const MESSAGE_SHOW_CHARS = 4_000;

const cueRegex = (w: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/-/g, '[- ]?')}(?![\\p{L}\\p{N}])`, 'iu');

const CUES = [
  'because',
  'instead',
  'rather than',
  'trade-off',
  'decide',
  'chose',
  'choose',
  'prefer',
  "don't",
  'never',
  'always',
  'revert',
  'drop',
  'keep',
  'switch',
  'replace',
  'alternative',
  'why',
].map(cueRegex);

/** What the developer asks for. Counted only in a prompt, at the weight of the other prompt cues. */
const DIRECTIVES = [
  'should',
  "shouldn't",
  'must',
  'need\\s+to',
  "let's",
  'we\\s+want',
  "don't\\s+want",
  'make\\s+sure',
].map((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w}(?![\\p{L}\\p{N}${w === 'should' ? "'" : ''}])`, 'iu'));
const FLAG_SIGNAL = new Set(['choice', 'plan-approved', 'plan-rejected']);

const countMatches = (list: RegExp[], text: string): number => {
  const t = text.replace(/[‘’]/g, "'");
  return list.filter((re) => re.test(t)).length;
};

/** 2 for each cue word or directive the developer typed in the prompt (pasted material does not count), 1 for each cue word in the reply, 5 for each choice or plan flag. */
export function exchangeSignal(e: Pick<Exchange, 'userText' | 'replyText' | 'flags'>): number {
  const typed = typedText(e);
  return (
    2 * (countMatches(CUES, typed) + countMatches(DIRECTIVES, typed)) +
    countMatches(CUES, e.replyText) +
    5 * e.flags.filter((f) => FLAG_SIGNAL.has(f)).length
  );
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const day = (ts: number): string => new Date(ts).toISOString().slice(0, 10);

type StoredExchange = Exchange & { id: number };

/** The exchange as the model reads it. Each part is cut to `cap` characters; the ref keeps the stored text. */
function exchangeBlock(e: StoredExchange, cap: number): string {
  const flags = e.flags.length ? ` (flags: ${e.flags.join(', ')})` : '';
  return `[exchange:${e.userLocator}] ${day(e.ts)}${flags}\nUser: ${clipWords(e.userText, cap)}\nAssistant: ${e.replyText ? clipWords(e.replyText, cap) : '(no visible reply)'}`;
}

/** The exchange's stored prompt and reply: the text a quote has to come from. */
const exchangeSource = (e: StoredExchange): string => `${e.userText}\n${e.replyText}`;

/** The two parts of an exchange for each of `list`, by ref. */
function exchangeParts(list: StoredExchange[]): Record<string, { prompt: string; reply: string }> {
  return Object.fromEntries(
    list.map((e) => [`exchange:${e.userLocator}`, { prompt: typedText(e).trim(), reply: e.replyText }]),
  );
}

function finish(
  id: string,
  kind: Episode['kind'],
  ts: number,
  signal: number,
  text: string,
  refs: Record<string, string>,
  files: string[],
  parts?: Episode['parts'],
  refTimes?: Record<string, number>,
): Episode {
  const clipped = text.length > EPISODE_CHARS ? text.slice(0, EPISODE_CHARS) : text;
  return {
    id,
    kind,
    ts,
    signal,
    text: clipped,
    refs,
    ...(parts && Object.keys(parts).length ? { parts } : {}),
    ...(refTimes ? { refTimes } : {}),
    hash: sha256(clipped),
    files,
  };
}

// Commits no person wrote a decision into: a skipped commit is never read, so each rule is narrow. They stay in the word search.
const BOT_MARK = /dependabot\[bot\]|renovate\[bot\]|Signed-off-by: dependabot/;
/** A mark alone says nothing, as a person's change may name a bot: it counts with a subject that says what the bot did. */
const BOT_VERB = /^(\w+(\([^)]*\))?!?: )?(bumps?|update) /i;
/** A change to the dependencies, by its scope. The verb is what a fix a person made under the same scope does not have. */
const DEPS_SUBJECT = /^\w+\((deps|deps-dev)\)!?: (bumps?|update) /i;
/** "Update dependency <one word> to <version or digest>", as the update bots word it, with nothing after but their suffixes. */
const UPDATE_SUBJECT =
  /^Update (dependency|module|docker tag) \S+ to (["'`]?[\^~]?(v?\d+(\.\d+)*([-+][\w.]+)?|[0-9a-f]{7,64}|sha256:[0-9a-f]+)["'`]?)( \([^)]*\))*$/i;
/** "Bump <one word> from <version> to <version>". A version has a dot, so "Bump retries from 3 to 5" is a person's change. */
const DEPENDENCY_BUMP =
  /^((chore|build)(\([^)]*\))?: )?bumps? \S+ from v?\d+(\.\d+)+\S* to v?\d+(\.\d+)+\S*( in \S+)?( \(#\d+\))?$/i;
/** Only the word release and a version, with an optional chore prefix or brackets. */
const RELEASE = /^(chore(\([^)]*\))?: )?[[(]?release[\])]? [[(]?v?\d+(\.\d+)+(-[\w.]+)?[\])]?( \(#\d+\))?$/i;
const RELEASE_SCOPE = /^chore\(release\): v?\d+(\.\d+)+(-[\w.]+)?( \(#\d+\))?$/i;

/** True for a commit of an update bot or of a release. */
function isRoutineCommit({ subject, text }: CommitMessage): boolean {
  return (
    (BOT_MARK.test(text) && BOT_VERB.test(subject)) ||
    DEPS_SUBJECT.test(subject) ||
    UPDATE_SUBJECT.test(subject) ||
    DEPENDENCY_BUMP.test(subject) ||
    RELEASE.test(subject) ||
    RELEASE_SCOPE.test(subject)
  );
}

interface CommitMessage {
  subject: string;
  /** The whole message: subject, blank line, body. */
  text: string;
  hasBody: boolean;
  /** The body alone, trimmed. */
  body: string;
}

/** A commit's message from its stored documents (a long one is split in several, each starting with the same head line). */
function commitMessage(store: Store, sha: string): CommitMessage | undefined {
  const docs = store.docs.docsByLocator('git', sha).filter((d) => d.kind === 'commit');
  if (docs.length === 0) return undefined;
  const head = docs[0].text.split('\n')[0];
  const subject = parseCommitHead(head)?.subject ?? head;
  const bodyOf = (text: string): string => {
    const i = text.indexOf('\n');
    return i < 0 ? '' : text.slice(i + 1);
  };
  const body = docs
    .map((d) => bodyOf(d.text))
    .filter(Boolean)
    .join('\n\n')
    .trim();
  return { subject, text: body ? `${subject}\n\n${body}` : subject, hasBody: body.length > 0, body };
}

function commitEpisodes(store: Store): Episode[] {
  const out: Episode[] = [];
  const short: Array<{ sha: string; ts: number; files: string[]; msg: CommitMessage }> = [];
  for (const c of store.history.commitsWithFiles()) {
    const msg = commitMessage(store, c.sha);
    if (!msg || isRoutineCommit(msg)) continue;
    if (msg.body.length < SHORT_BODY_CHARS) {
      short.push({ ...c, msg });
      continue;
    }
    const sha7 = c.sha.slice(0, 7);
    const head = [`Commit ${sha7} (${day(c.ts)}) [commit:${sha7}]`, clipWords(msg.text, MESSAGE_SHOW_CHARS)];
    const files = c.files.slice(0, COMMIT_FILES_SHOWN);
    if (files.length)
      head.push(
        `Files changed (${c.files.length}):\n${files.map((f) => `- ${f}`).join('\n')}${c.files.length > files.length ? '\n- ...' : ''}`,
      );
    out.push(
      finish(
        `commit:${c.sha}`,
        'commit',
        c.ts,
        2,
        head.join('\n\n'),
        { [`commit:${sha7}`]: msg.text },
        files,
        undefined,
        { [`commit:${sha7}`]: c.ts },
      ),
    );
  }
  // A short message says little alone: such commits are read together, oldest first, COMMIT_GROUP to an episode.
  short.sort((a, b) => a.ts - b.ts || a.sha.localeCompare(b.sha));
  for (let at = 0; at < short.length; at += COMMIT_GROUP) {
    const group = short.slice(at, at + COMMIT_GROUP);
    const refs: Record<string, string> = {};
    const refTimes: Record<string, number> = {};
    const refFiles: Record<string, string[]> = {};
    const blocks = group.map((c) => {
      const sha7 = c.sha.slice(0, 7);
      refs[`commit:${sha7}`] = c.msg.text;
      refTimes[`commit:${sha7}`] = c.ts;
      refFiles[`commit:${sha7}`] = c.files.slice(0, COMMIT_FILES_SHOWN);
      const files = c.files.slice(0, GROUP_FILES_SHOWN);
      const names = files.length ? `\nFiles: ${files.join(', ')}${c.files.length > files.length ? ', ...' : ''}` : '';
      return `Commit ${sha7} (${day(c.ts)}) [commit:${sha7}]\n${clipWords(c.msg.text, MESSAGE_SHOW_CHARS)}${names}`;
    });
    const files = [...new Set(group.flatMap((c) => c.files))].slice(0, COMMIT_FILES_SHOWN);
    out.push({
      ...finish(
        `commits:${group[0].sha}`,
        'commit',
        group[group.length - 1].ts,
        0,
        blocks.join('\n\n'),
        refs,
        files,
        undefined,
        refTimes,
      ),
      refFiles,
    });
  }
  return out;
}

/** An exchange block's length as it is joined into an episode's text. */
const blockLength = (e: StoredExchange): number => exchangeBlock(e, EXCHANGE_TEXT_CHARS).length + 2;

/**
 * Every exchange of every included session, in order, in runs of up to DISCUSSION_EXCHANGES exchanges and
 * DISCUSSION_CHARS characters. A run is an episode when its signal reaches the threshold; no exchange is left out of
 * the runs for any other reason.
 */
function discussionEpisodes(store: Store): Episode[] {
  const out: Episode[] = [];
  for (const session of store.history.includedSessionIds()) {
    let run: StoredExchange[] = [];
    let chars = 0;
    const flush = (): void => {
      const chunk = run;
      run = [];
      chars = 0;
      if (chunk.length === 0) return;
      const signal = chunk.reduce((n, e) => n + exchangeSignal(e), 0);
      if (signal < DISCUSSION_MIN_SIGNAL) return;
      const refs: Record<string, string> = {};
      const refTimes: Record<string, number> = {};
      for (const e of chunk) {
        refs[`exchange:${e.userLocator}`] = exchangeSource(e);
        refTimes[`exchange:${e.userLocator}`] = e.ts;
      }
      const text = `Discussion in session ${session}, ${day(chunk[0].ts)}\n\n${chunk.map((e) => exchangeBlock(e, EXCHANGE_TEXT_CHARS)).join('\n\n')}`;
      out.push(
        finish(
          `disc:${session}:${chunk[0].seq}`,
          'discussion',
          chunk[chunk.length - 1].ts,
          signal,
          text,
          refs,
          [],
          exchangeParts(chunk),
          refTimes,
        ),
      );
    };
    for (const e of store.history.exchangesOf(session)) {
      const len = blockLength(e);
      if (run.length > 0 && (run.length === DISCUSSION_EXCHANGES || chars + len > DISCUSSION_CHARS)) flush();
      run.push(e);
      chars += len;
    }
    flush();
  }
  return out;
}

function memoryEpisodes(store: Store): Episode[] {
  return store.history
    .memoryNotes()
    .map((n) =>
      finish(
        `memory:${n.name}`,
        'memory',
        n.ts,
        4,
        `Memory note ${n.name} (${day(n.ts)}) [memory:${n.name}]\n\n${n.text}`,
        { [`memory:${n.name}`]: n.text },
        [],
        undefined,
        { [`memory:${n.name}`]: n.ts },
      ),
    );
}

/** The most characters of one code episode. */
export const CODE_EPISODE_CHARS = 12_000;
/** The most candidate comment blocks one code episode holds; a file with more gives several episodes. */
export const CODE_EPISODE_COMMENTS = 5;
/** A candidate comment is worth this much signal. */
const CODE_BLOCK_SIGNAL = 3;

/** The files whose comments are read: those a topic claims as entry or core, or with no map the top share of the code files by rank. */
function scannedFiles(store: Store): string[] {
  const topics = store.topics.all().filter((t) => t.status !== 'dropped');
  const rows = store.fileTable.fileIndexRows();
  if (topics.length === 0) {
    const ranked = rankedCodeFiles(rows);
    return ranked.slice(0, Math.ceil(ranked.length * TOP_FILE_SHARE)).map((r) => r.rel);
  }
  const claimed = new Set<string>();
  for (const t of topics) for (const f of store.topics.topicFiles(t.id)) if (f.role !== 'support') claimed.add(f.rel);
  return rows.filter((r) => claimed.has(r.rel) && r.role !== 'other').map((r) => r.rel);
}

/**
 * The rationale comments of one file, with the code under each, as episodes of at most CODE_EPISODE_COMMENTS candidate
 * blocks each, in file order: a file with many reasons in its comments is read in pieces, so no piece asks a model for
 * more records than it can return. The first piece has the id `code:<file>`; the others add the line of their first block.
 * Comments are read from the index's stored text (no file is opened). A comment of at least 120 characters with a cue is
 * shown, largest first while the episode fits, with up to 40 lines of the code after it (comment lines left out). Empty
 * when the file holds no such comment.
 */
function codeEpisodesOf(store: Store, rel: string): Episode[] {
  const file = store.fileTable.indexedFile(rel);
  if (!file) return [];
  const scan = scanOptionsOf(file.row);
  const all = findCommentBlocks(file.lines, scan);
  const blocks = all.filter((b) => isCandidate(b.text)).sort((x, y) => x.start - y.start);
  if (blocks.length === 0) return [];
  const commentLines = commentLineSet(file.lines, all, scan);
  // A comment is as old as the code it was read from: the file's last commit in the index. The file's modified time is when it was
  // checked out, which says nothing about when the choice was made. With no commit in the index the records have no date (0).
  const dated = store.docs.lastCommitTs(rel) ?? 0;
  const out: Episode[] = [];
  for (let from = 0; from < blocks.length; from += CODE_EPISODE_COMMENTS) {
    const piece = blocks.slice(from, from + CODE_EPISODE_COMMENTS);
    // The file's modified day is left out of the text, so the same comments over the same code hash the same on any day.
    const head = `Code comments in ${rel}. Each comment says what the developer meant when it was written and may be out of date; the code under it is what the file holds now.`;
    const parts: string[] = [head];
    const refs: Record<string, string> = {};
    let used = head.length;
    for (const b of [...piece].sort((x, y) => y.text.length - x.text.length || x.start - y.start)) {
      const comment = commentText(b);
      const cRef = codeRef(rel, b.start, b.end);
      const below = codeBelow(file.lines, commentLines, b.end);
      const iRef = below ? implRef(rel, below.from, below.to) : null;
      const part = `[${cRef}]\n${comment}${below && iRef ? `\nCode under it [${iRef}]:\n${below.text}` : ''}`;
      if (used + part.length + 2 > CODE_EPISODE_CHARS) continue;
      parts.push(part);
      used += part.length + 2;
      refs[cRef] = comment;
      if (below && iRef) refs[iRef] = below.text;
    }
    if (Object.keys(refs).length === 0) continue;
    const refTimes = Object.fromEntries(Object.keys(refs).map((k) => [k, dated]));
    const id = from === 0 ? `code:${rel}` : `code:${rel}:${piece[0].start}`;
    out.push(
      finish(id, 'code', dated, CODE_BLOCK_SIGNAL * piece.length, parts.join('\n\n'), refs, [rel], undefined, refTimes),
    );
  }
  return out;
}

function codeEpisodes(store: Store): Episode[] {
  return scannedFiles(store).flatMap((rel) => codeEpisodesOf(store, rel));
}

/**
 * The code pieces of `rel` that were mined or hold records but are not among the file's pieces now: after an edit a piece's
 * id (it carries the line of its first block) or the grouping changes, and the old piece's records would otherwise stay beside the
 * re-read ones as a second record of the same choice.
 */
export function staleCodeEpisodeIds(store: Store, rel: string): string[] {
  const current = new Set(codeEpisodesOf(store, rel).map((e) => e.id));
  const base = `code:${rel}`;
  return store.decisions
    .knownEpisodeIds()
    .filter(
      (id) =>
        !current.has(id) && (id === base || (id.startsWith(`${base}:`) && /^\d+$/.test(id.slice(base.length + 1)))),
    );
}

/** Every piece of history and rationale comment the index holds now, mined or not, in no particular order. */
export function allEpisodes(store: Store): Episode[] {
  return [...commitEpisodes(store), ...discussionEpisodes(store), ...memoryEpisodes(store), ...codeEpisodes(store)];
}

/** An episode with the tier that says how soon it is read: 1 touches an important topic, 2 any other topic, 3 no topic. */
export type TieredEpisode = Episode & { tier: 1 | 2 | 3 };

/** With no map: an episode is tier 1 when one of its files is in this share of the code files, ranked as the map digest ranks them. */
export const TOP_FILE_SHARE = 0.3;
/** A topic of at least this importance puts its episodes in tier 1. */
const IMPORTANT_TOPIC = 4;

/**
 * Tiers each episode from what the index holds; no model is called. With a map, an episode touches a topic when one of its
 * files is one of the topic's files, or the topic's title or an alias of at least 4 characters is in its text as whole
 * words (any case). Without one, tier 1 is a file in the top share of the code files by rank, and every other episode is
 * tier 3.
 */
function tierAll(store: Store, episodes: Episode[]): TieredEpisode[] {
  const topics = store.topics.all().filter((t) => t.status !== 'dropped');
  if (topics.length === 0) {
    const ranked = rankedCodeFiles(store.fileTable.fileIndexRows());
    const top = new Set(ranked.slice(0, Math.ceil(ranked.length * TOP_FILE_SHARE)).map((r) => r.rel));
    return episodes.map((e) => ({ ...e, tier: e.files.some((f) => top.has(f)) ? 1 : 3 }));
  }
  const byFile = new Map<string, number[]>();
  const names = topics.map((t) => topicNames(t));
  topics.forEach((t, i) => {
    for (const f of store.topics.topicFiles(t.id)) byFile.set(f.rel, [...(byFile.get(f.rel) ?? []), i]);
  });
  return episodes.map((e) => {
    let best = 0;
    let touched = false;
    for (const f of e.files) {
      for (const i of byFile.get(f) ?? []) {
        touched = true;
        best = Math.max(best, topics[i].importance);
      }
    }
    // The text scan can only change the tier while no important topic is touched yet.
    if (best < IMPORTANT_TOPIC) {
      const text = e.text.toLowerCase();
      topics.forEach((t, i) => {
        if (!names[i].some((n) => hasWholeWords(text, n))) return;
        touched = true;
        best = Math.max(best, t.importance);
      });
    }
    return { ...e, tier: best >= IMPORTANT_TOPIC ? 1 : touched ? 2 : 3 };
  });
}

/** Failed tries (same text, same rules) after which an episode is left out of the pass. */
export const MAX_EPISODE_FAILED_TRIES = 2;

/**
 * The pieces of history not yet mined, or mined under different text, in the order they are read: tier, then highest
 * signal, then newest, then id. An episode that failed once under its present text and the present rules comes after every
 * episode not yet tried; one that failed twice is left out (counted in `leftOut`). A new text or rules version makes it untried again.
 */
export function episodePlan(store: Store): { episodes: TieredEpisode[]; leftOut: number } {
  const mined = store.decisions.minedEpisodes();
  const rules = store.decisions.minedEpisodeRules();
  const failed = store.decisions.failedEpisodes();
  // An episode mined under older rules is mined again, even with its text unchanged: its records were made by looser checks.
  const unmined = allEpisodes(store).filter(
    (e) => mined.get(e.id) !== e.hash || (rules.get(e.id) ?? 0) < DECISION_RULES_VERSION,
  );
  const triesOf = (e: Episode): number => {
    const f = failed.get(e.id);
    return f && f.hash === e.hash && f.rules === DECISION_RULES_VERSION ? f.tries : 0;
  };
  const candidates = unmined.filter((e) => triesOf(e) < MAX_EPISODE_FAILED_TRIES);
  const ordered = tierAll(store, candidates).sort(
    (a, b) =>
      Number(triesOf(a) > 0) - Number(triesOf(b) > 0) ||
      a.tier - b.tier ||
      b.signal - a.signal ||
      b.ts - a.ts ||
      a.id.localeCompare(b.id),
  );
  return { episodes: ordered, leftOut: unmined.length - candidates.length };
}

/** The pieces of history to read, in order (see `episodePlan`). */
export function buildEpisodes(store: Store): TieredEpisode[] {
  return episodePlan(store).episodes;
}
