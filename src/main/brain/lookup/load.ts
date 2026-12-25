import { declinedIds } from '../understand/guide/kept';
import { parseCommitHead } from '../index/commit-branch';
import { isTestFile } from '../index/pieces/product';
import type { Store } from '../index/store';
import { textHash } from '../index/store';
import type { Entry } from '../model/entry';
import type { GuidePassage } from '../model/guide';
import type { StoredPiece } from '../model/piece';
import { namedFiles } from '../understand/guide/anchors';
import { addDeclared, addEndings, fileFinder } from '../understand/guide/citations';
import { cutChapter } from '../understand/guide/passages';
import { withWhy } from '../understand/page-why';
import { EMBED_MODEL } from '../embed/embedder';
import { Links, MAX_COMMIT_FILES, type LinkInput, type LinkSymbol } from './links';
import { countWords, passageIndex, passageText, type Counted, type PassageIndex } from './passages';
import { DIM, FIELDS, wordWeight, type Postings, type RankIndex } from './rank';
import type { Slicer } from './slicer';
import { terms, wordsAndPairs } from './words';

// Reads what a lookup holds out of the index, in small turns: the pieces, what was written about them, their vectors, the
// links between them and the passages of the guide. All of it is text of project files and model replies about them, so what
// is searched is cut where it is read.

