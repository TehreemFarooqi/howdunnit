import { Store, textHash } from '../../../../src/main/brain/index/store';
import { EMBED_MODEL } from '../../../../src/main/brain/embed/embedder';
import type { SymbolRow } from '../../../../src/main/brain/index/store/types';
import { pieceText, type Piece } from '../../../../src/main/brain/model/piece';

// An invented project written straight into an index in memory: each file is a list of pieces, ten lines apart.

export interface FilePart {
  text: string;
  names?: string[];
  scope?: string;
  kind?: Piece['kind'];
}

export const at = (ord: number) => ({ l0: ord * 10 + 1, l1: ord * 10 + 10 });

export function project(files: Record<string, Array<string | FilePart>>, symbols: Record<string, SymbolRow[]> = {}) {
  const store = new Store(':memory:');
  for (const [rel, parts] of Object.entries(files)) {
    const pieces: Piece[] = parts.map((part, ord) => {
      const p = typeof part === 'string' ? { text: part } : part;
      return { ord, ...at(ord), kind: p.kind ?? 'code', names: p.names ?? [], scope: p.scope ?? '', text: p.text };
    });
    store.fileTable.replaceFileIndex({
      path: `/p/${rel}`,
      rel,
      lang: 'typescript',
      role: 'code',
      method: 'tree-sitter',
      lines: parts.length * 10,
      pathTokens: rel,
      symbolTokens: '',
      symbols: symbols[rel] ?? [],
      imports: [],
      pieces,
    });
  }
  return store;
}

/** A vector that is near another the more of its numbers they share. */
export function vector(...axes: number[]): Float32Array {
  const v = new Float32Array(384);
  for (const a of axes) v[a] = 1 / Math.sqrt(axes.length);
  return v;
}

export function embed(store: Store, rows: Array<[string, Float32Array]>): void {
  store.textVectors.put(
    EMBED_MODEL,
    rows.map(([text, vec]) => ({ hash: textHash(text), vec })),
  );
}

export const embedPiece = (store: Store, rel: string, ord: number, vec: Float32Array): void => {
  const piece = store.pieces.ofFile(rel)[ord];
  embed(store, [[pieceText(rel, piece), vec]]);
};
