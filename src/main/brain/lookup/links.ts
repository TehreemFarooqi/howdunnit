import type { CallTier, SymbolKind } from '../index/store';
import type { Slicer } from './slicer';

// Links between pieces, made by a program from what the index holds: calls, names, what implements what, rare shared words,
// paths written in the text, files changed together and lines last changed by one commit. A link is weaker the more places
// its name stands in, so that a helper everybody calls pulls nothing in. Everything read here comes from project files:
// each search is over a cut text or a bounded run of it, and no list is gone through once for every use of a name.

export const LINK_KINDS = [
  'calls',
  'calledBy',
  'declares',
  'usedBy',
  'rest',
  'implements',
  'word',
  'path',
  'together',
  'commit',
] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
/** The kinds that also lead from a file to a file, where the question says which piece of that file matters. */
type FileKind = 'path' | 'together';
const FILE_PIECES = 2;

export interface LinkPiece {
  rel: string;
  l0: number;
  l1: number;
  text: string;
}

export interface LinkSymbol {
  id: number;
  rel: string;
  name: string;
  kind: SymbolKind;
  startLine: number;
  endLine: number;
  depth: number;
}

export interface LinkInput {
  /** By path, then line. */
  pieces: readonly LinkPiece[];
  /** The pieces of each file that has any: from the first to before the second. */
  filePieces: ReadonlyMap<string, readonly [number, number]>;
  symbols: readonly LinkSymbol[];
  /** Functions that belong to a type. */
  methods: ReadonlyArray<{ rel: string; line: number; name: string; owner: string }>;
  calls: ReadonlyArray<{ src: number; dst: number; tier: CallTier; line: number }>;
  /** Every commit of the history, with the indexed files it changed. */
  commits: ReadonlyMap<string, readonly string[]>;
  /** The commits that changed more files than link lines, and those that only keep the project up to date. */
  wide: ReadonlySet<string>;
  routine: ReadonlySet<string>;
  lineCommits: ReadonlyMap<string, ReadonlyArray<{ l0: number; l1: number; sha: string }>>;
}

/** A commit that changed more files than this, indexed or not, does not say that its lines belong together. */
export const MAX_COMMIT_FILES = 12;
/** More indexed files than this changed in one commit say nothing about which of them belong together. */
const MAX_TOGETHER_FILES = 15;
/** A path that is longer is not one. */
const RUN_CHARS = 300;
/** A dotted settings key that is longer is not one. */
const KEY_CHARS = 200;
/** The most of a declaration's head that is read for what it extends. */
const HEAD_CHARS = 600;
const LINE_CHARS = 500;
/** An interface's methods, and the lines of it that are read for them. */
const MAX_WANTED = 50;
const INTERFACE_LINES = 1_000;
/** The most candidates looked at for all interfaces together. */
const MAX_CANDIDATES = 500_000;

type Adjacency = Map<number, Map<number, number>>;

/**
 * The file paths written in a run of the characters a path is made of: in each stretch without "//", everything up to the
 * last ".ext" (two to five letters, after a name). Read once through, since a run can be as long as a piece.
 */
function pathsIn(run: string): string[] {
  if (!run.includes('.')) return [];
  return run.split(/\/\/+/).flatMap((part, i) => {
    let end = 0;
    for (const m of part.matchAll(/(?<=[\w@-])\.[A-Za-z]{2,5}\b/g)) end = m.index + m[0].length;
    // A part after "//" starts with its slash, and so names no file of the project.
    return end > 0 && end <= RUN_CHARS ? [`${i ? '/' : ''}${part.slice(0, end)}`] : [];
  });
}

const NOT_A_TYPE = /^(function|method|const|property|module|variable)$/;

export class Links {
  private readonly out = Object.fromEntries(LINK_KINDS.map((k) => [k, new Map()])) as Record<LinkKind, Adjacency>;
  private readonly files: Record<FileKind, Map<string, Map<string, number>>> = { path: new Map(), together: new Map() };

  private constructor(private readonly input: LinkInput) {}

  static async build(input: LinkInput, slicer: Slicer): Promise<Links> {
    const links = new Links(input);
    await links.calls(slicer);
    await links.names(slicer);
    await links.rest(slicer);
    await links.implementers(slicer);
    await links.words(slicer);
    await links.paths(slicer);
    await links.together(slicer);
    await links.commits(slicer);
    return links;
  }

  /** The first piece of a file that holds a line, or -1. */
  private at(rel: string, line: number): number {
    const i = this.from(rel, line);
    return i >= 0 && this.input.pieces[i].l0 <= line ? i : -1;
  }