/** The most of a piece that is searched and linked: only a minified line makes a piece longer. */
export const PIECE_CHARS = 8_000;
/** The most of the sentences, or of the questions, of one piece that is counted. */
const SAID_CHARS = 20_000;
const SLICE = 500;
/** Vectors read in one turn. */
const VECTORS = 100;
const PATH_FIELD = 2;
const BLOCK_BITS = 18;
const BLOCK = 1 << BLOCK_BITS;
/** Commits of routine upkeep touch files that have nothing to do with each other. */
export const ROUTINE =
  /^(chore|build|bump|release|prepare|\[?release|update (dependency|module|docker|all)|fix\(deps\)|merge)\b|\(deps\)|dependabot|renovate/i;
const SETTINGS_NOTE = 'settings';
const SYSTEM_NOTE = 'system';

export interface LoadedPiece {
  rel: string;
  l0: number;
  l1: number;
  kind: 'code' | 'config';
  names: string[];
  scope: string;
  text: string;
}

/** A sentence, or one of its questions: where it points and the sentence about that place. */
export interface LoadedKey {
  rel: string;
  l0: number;
  l1: number;
  says: string;
}

export interface Loaded {
  pieces: LoadedPiece[];
  rank: RankIndex;
  /** As `rank.keyVectors`; `vector` is false for one that has none. */
  keys: Array<LoadedKey & { vector: boolean }>;
  links: Links;
  /** How many runs of lines in the whole project each commit last changed. */
  runs: ReadonlyMap<string, number>;
  guide: PassageIndex;
  /** The pieces of test code and, for each word, those that hold it: counted, never looked up. */
  tests: TestPieces;
}

interface TestPieces {
  pieces: Array<{ rel: string; l0: number; text: string }>;
  post: Map<string, number[]>;
}

/** The pages of rows of a query that goes on after the last one read. */
async function eachRow<T, K>(
  slicer: Slicer,
  from: K,
  read: (after: K) => T[],
  key: (row: T) => K,
  use: (row: T) => void,
): Promise<void> {
  for (let after = from; ;) {
    const rows = read(after);
    if (!rows.length) return;
    for (const row of rows) use(row);
    after = key(rows[rows.length - 1]);
    await slicer.pause();
  }
}

interface Project {
  files: Array<{ id: number; rel: string; hash: string }>;
  pieces: LoadedPiece[];
  hashes: string[];
  filePieces: Map<string, [number, number]>;
  symbols: LinkSymbol[];
  methods: Array<{ rel: string; line: number; name: string; owner: string }>;
  lineCommits: Map<string, Array<{ l0: number; l1: number; sha: string }>>;
  declared: Map<string, Set<string>>;
  endings: Map<string, string[]>;
  tests: TestPieces;
}

/** A piece with nothing but a bracket or two says nothing. */
const saysSomething = (p: StoredPiece): boolean => p.text.trim().length > 2;

async function readProject(store: Store, slicer: Slicer): Promise<Project> {
  const project: Project = {
    files: [],
    pieces: [],
    hashes: [],
    filePieces: new Map(),
    symbols: [],
    methods: [],
    lineCommits: new Map(),
    declared: new Map(),
    endings: new Map(),
    tests: { pieces: [], post: new Map() },
  };
  await eachRow(
    slicer,
    '',
    (after) => store.lookup.files(after, SLICE),
    (f) => f.rel,
    (f) => project.files.push(f),
  );
  // By the path as the code compares it, which is the order every tie is broken in.
  project.files.sort((x, y) => (x.rel < y.rel ? -1 : x.rel > y.rel ? 1 : 0));
  for (const file of project.files) {
    const { rel } = file;
    await slicer.pause();
    addEndings(project.endings, rel);
    const from = project.pieces.length;
    for (const p of store.lookup.pieces(file.id, rel)) {
      if (!saysSomething(p)) continue;
      project.hashes.push(p.hash);
      project.pieces.push({
        rel,
        l0: p.l0,
        l1: p.l1,
        kind: p.kind as LoadedPiece['kind'],
        names: p.names,
        scope: p.scope,
        text: p.text.slice(0, PIECE_CHARS),
      });
    }
    if (project.pieces.length > from) project.filePieces.set(rel, [from, project.pieces.length]);
    await slicer.pause();
    for (const p of store.lookup.testPieces(file.id)) {
      const text = p.text.slice(0, PIECE_CHARS);
      const id = project.tests.pieces.push({ rel, l0: p.l0, text }) - 1;
      for (const word of new Set(terms(text))) {
        const list = project.tests.post.get(word);
        if (list) list.push(id);
        else project.tests.post.set(word, [id]);
      }
      await slicer.pause();
    }
    // What the guide's citations go by is what they were checked against: settings keys too, no test files. The links
    // go without the keys.
    const test = isTestFile(rel);
    for (const s of store.lookup.symbols(file.id)) {
      if (!test) addDeclared(project.declared, s.name, rel);
      if (s.kind !== 'key') project.symbols.push({ ...s, rel });
    }
    for (const m of store.lookup.methods(file.id))
      project.methods.push({ rel, line: m.startLine, name: m.name, owner: m.owner || m.receiver });
    const runs = store.lineCommits.ofFile(rel).filter((r) => r.hash === file.hash);
    if (runs.length) project.lineCommits.set(rel, runs);
  }
  return project;
}

/** What the facts say now about names that nothing uses, each with its file. */
async function unusedNow(store: Store, slicer: Slicer): Promise<Set<string>> {
  const out = new Set<string>();
  for (let after = 0; ;) {
    const slice = store.facts.slice(after, SLICE);
    if (!slice.facts.length) return out;
    for (const f of slice.facts) if (f.kind === 'unused') out.add(`${f.rel}\0${f.text}`);
    after = slice.last;
    await slicer.pause();
  }
}

/**
 * The sentences of the index, but for those of a file that changed since it was read: their lines are the old ones. What a
 * program found rests on every file, so it goes out only while the facts, read again after each change, still say it.
 */
async function readEntries(store: Store, slicer: Slicer, project: Project): Promise<Entry[]> {
  const now = new Map(project.files.map((f) => [f.rel, f.hash] as const));
  const old = new Set<string>();
  await eachRow(
    slicer,
    '',
    (after) => store.lookup.entryFiles(after, SLICE),
    (f) => f.rel,
    (f) => {
      if (now.get(f.rel) !== f.hash) old.add(f.rel);
    },
  );
  const said = await unusedNow(store, slicer);
  const out: Entry[] = [];
  await eachRow(
    slicer,
    0,
    (after) => store.lookup.entries(after, SLICE),
    (e) => e.row,
    (e) => {
      if (!old.has(e.rel) && (e.how !== 'program' || said.has(`${e.rel}\0${e.says}`))) out.push(e);
    },
  );
  return out;
}

/** The pieces an entry is about: those its lines overlap, only the first when there are more than six. */
function piecesUnder(project: Project, e: Entry): number[] {
  const range = project.filePieces.get(e.rel);
  if (!range) return [];
  let [a, z] = range;
  while (a < z) {
    const mid = (a + z) >> 1;
    if (project.pieces[mid].l1 < e.l0) a = mid + 1;
    else z = mid;
  }
  const out: number[] = [];
  for (let i = a; i < range[1] && project.pieces[i].l0 <= e.l1 && out.length <= 6; i++) out.push(i);
  return out.length > 6 ? out.slice(0, 1) : out;
}

/** What was said and asked about one piece. */
interface Said {
  says: string[];
  asks: string[];
  chars: [number, number];
}

function hear(said: Said, at: 0 | 1, text: string): void {
  if (said.chars[at] >= SAID_CHARS) return;
  const cut = text.slice(0, SAID_CHARS - said.chars[at]);
  said.chars[at] += cut.length;
  (at === 0 ? said.says : said.asks).push(cut);
}

/** Numbers added one after another, kept in blocks, so that no block is ever copied into a larger one. */
class Numbers {
  private readonly blocks: Int32Array[] = [];
  length = 0;

  push(n: number): void {
    const at = this.length & (BLOCK - 1);
    if (at === 0) this.blocks.push(new Int32Array(BLOCK));
    this.blocks[this.blocks.length - 1][at] = n;
    this.length++;
  }

  at(i: number): number {
    return this.blocks[i >>> BLOCK_BITS][i & (BLOCK - 1)];
  }
}

/** The words of every piece over its fields, as postings with their weights. */
async function readWords(slicer: Slicer, pieces: LoadedPiece[], said: Array<Said | undefined>): Promise<Postings> {
  const words = new Map<string, number>();
  /** How many pieces hold each word. */
  const holding: number[] = [];
  // One entry for each word, piece and field: the word, and its count there with the field. The entries of a piece stand
  // together, those of one word of it next to each other, so that the piece itself is not written with each.
  const entryWord = new Numbers();
  const entryCount = new Numbers();
  /** Where each piece's entries end. */
  const ends = new Int32Array(pieces.length);
  const lengths = new Int32Array(pieces.length * FIELDS);
  const sums = new Array<number>(FIELDS).fill(0);
  for (const [id, p] of pieces.entries()) {
    const about = said[id];
    // Each field as it is counted, and as it is read for pairs: a name, a part of the scope and a sentence each on a line.
    const texts = [
      p.text,
      p.names.join('\n'),
      p.rel,
      p.scope.split(' > ').join('\n'),
      about?.says.join('\n') ?? '',
      about?.asks.join('\n') ?? '',
    ];
    const counts = new Map<string, number[]>();
    const count = (w: string, f: number): void => {
      let c = counts.get(w);
      if (!c) counts.set(w, (c = new Array<number>(FIELDS).fill(0)));
      c[f]++;
    };
    for (let f = 0; f < FIELDS; f++) {
      const read = wordsAndPairs(texts[f]);
      // A path is counted without the file's ending, which its pairs keep.
      const own = f === PATH_FIELD ? terms(p.rel.replace(/\.[a-z0-9]+$/i, '')) : read.words;
      lengths[id * FIELDS + f] = own.length;
      sums[f] += own.length;
      for (const w of own) count(w, f);
      // Pairs are counted as words of their field and do not add to its length.
      for (const w of read.pairs) count(w, f);
    }
    for (const [w, c] of counts) {
      let n = words.get(w);
      if (n === undefined) {
        words.set(w, (n = holding.length));
        holding.push(0);
      }
      holding[n]++;
      for (let f = 0; f < FIELDS; f++)
        if (c[f] > 0) {
          entryWord.push(n);
          entryCount.push(c[f] * FIELDS + f);
        }
    }
    ends[id] = entryWord.length;
    await slicer.pause();
  }

  const average = sums.map((s) => Math.max(1, s / (pieces.length || 1)));
  const start = new Int32Array(holding.length + 1);
  for (let w = 0; w < holding.length; w++) start[w + 1] = start[w] + holding[w];
  const ids = new Int32Array(start[holding.length]);
  const weight = new Float32Array(ids.length);
  /** Where the next piece of each word goes. */
  const next = start.slice(0, holding.length);
  const counts = new Array<number>(FIELDS).fill(0);
  let e = 0;
  for (let id = 0; id < pieces.length; id++) {
    while (e < ends[id]) {
      const w = entryWord.at(e);
      counts.fill(0);
      for (; e < ends[id] && entryWord.at(e) === w; e++) {
        const packed = entryCount.at(e);
        counts[packed % FIELDS] = Math.floor(packed / FIELDS);
      }
      const k = next[w]++;
      ids[k] = id;
      weight[k] = wordWeight(counts, 0, lengths, id * FIELDS, average);
    }
    await slicer.pause();
  }
  return { words, start, ids, weight };
}

/** The stored vectors of these texts, one after another; all zeros, and false, for a text that has none. */
async function readVectors(store: Store, slicer: Slicer, hashes: readonly string[]) {
  const vectors = new Float32Array(hashes.length * DIM);
  const has = new Array<boolean>(hashes.length).fill(false);
  for (let from = 0; from < hashes.length; from += VECTORS) {
    const slice = hashes.slice(from, from + VECTORS);
    const found = store.textVectors.load(EMBED_MODEL, slice);
    slice.forEach((hash, i) => {
      const v = found.get(hash);
      if (v?.length !== DIM) return;
      vectors.set(v, (from + i) * DIM);
      has[from + i] = true;
    });
    await slicer.pause();
  }
  return { vectors, has };
}

/** The indexed files each commit changed, which commits are too wide to say anything, and which only keep the project up. */
async function readCommits(store: Store, slicer: Slicer, project: Project) {
  const rels = new Set(project.files.map((f) => f.rel));
  const commits = new Map<string, string[]>();
  const changed = new Map<string, number>();
  await eachRow(
    slicer,
    0,
    (after) => store.lookup.commitFiles(after, SLICE * 4),
    (r) => r.row,
    (r) => {
      changed.set(r.sha, (changed.get(r.sha) ?? 0) + 1);
      // Every commit the history holds gets an entry, also one that names no file of today.
      let list = commits.get(r.sha);
      if (!list) commits.set(r.sha, (list = []));
      if (rels.has(r.path)) list.push(r.path);
    },
  );
  const wide = new Set<string>();
  for (const [sha, n] of changed) if (n > MAX_COMMIT_FILES) wide.add(sha);
  const routine = new Set<string>();
  await eachRow(
    slicer,
    0,
    (after) => store.lookup.commitHeads(after, SLICE),
    (r) => r.row,
    (r) => {
      const subject = parseCommitHead(r.text.split('\n', 1)[0])?.subject;
      if (subject !== undefined && ROUTINE.test(subject)) routine.add(r.sha);
    },
  );
  return { commits, wide, routine };
}

/** The notes of the guide in its order: the parts as the opening lists them, then the closing chapters. */
function guideNotes(store: Store): Array<{ id: string; title: string; text: string }> {
  const listed = store.notes.get(SYSTEM_NOTE)?.related ?? [];
  const known = store.notes
    .catalogue()
    .map((c) => c.id)
    .filter((id) => id !== SYSTEM_NOTE);
  const order = (id: string): number => {
    if (id === SETTINGS_NOTE) return listed.length + 1;
    const at = listed.indexOf(id);
    return at < 0 ? listed.length : at;
  };
  return known
    .sort((a, b) => order(a) - order(b) || (a < b ? -1 : 1))
    .flatMap((id) => {
      const note = store.notes.get(id);
      return note && note.status !== 'dropped' ? [{ id, title: note.title, text: note.text }] : [];
    });
}

/** The chapters a note holds: a part is one, the settings page one for each of its `##` sections. */
function chaptersOf(note: { id: string; title: string; text: string }): Array<{ chapter: string; body: string }> {
  // Why it is this way says what was decided, and decisions reach an answer on their own way.
  const body = withWhy(note.text, []);
  if (note.id !== SETTINGS_NOTE) return [{ chapter: note.title, body }];
  return body
    .split(/^(?=## )/m)
    .filter((s) => s.startsWith('## '))
    .map((s) => {
      const end = s.indexOf('\n');
      return { chapter: s.slice(3, end < 0 ? s.length : end).trim(), body: end < 0 ? '' : s.slice(end) };
    });
}

/** The guide cut into passages, in its order. */
function* cutsOfGuide(store: Store) {
  // A closing chapter the provider declined to write holds no fact: nothing of it is given to answers.
  const declined = new Set(declinedIds(store));
  for (const note of guideNotes(store))
    for (const { chapter, body } of chaptersOf(note).filter(
      (c) => note.id !== SETTINGS_NOTE || !declined.has(c.chapter),
    ))
      for (const cut of cutChapter(chapter, body)) yield { noteId: note.id, chapter, head: cut.head, text: cut.text };
}

/** The text of each passage of the guide, exactly as its vector is made and looked up. */
export const guidePassageTexts = (store: Store): string[] =>
  Array.from(cutsOfGuide(store), (p) => passageText(p.head, p.text));

async function readGuide(store: Store, slicer: Slicer, project: Project): Promise<PassageIndex> {
  const files = fileFinder(new Set(project.files.map((f) => f.rel)), project.endings, project.declared);
  const passages: Array<GuidePassage & Counted> = [];
  for (const { noteId, chapter, head, text } of cutsOfGuide(store)) {
    passages.push({
      noteId,
      chapter,
      head,
      text,
      order: passages.length,
      files: namedFiles(text, { files }),
      ...countWords(passageText(head, text)),
    });
    await slicer.pause();
  }
  const { vectors } = await readVectors(
    store,
    slicer,
    passages.map((p) => textHash(passageText(p.head, p.text))),
  );
  return passageIndex(passages, vectors);
}

export async function loadProject(store: Store, slicer: Slicer): Promise<Loaded> {
  const project = await readProject(store, slicer);
  const { pieces } = project;
  const entries = await readEntries(store, slicer, project);

  const keys: LoadedKey[] = [];
  const keyHashes: string[] = [];
  const keyPieces: number[][] = [];
  const said = new Array<Said | undefined>(pieces.length);
  for (const e of entries) {
    const under = piecesUnder(project, e);
    if (!under.length) continue;
    [e.says, ...e.asks].forEach((text, at) => {
      if (!text) return;
      keys.push({ rel: e.rel, l0: e.l0, l1: e.l1, says: e.says });
      keyHashes.push(textHash(text));
      keyPieces.push(under);
      for (const i of under) hear((said[i] ??= { says: [], asks: [], chars: [0, 0] }), at === 0 ? 0 : 1, text);
    });
    await slicer.pause();
  }
  const post = await readWords(slicer, pieces, said);

  const text = await readVectors(store, slicer, project.hashes);
  const key = await readVectors(store, slicer, keyHashes);

  const fileOf = new Int32Array(pieces.length);
  let files = 0;
  for (const [a, z] of project.filePieces.values()) fileOf.fill(files++, a, z);

  const calls: LinkInput['calls'][number][] = [];
  await eachRow(
    slicer,
    0,
    (after) => store.lookup.callEdges(after, SLICE * 4),
    (e) => e.row,
    (e) => calls.push(e),
  );
  const links = await Links.build(
    {
      pieces,
      filePieces: project.filePieces,
      symbols: project.symbols,
      methods: project.methods,
      calls,
      lineCommits: project.lineCommits,
      ...(await readCommits(store, slicer, project)),
    },
    slicer,
  );

  const spread = new Map<string, number>();
  for (const runs of project.lineCommits.values())
    for (const { sha } of runs) spread.set(sha, (spread.get(sha) ?? 0) + 1);

  return {
    pieces,
    rank: {
      size: pieces.length,
      files,
      fileOf,
      post,
      textVectors: text.vectors,
      keyVectors: key.vectors,
      keyPieces,
    },
    keys: keys.map((k, i) => ({ ...k, vector: key.has[i] })),
    links,
    runs: spread,
    guide: await readGuide(store, slicer, project),
    tests: project.tests,
  };
}
