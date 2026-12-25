import { splitCamel } from '../model/text';
import { chunkFile } from './chunks';
import { extractFacts, roleOf, type FileFacts } from './facts';
import { cutCode, piecesOf, type Span } from './pieces/cut';
import { pieceKind } from './pieces/product';
import { isSettingsFile, redactTexts } from './redact';
import type { RepoFile } from './repo';
import { redactedTextHash, type Store } from './store';

const words = (s: string): string[] => [...s.matchAll(/[A-Za-z0-9]+/g)].map((m) => m[0]);

/** "src/main/brainStore.ts" becomes "src main brainstore brain store ts": whole segments and their camel-case parts. */
export function pathTokens(rel: string): string {
  const out = new Set<string>();
  for (const seg of rel.split(/[/\\._\-\s]+/).filter(Boolean)) {
    out.add(seg.toLowerCase());
    for (const part of splitCamel(seg)) out.add(part.toLowerCase());
  }
  return [...out].join(' ');
}

const MAX_TOKEN_CHARS = 20_000;

/** Symbol names as searchable words: the name whole, then its identifier parts. */
export function symbolTokensOf(facts: FileFacts): string {
  const out: string[] = [];
  let size = 0;
  for (const s of facts.symbols) {
    const parts = new Set<string>([s.name.toLowerCase()]);
    for (const w of words(s.name.replace(/_/g, ' '))) for (const p of splitCamel(w)) parts.add(p.toLowerCase());
    const piece = [...parts].join(' ');
    if (size + piece.length > MAX_TOKEN_CHARS) break;
    out.push(piece);
    size += piece.length + 1;
  }
  return out.join(' ');
}

/**
 * One repo file into the index: redact first (`redactPatterns` keeps line breaks), then facts, chunks and pieces. The chunk
 * headings, every symbol name and every import spec then go through the secretlint pass together (the lines are not redacted again: see below), on their original
 * case, so a credential in a heading, an identifier or a module name is redacted before it is stored, searched,
 * mapped or sent; lower-casing for search happens after that, never before (a lower-cased key is no longer recognised).
 * Returns the content hash of the redacted text, or null (after removing the file's rows) when the file has no non-blank line.
 */
export async function indexRepoFile(store: Store, f: RepoFile, text: string): Promise<string | null> {
  // The whole file goes through the full redaction first (patterns, then secretlint; line breaks are kept), so facts and
  // chunks are built from clean text: a name cut short or stripped of underscores by the extractor cannot keep part of a key.
  const clean = (await redactTexts([text.replace(/^\uFEFF/, '')], isSettingsFile(f.rel)))[0];
  const lines = clean.split(/\r?\n/);
  if (!lines.some((l) => l.trim() !== '')) {
    store.docs.deleteSource(f.abs);
    store.fileTable.deleteFileIndex(f.abs);
    return null;
  }
  const count = lines.length - (lines[lines.length - 1] === '' ? 1 : 0); // the empty piece after a trailing newline is not a line
  const fileLines = lines.slice(0, count);
  // Pieces are cut from the whole redacted text, so a secret cannot be split between two of them.
  const kind = pieceKind(f.rel, roleOf(f.rel), clean);
  let spans: Span[] | undefined;
  const facts = await extractFacts(f.rel, clean, (root) => {
    if (kind !== null) spans = cutCode(f.rel, fileLines, root);
  });
  const chunks = chunkFile(f.rel, clean, f.abs, f.mtimeMs, facts);
  // The lines of a chunk were redacted with the whole file and are stored exactly as they were parsed: the comment positions in `facts` belong
  // to those lines, so a second pass over them could move a column. The second pass is made on what the first did not see: the chunk's
  // heading (its file and the names of its symbols), every symbol name and every import spec.
  const heading = (text: string): string => text.slice(0, Math.max(0, text.indexOf('\n')));
  // The names the call graph keeps (a callee, a qualifier, an owner, an import alias) are identifiers copied out of the file as well, so each distinct one goes through the same pass.
  const extra = new Set<string>();
  for (const u of facts.uses ?? [])
    extra
      .add(u.name)
      .add(u.qualifier)
      .add(u.callerName)
      .add(u.recvType ?? '');
  for (const x of facts.fields ?? []) extra.add(x.owner).add(x.name).add(x.type);
  for (const i of facts.fnInfo ?? []) extra.add(i.name).add(i.owner).add(i.receiver);
  for (const a of facts.aliases ?? []) extra.add(a.alias).add(a.spec).add(a.name);
  if (facts.pkg) extra.add(facts.pkg);
  const extraList = [...extra].filter((s) => s !== '');
  const safe = await redactTexts([
    ...chunks.map((c) => heading(c.text)),
    ...facts.symbols.map((s) => s.name),
    ...facts.imports.map((i) => i.spec),
    ...extraList,
  ]);
  const symbols = facts.symbols.map((s, i) => ({ ...s, name: safe[chunks.length + i] }));
  const imports = facts.imports.map((m, i) => ({ ...m, spec: safe[chunks.length + symbols.length + i] }));
  const cleaned = new Map(extraList.map((s, i) => [s, safe[chunks.length + symbols.length + imports.length + i]]));
  const safeName = (s: string): string => cleaned.get(s) ?? s;
  const uses = (facts.uses ?? []).map((u) => ({
    ...u,
    name: safeName(u.name),
    qualifier: safeName(u.qualifier),
    callerName: safeName(u.callerName),
    recvType: safeName(u.recvType ?? ''),
  }));
  const fields = (facts.fields ?? []).map((x) => ({
    owner: safeName(x.owner),
    name: safeName(x.name),
    type: safeName(x.type),
  }));
  const fnInfo = (facts.fnInfo ?? []).map((i) => ({
    ...i,
    name: safeName(i.name),
    owner: safeName(i.owner),
    receiver: safeName(i.receiver),
  }));
  const aliases = (facts.aliases ?? []).map((a) => ({
    ...a,
    alias: safeName(a.alias),
    spec: safeName(a.spec),
    name: safeName(a.name),
  }));
  store.docs.replaceSource(
    f.abs,
    chunks.map((c, i) => ({ ...c, text: safe[i] + c.text.slice(heading(c.text).length) })),
  );
  store.fileTable.replaceFileIndex({
    path: f.abs,
    rel: f.rel,
    lang: facts.lang,
    role: facts.role,
    method: facts.method,
    lines: count,
    pieces: kind === null ? [] : piecesOf(f.rel, fileLines, kind, symbols, spans),
    pathTokens: pathTokens(f.rel),
    symbolTokens: symbolTokensOf({ ...facts, symbols }),
    symbols,
    imports,
    uses,
    fnInfo,
    fields,
    aliases,
    pkg: facts.pkg ? safeName(facts.pkg) : undefined,
    comments: facts.comments ?? [],
  });
  return redactedTextHash(clean);
}