  /** The first piece of a file that ends at or after a line, or -1. */
  private from(rel: string, line: number): number {
    const range = this.input.filePieces.get(rel);
    if (!range) return -1;
    let [a, z] = range;
    while (a < z) {
      const mid = (a + z) >> 1;
      if (this.input.pieces[mid].l1 < line) a = mid + 1;
      else z = mid;
    }
    return a < range[1] ? a : -1;
  }

  private add(kind: LinkKind, a: number, z: number, w: number): void {
    if (a < 0 || z < 0 || a === z || w <= 0) return;
    let m = this.out[kind].get(a);
    if (!m) this.out[kind].set(a, (m = new Map()));
    m.set(z, Math.max(m.get(z) ?? 0, w));
  }

  private addFile(kind: FileKind, a: string, z: string, w: number): void {
    const held = this.input.filePieces;
    if (a === z || !held.has(a) || !held.has(z)) return;
    let m = this.files[kind].get(a);
    if (!m) this.files[kind].set(a, (m = new Map()));
    m.set(z, Math.max(m.get(z) ?? 0, w));
  }

  private async calls(slicer: Slicer): Promise<void> {
    const at = new Map(this.input.symbols.map((s) => [s.id, s] as const));
    const callers = new Map<number, number>();
    for (const e of this.input.calls)
      if (at.has(e.src) && at.has(e.dst)) callers.set(e.dst, (callers.get(e.dst) ?? 0) + 1);
    await slicer.pause();
    for (const e of this.input.calls) {
      const s = at.get(e.src);
      const d = at.get(e.dst);
      if (!s || !d) continue;
      const a = this.at(s.rel, e.line);
      const z = this.at(d.rel, d.startLine);
      const sure = e.tier === 'certain' ? 1 : e.tier === 'probable' ? 0.7 : 0.25;
      const n = callers.get(e.dst)!;
      this.add('calls', a, z, sure / (1 + Math.log2(n)));
      this.add('calledBy', z, a, sure / Math.sqrt(n));
      await slicer.pause();
    }
  }

  /** A type, function or constant that is used in one piece and declared in another. */
  private async names(slicer: Slicer): Promise<void> {
    // A name declared in more than three pieces says nothing about which is meant.
    const declared = new Map<string, number[]>();
    for (const s of this.input.symbols) {
      if (s.name.length <= 3 || s.depth > 2) continue;
      const i = this.at(s.rel, s.startLine);
      if (i < 0) continue;
      let list = declared.get(s.name);
      if (!list) declared.set(s.name, (list = []));
      if (list.length <= 3 && !list.includes(i)) list.push(i);
      await slicer.pause();
    }
    // A name used in more than 60 pieces is too common to say anything.
    const users = new Map<string, number[]>();
    for (const [i, piece] of this.input.pieces.entries()) {
      for (const w of new Set(piece.text.match(/[A-Za-z_$][\w$]{3,}/g))) {
        const d = declared.get(w);
        if (!d || d.length > 3) continue;
        let list = users.get(w);
        if (!list) users.set(w, (list = []));
        if (list.length <= 60 && !d.includes(i)) list.push(i);
      }
      await slicer.pause();
    }
    for (const [w, d] of declared) {
      const u = users.get(w);
      if (d.length > 3 || !u?.length || u.length > 60) continue;
      for (const a of u)
        for (const z of d) {
          this.add('declares', a, z, 1 / d.length / (1 + Math.log2(u.length)));
          this.add('usedBy', z, a, 1 / d.length / Math.sqrt(u.length));
        }
      await slicer.pause();
    }
  }

  /** The other pieces of the function or type a piece was cut out of. */
  private async rest(slicer: Slicer): Promise<void> {
    const { pieces } = this.input;
    for (const s of this.input.symbols) {
      await slicer.pause();
      if (s.endLine - s.startLine > 220) continue;
      const first = this.from(s.rel, s.startLine);
      if (first < 0) continue;
      const end = this.input.filePieces.get(s.rel)![1];
      let last = first;
      while (last < end && last - first <= 8 && pieces[last].l0 <= s.endLine) last++;
      const n = last - first;
      if (n < 2 || n > 8) continue;
      for (let a = first; a < last; a++)
        for (let z = first; z < last; z++) this.add('rest', a, z, 1 / Math.abs(a - z || 1) / Math.sqrt(n / 2));
    }
  }

