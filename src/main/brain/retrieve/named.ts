import type { Store } from '../index/store';
import type { SearchHit } from '../types';

/** Files that may lead the candidate list, and chunks taken from each. */
export const MAX_NAMED_FILES = 3;
const CHUNKS_PER_FILE = 3;
const MAX_QUESTION_CHARS = 4000;
const MAX_TOKENS = 200;
const MIN_NAME_CHARS = 4;
// Extensions that make a bare word a file name ("queue.ts", "README.md"). A dotted word with any other tail is not a path.
const FILE_EXT =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|cs|cpp|cc|c|h|hpp|rb|php|swift|sql|sh|ps1|json|ya?ml|toml|md|mdx|rst|txt|html|css)$/i;

export interface Mention {
  kind: 'path' | 'name';
  text: string;
}

const isCamel = (t: string): boolean => /[a-z0-9][A-Z]/.test(t) || /[A-Z]{2,}[a-z]/.test(t);
const isSnake = (t: string): boolean => /[A-Za-z0-9]_[A-Za-z0-9]/.test(t);
const identifierLike = (t: string): boolean => isCamel(t) || isSnake(t);

/**
 * The files and code names a question mentions explicitly, in the order they appear, each once.
 * Plain words never count: a path has a separator or a known extension; a name is CamelCase, snake_case, or dotted/`::`
 * qualified, at least four characters. Anything with a `..` segment is ignored. Only the first 4,000 characters are read.
 */
export function extractMentions(question: string): Mention[] {
  const out: Mention[] = [];
  const seen = new Set<string>();
  const add = (m: Mention): void => {
    const key = `${m.kind}:${m.text}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(m);
    }
  };
  const tokens = question.slice(0, MAX_QUESTION_CHARS).match(/[A-Za-z0-9_$.\\/:@~-]+/g) ?? [];
  for (const raw of tokens.slice(0, MAX_TOKENS)) {
    const t = raw
      .replace(/^[.:@~-]+(?=[A-Za-z0-9_$])/, '')
      .replace(/[.:@~-]+$/, '')
      .replace(/^\.[\\/]/, '');
    if (t.length < 2) continue;
    const slashed = t.replace(/\\/g, '/');
    if (slashed.split('/').some((seg) => seg === '..')) continue;
    if (/[\\/]/.test(t) || FILE_EXT.test(t)) {
      if (!/^[A-Za-z]:/.test(slashed)) add({ kind: 'path', text: slashed.replace(/^\/+/, '') });
      continue;
    }
    if (t.length < MIN_NAME_CHARS) continue;
    const qualified = /[A-Za-z0-9_$](?:\.|::)[A-Za-z0-9_$]/.test(t);
    if (identifierLike(t) || (qualified && /^[A-Za-z_$][\w$]*(?:(?:\.|::)[A-Za-z_$][\w$]*)+$/.test(t)))
      add({ kind: 'name', text: t });
  }
  return out;
}

interface NamedFile {
  path: string;
  /** Line spans of the mentioned symbol; empty for a mentioned file. */
  spans: { start: number; end: number }[];
}

const normOf = (name: string): string => name.toLowerCase().replace(/[_$]/g, '');

function filesFor(store: Store, text: string): NamedFile[] {
  const rel = text.toLowerCase();
  let rows = store.fileTable.filesByRelSuffix(rel, MAX_NAMED_FILES + 1);
  // "queue.js" for a queue.ts: fall back to the stem, but only for a bare file name.
  if (rows.length === 0 && !rel.includes('/'))
    rows = store.fileTable.filesByStem(rel.replace(/\.[^.]+$/, ''), MAX_NAMED_FILES + 1);
  // A name that fits more than three files is too common to say which one is meant.
  return rows.length > MAX_NAMED_FILES ? [] : rows.map((r) => ({ path: r.path, spans: [] }));
}

function symbolFiles(store: Store, text: string): NamedFile[] {
  const candidates = [text];
  const parts = text.split(/\.|::/);
  if (parts.length > 1 && identifierLike(parts[parts.length - 1]) && parts[parts.length - 1].length >= MIN_NAME_CHARS)
    candidates.push(parts[parts.length - 1]);
  for (const name of candidates) {
    const rows = store.symbols.symbolsByNorm(normOf(name), 200);
    let hit = rows.filter((r) => r.name === name);
    if (hit.length === 0) {
      const loose = rows.filter((r) => r.name.toLowerCase() === name.toLowerCase());
      if (new Set(loose.map((r) => r.fileId)).size === 1) hit = loose;
    }
    const byFile = new Map<number, NamedFile>();
    for (const r of hit) {
      const f = store.fileTable.fileIndexRowById(r.fileId);
      if (!f) continue;
      const e = byFile.get(r.fileId) ?? { path: f.path, spans: [] };
      e.spans.push({ start: r.startLine, end: r.endLine });
      byFile.set(r.fileId, e);
    }
    if (byFile.size > 0) return byFile.size > MAX_NAMED_FILES ? [] : [...byFile.values()];
  }
  return [];
}

/** Chunks that hold a named symbol come first; a mentioned file contributes its first chunks. */
function chunksOfNamed(store: Store, f: NamedFile): SearchHit[] {
  const chunks = store.docs.chunksOf(f.path);
  if (f.spans.length === 0) return chunks.slice(0, CHUNKS_PER_FILE);
  const holding = chunks.filter((c) => {
    const m = /^L(\d+)-(\d+)$/.exec(c.locator);
    return !!m && f.spans.some((s) => Number(m[1]) <= s.end && s.start <= Number(m[2]));
  });
  return holding.slice(0, CHUNKS_PER_FILE);
}

/**
 * Chunks of the files and functions a question names, for the front of the candidate list: at most three files, in the
 * order they appear. Empty when nothing is named, so the caller's lookup is unchanged.
 */
export function namedHits(store: Store, question: string): SearchHit[] {
  const files: NamedFile[] = [];
  const have = new Set<string>();
  for (const m of extractMentions(question)) {
    if (files.length >= MAX_NAMED_FILES) break;
    for (const f of m.kind === 'path' ? filesFor(store, m.text) : symbolFiles(store, m.text)) {
      if (files.length >= MAX_NAMED_FILES) break;
      const seen = have.has(f.path);
      have.add(f.path);
      if (!seen) files.push(f);
      else if (f.spans.length) files.find((x) => x.path === f.path)!.spans.push(...f.spans);
    }
  }
  return files.flatMap((f) => chunksOfNamed(store, f));
}
