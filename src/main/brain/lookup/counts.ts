import type { Store } from '../index/store';
import { COUNT_TEXTS } from '../index/store/lookup-rows';
import type { Loaded } from './load';
import { terms } from './words';

// Where the words of a question stand: in code and settings, apart in tests, and how often in the history. Found through the
// words the lookup holds, and counted by reading only the pieces that hold them. The answer passes these lines on as facts,
// so a word is told about only when every piece that could hold it was read, and the line says what was looked at: the code
// and settings read, which holds no text documents. A word that only the history holds is said to be there.

const QUESTION_CHARS = 2_000;
const WORDS = 24;
const BULLETS = 8;
const TEXT_CHARS = 1_500;
/** The most piece text read for one word. A word that would take more stands in so many places that it says nothing. */
const WORD_CHARS = 300_000;
/** A word in more of the product files than this share says nothing; a small project keeps a few. */
const EVERYWHERE = 0.12;
const FEW_FILES = 3;
const FEW_LINES = 8;
const CONVERSATION = ['message', 'action', 'summary', 'title'];
const HISTORY_KINDS = [...CONVERSATION, 'commit', 'memory', 'decision'];

interface Found {
  /** Lines by file. */
  files: Map<string, Array<{ line: number; text: string }>>;
  count: number;
}

type Held = ReadonlyArray<{ rel: string; l0: number; text: string }>;

/** The lines of these pieces that hold the word, or null when its pieces take more reading than one word is given. */
function scan(
  ids: Iterable<number>,
  held: Held,
  t: string,
  room: { left: number },
  files: number,
  read: Map<string, ReadonlySet<string>>,
  indexed: (rel: string) => boolean,
): Found | null {
  /** Whether a run of letters and digits holds the word. A run is read once for all the words of a question. */
  const holds = (run: string): boolean => {
    let own = read.get(run);
    if (!own) read.set(run, (own = new Set(terms(run))));
    return own.has(t);
  };
  const found: Found = { files: new Map(), count: 0 };
  // A stem differs from the word at its last letter at most ("retry", "retri").
  const root = t.slice(0, Math.max(1, t.length - 1));
  for (const id of ids) {
    // In more files than this the word says nothing, and no more of it is read.
    if (found.files.size > files) break;
    if (room.left <= 0) return null;
    const piece = held[id];
    room.left -= piece.text.length;
    // Most of the pieces held for a word have it in what was said about them and not in their text.
    if (!piece.text.toLowerCase().includes(root)) continue;
    for (const [at, line] of piece.text.split('\n').entries()) {
      if (!line.toLowerCase().includes(root)) continue;
      if (!line.match(/[A-Za-z0-9]+/g)?.some((run) => run.toLowerCase().includes(root) && holds(run))) continue;
      let list = found.files.get(piece.rel);
      // A file the index no longer holds is not counted: asked only of a file with a line to tell.
      if (!list && !indexed(piece.rel)) break;
      if (!list) found.files.set(piece.rel, (list = []));
      list.push({ line: piece.l0 + at, text: line.trim().slice(0, 200) });
      found.count++;
    }
  }
  return found;
}

export function countsOf(loaded: Loaded, store: Store, question: string, indexed: (rel: string) => boolean): string {
  const { rank, pieces, tests } = loaded;
  const limit = Math.max(FEW_FILES, rank.files * EVERYWHERE);
  const holding = (t: string): { ids: Int32Array | number[]; inTests: number[] } => {
    const n = rank.post.words.get(t);
    const ids = n === undefined ? [] : rank.post.ids.subarray(rank.post.start[n], rank.post.start[n + 1]);
    return { ids, inTests: tests.post.get(t) ?? [] };
  };

  const asked = new Map<string, { t: string; word: string; own: number } & ReturnType<typeof holding>>();
  for (const word of question.slice(0, QUESTION_CHARS).match(/[A-Za-z][A-Za-z0-9_.-]{2,}/g) ?? []) {
    const own = terms(word);
    for (const t of own) {
      if (asked.has(t) || asked.size >= WORDS) continue;
      asked.set(t, { t, word, own: own.length, ...holding(t) });
    }
  }

  /** A line is put together only when it is one of those told: the history is asked about no other word. */
  const out: Array<{ count: number; text: () => string }> = [];
  const read = new Map<string, ReadonlySet<string>>();
  // The words held by the fewest pieces first.
  const words = [...asked.values()].sort((x, y) => x.ids.length + x.inTests.length - y.ids.length - y.inTests.length);
  for (const { t, word, own, ids, inTests: testIds } of words) {
    const room = { left: WORD_CHARS };
    const found = scan(ids, pieces, t, room, limit, read, indexed);
    if (!found || found.files.size > limit) continue;
    const inTests = scan(testIds, tests.pieces, t, room, Infinity, read, indexed);
    if (!inTests) continue;
    const name = `"${word.toLowerCase().slice(0, 60)}"${own > 1 ? ` (${t})` : ''}`;
    const files = [...found.files].sort((x, y) => y[1].length - x[1].length);
    const testNames = [...inTests.files].sort((x, y) => y[1].length - x[1].length);
    const tail =
      inTests.count === 0
        ? 'in no test'
        : `in tests: ${inTests.count} lines in ${inTests.files.size} files, such as ${testNames
            .slice(0, 3)
            .map((x) => x[0])
            .join(', ')}`;
    const text = (): string => {
      const past = `; ${historyLine(store, word)}`;
      if (found.count === 0) return `- ${name}: in none of the code and settings read; ${tail}${past}`;
      if (found.count <= FEW_LINES)
        return `- ${name}: only on these lines (${tail}${past})\n${files
          .flatMap(([rel, lines]) => lines.map((l) => `  ${rel}:${l.line}: ${l.text}`))
          .join('\n')}`;
      return `- ${name}: ${found.count} lines in ${files.length} code and settings files: ${files
        .slice(0, FEW_LINES)
        .map(([rel, lines]) => `${rel} (${lines.length})`)
        .join(', ')}${files.length > FEW_LINES ? ', ...' : ''}; ${tail}${past}`;
    };
    out.push({ count: found.count, text });
  }
  // The rarest words first: what there is least of says the most.
  out.sort((x, y) => x.count - y.count);
  let text = '';
  for (const line of out.slice(0, BULLETS)) {
    const next = line.text();
    if (text.length + next.length + 1 <= TEXT_CHARS) text += `${text ? '\n' : ''}${next}`;
  }
  return text;
}

/** How often a word stands in the history, by what it stands in: a commit or an entry split over several counts once. */
function historyLine(store: Store, word: string): string {
  // The characters of a word are letters, digits, "_", "." and "-", none of which ends the quoted phrase.
  const found = store.lookup.matchingThings(`"${word.slice(0, 60)}"`, HISTORY_KINDS, CONVERSATION);
  if (!found) return `in more than ${COUNT_TEXTS} texts of the code and history, not counted further`;
  // The conversations are counted as one, under the first of their kinds.
  const n = (kind: string): number => found.get(kind) ?? 0;
  return `in the history: ${n('commit')} commits, ${n(CONVERSATION[0])} conversation entries, ${n('memory')} memory notes, ${n('decision')} decisions`;
}