  /** What implements or extends what: written down in most languages, found by the set of methods in Go. */
  private async implementers(slicer: Slicer): Promise<void> {
    const types = new Map<string, LinkSymbol[]>();
    const sorted = [...this.input.symbols].sort((x, y) => x.id - y.id);
    for (const s of sorted) {
      if (NOT_A_TYPE.test(s.kind)) continue;
      const list = types.get(s.name);
      if (list) list.push(s);
      else types.set(s.name, [s]);
    }
    await slicer.pause();

    /** Each pair is a type and what it extends; the type may be only a line that extends it. */
    const pairs: Array<[{ id: number; rel: string; startLine: number }, LinkSymbol]> = [];
    const linesOf = this.lineReader();
    for (const s of sorted) {
      await slicer.pause();
      if (NOT_A_TYPE.test(s.kind) || !this.input.filePieces.has(s.rel) || s.rel.endsWith('.go')) continue;
      let head = '';
      for (let n = s.startLine; n <= Math.min(s.endLine, s.startLine + 5) && head.length < HEAD_CHARS; n++)
        head += `${linesOf(s.rel, n).slice(0, HEAD_CHARS)} `;
      head = head.slice(0, HEAD_CHARS).split('{')[0];
      if (!/:|extends|implements/.test(head)) continue;
      // eslint-disable-next-line regexp/no-super-linear-move -- Tried on at most 600 characters: under 1 ms.
      const m = /(?:\bextends\b|\bimplements\b|:)([^={]*)$/.exec(head.replace(/\([^()]*(\([^()]*\)[^()]*)*\)/g, ' '));
      if (!m) continue;
      for (const w of new Set(m[1].match(/[A-Z]\w{2,}/g)))
        for (const sup of (types.get(w) ?? []).slice(0, 2)) if (sup.id !== s.id) pairs.push([s, sup]);
    }

    // Swift: conformance is often added in an extension, which is no declaration of its own.
    for (const [rel, [a, z]] of this.input.filePieces) {
      if (!rel.endsWith('.swift')) continue;
      for (let i = a; i < z; i++) {
        const piece = this.input.pieces[i];
        for (const [at, line] of piece.text.split('\n').entries()) {
          const m = /^\s*(?:(?:public|internal|private|fileprivate|open) )*extension\s+(\w+)\s*:\s*([^{]+)/.exec(
            line.slice(0, LINE_CHARS),
          );
          if (!m) continue;
          for (const w of new Set(m[2].match(/[A-Z]\w{2,}/g)))
            for (const sup of (types.get(w) ?? []).slice(0, 2))
              pairs.push([{ id: -1, rel, startLine: piece.l0 + at }, sup]);
        }
        await slicer.pause();
      }
    }

    await this.goImplementers(types, sorted, linesOf, pairs, slicer);

    const times = new Map<number, number>();
    for (const [, sup] of pairs) times.set(sup.id, (times.get(sup.id) ?? 0) + 1);
    for (const [sub, sup] of pairs) {
      const a = this.at(sub.rel, sub.startLine);
      const z = this.at(sup.rel, sup.startLine);
      const n = times.get(sup.id)!;
      this.add('implements', a, z, 1 / (1 + Math.log2(n)));
      this.add('implements', z, a, 1 / Math.sqrt(n));
      await slicer.pause();
    }
  }

  private async goImplementers(
    types: ReadonlyMap<string, LinkSymbol[]>,
    symbols: readonly LinkSymbol[],
    linesOf: (rel: string, line: number) => string,
    pairs: Array<[{ id: number; rel: string; startLine: number }, LinkSymbol]>,
    slicer: Slicer,
  ): Promise<void> {
    /** The types that have a method of a name, and each type's methods with where they stand. */
    const having = new Map<string, Set<string>>();
    const methods = new Map<string, Map<string, { rel: string; line: number }>>();
    for (const m of this.input.methods) {
      if (!m.rel.endsWith('.go')) continue;
      const owner = m.owner.replace(/[*&]/g, '');
      let own = methods.get(owner);
      if (!own) methods.set(owner, (own = new Map()));
      own.set(m.name, { rel: m.rel, line: m.line });
      let set = having.get(m.name);
      if (!set) having.set(m.name, (set = new Set()));
      set.add(owner);
      await slicer.pause();
    }
    let looked = 0;
    for (const s of symbols) {
      if (s.kind !== 'interface' || !s.rel.endsWith('.go') || !this.input.filePieces.has(s.rel)) continue;
      await slicer.pause();
      const wanted: Array<[string, number]> = [];
      const end = Math.min(s.endLine, s.startLine + INTERFACE_LINES);
      for (let line = s.startLine + 1; line <= end && wanted.length < MAX_WANTED; line++) {
        const m = /^\s*([A-Z]\w+)\(/.exec(linesOf(s.rel, line).slice(0, LINE_CHARS));
        if (m) wanted.push([m[1], line]);
      }
      if (!wanted.length) continue;
      // Asked from the method the fewest types have, so that the work is that of those types.
      let rarest = having.get(wanted[0][0]);
      for (const [name] of wanted) {
        const set = having.get(name);
        if (!set || (rarest && set.size < rarest.size)) rarest = set;
      }
      if (!rarest || looked + rarest.size > MAX_CANDIDATES) continue;
      looked += rarest.size;
      const has: string[] = [];
      for (const owner of rarest) if (wanted.every(([w]) => methods.get(owner)!.has(w))) has.push(owner);
      if (has.length > 12 || (wanted.length === 1 && has.length > 5)) continue;
      for (const owner of has) {
        const type = (types.get(owner) ?? [])[0];
        if (type) pairs.push([type, s]);
        for (const [w, line] of wanted) {
          const at = methods.get(owner)!.get(w)!;
          const a = this.at(at.rel, at.line);
          const z = this.at(s.rel, line);
          this.add('implements', z, a, 1 / Math.sqrt(has.length));
          this.add('implements', a, z, 1 / (1 + Math.log2(has.length)));
        }
      }
    }
  }

  /** A line of an indexed file as its pieces hold it; '' for a line none holds. The lines of one file are kept at a time. */
  private lineReader(): (rel: string, line: number) => string {
    let held = '';
    let lines: string[] = [];
    return (rel, line) => {
      if (rel !== held) {
        held = rel;
        lines = [];
        const [a, z] = this.input.filePieces.get(rel) ?? [0, 0];
        for (let i = a; i < z; i++) {
          const piece = this.input.pieces[i];
          for (const [at, text] of piece.text.split('\n').entries()) lines[piece.l0 - 1 + at] = text;
        }
      }
      return lines[line - 1] ?? '';
    };
  }

  /** A setting, variable, label or message name that stands in a few files, however each of them writes it. */
  private async words(slicer: Slicer): Promise<void> {
    const { pieces } = this.input;
    // A word of more than ten pieces links nothing, so no more than eleven are kept.
    const uses = new Map<string, number[]>();
    const use = (word: string, i: number): void => {
      let list = uses.get(word);
      if (!list) uses.set(word, (list = []));
      if (list.length <= 10 && list[list.length - 1] !== i) list.push(i);
    };
    /** A name of at least two words, however it is written. */
    const compound = /[a-z0-9][A-Z]|[A-Za-z0-9][_-][A-Za-z0-9]/;
    for (const [i, piece] of pieces.entries()) {
      for (const m of new Set(piece.text.match(/[A-Za-z_$][\w$-]{5,}/g))) {
        if (!compound.test(m)) continue;
        const name = m.replace(/[_\-.$]/g, '').toLowerCase();
        if (name.length > 5) use(name, i);
      }
      // The same settings key written with dots, as in properties files and semantic names.
      for (const [run] of piece.text.matchAll(/[\w.-]+/g)) {
        if (run.length > KEY_CHARS || !run.includes('.')) continue;
        for (const m of run.match(/\b[a-z][a-z0-9_-]+(?:\.[a-z0-9_-]+){1,5}\b/g) ?? [])
          if (m.length > 7 && !/\.(go|ts|js|py|md|ya?ml|json|io|com|org|sh|kt|swift|java)$/.test(m)) use(`.${m}`, i);
      }
      await slicer.pause();
    }
    for (const list of uses.values()) {
      await slicer.pause();
      if (list.length > 10) continue;
      const files = new Set(list.map((i) => pieces[i].rel)).size;
      if (files < 2 || files > 7) continue;
      for (const a of list)
        for (const z of list) if (pieces[a].rel !== pieces[z].rel) this.add('word', a, z, 1 / files);
    }
  }

  /** A file that names another by its path: a compose file, a build file, a workflow. */
  private async paths(slicer: Slicer): Promise<void> {
    /** Every ending of a path that starts at a folder, with up to three files that have it. */
    const endings = new Map<string, string[]>();
    for (const rel of this.input.filePieces.keys()) {
      const segments = rel.split('/');
      for (let s = 0; s < segments.length; s++) {
        const ending = segments.slice(s).join('/');
        const list = endings.get(ending);
        if (!list) endings.set(ending, [rel]);
        else if (list.length <= 2) list.push(rel);
      }
      await slicer.pause();
    }
    for (const [i, piece] of this.input.pieces.entries()) {
      const found = new Set<string>();
      for (const [run] of piece.text.matchAll(/[\w@./-]+/g)) for (const path of pathsIn(run)) found.add(path);
      for (const m of found) {
        const fit = endings.get(m.replace(/^(\.\.?\/)+/, ''));
        if (!fit || fit.length > 2) continue;
        for (const f of fit) {
          if (f === piece.rel) continue;
          this.addFile('path', piece.rel, f, 1 / fit.length);
          const first = this.input.filePieces.get(f)![0];
          this.add('path', first, i, 0.7);
          this.add('path', i, first, 1 / fit.length);
        }
      }
      await slicer.pause();
    }
  }

  /** Files that change in the same commits: the more often together and the less often apart, the stronger. */
  private async together(slicer: Slicer): Promise<void> {
    const times = new Map<string, number>();
    const pairs = new Map<string, number>();
    for (const [sha, all] of this.input.commits) {
      if (this.input.routine.has(sha)) continue;
      const files = all.filter((f) => this.input.filePieces.has(f) && !/CHANGELOG/i.test(f));
      for (const f of files) times.set(f, (times.get(f) ?? 0) + 1);
      await slicer.pause();
      if (files.length < 2 || files.length > MAX_TOGETHER_FILES) continue;
      files.sort();
      for (let i = 0; i < files.length; i++)
        for (let j = i + 1; j < files.length; j++) {
          const key = `${files[i]}\t${files[j]}`;
          pairs.set(key, (pairs.get(key) ?? 0) + 1);
        }
    }
    for (const [key, n] of pairs) {
      await slicer.pause();
      if (n < 2) continue;
      const [a, z] = key.split('\t');
      const w = (n / Math.sqrt(times.get(a)! * times.get(z)!)) * (1 - 1 / (1 + n));
      if (w < 0.1) continue;
      this.addFile('together', a, z, w);
      this.addFile('together', z, a, w);
    }
  }

  /** Pieces whose lines were last written by the same small commit. */
  private async commits(slicer: Slicer): Promise<void> {
    const by = new Map<string, Set<number>>();
    const { pieces, filePieces } = this.input;
    for (const [rel, runs] of this.input.lineCommits) {
      const range = filePieces.get(rel);
      if (!range) continue;
      for (const { l0, l1, sha } of runs) {
        await slicer.pause();
        // A commit the history does not hold may have changed any number of files, so it links nothing.
        if (!this.input.commits.has(sha) || this.input.wide.has(sha) || this.input.routine.has(sha)) continue;
        let i = this.from(rel, l0);
        if (i < 0) continue;
        let set = by.get(sha);
        if (!set) by.set(sha, (set = new Set()));
        // A commit of more than 24 pieces links nothing, so no more are gathered.
        for (; i < range[1] && pieces[i].l0 <= l1 && set.size <= 24; i++) set.add(i);
      }
    }
    for (const set of by.values()) {
      await slicer.pause();
      if (set.size < 2 || set.size > 24) continue;
      for (const a of set) for (const z of set) this.add('commit', a, z, 1 / Math.sqrt(set.size));
    }
  }

  /**
   * One step from the pieces found, by one kind of link: every candidate with its strength, summed over the pieces that lead
   * to it. For a link between files, the pieces of that file that fit the question best stand for it.
   */
  step(
    kind: LinkKind,
    seeds: ReadonlyArray<{ id: number; score: number }>,
    own: ArrayLike<number>,
  ): Map<number, number> {
    const pull = new Map<number, number>();
    const put = (i: number, w: number): void => {
      pull.set(i, (pull.get(i) ?? 0) + w);
    };
    for (const s of seeds) for (const [j, w] of this.out[kind].get(s.id) ?? []) put(j, s.score * w);
    if (kind !== 'path' && kind !== 'together') return pull;
    const from = new Map<string, number>();
    for (const s of seeds) {
      const rel = this.input.pieces[s.id].rel;
      from.set(rel, Math.max(from.get(rel) ?? 0, s.score));
    }
    const to = new Map<string, number>();
    for (const [rel, score] of from)
      for (const [other, w] of this.files[kind].get(rel) ?? []) to.set(other, (to.get(other) ?? 0) + score * w);
    for (const [rel, w] of to) {
      const [a, z] = this.input.filePieces.get(rel)!;
      let first = -1;
      let second = -1;
      for (let i = a; i < z; i++)
        if (first < 0 || own[i] > own[first]) [first, second] = [i, first];
        else if (second < 0 || own[i] > own[second]) second = i;
      for (const i of [first, second].slice(0, FILE_PIECES)) if (i >= 0) put(i, w);
    }
    return pull;
  }
}
