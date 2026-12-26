/** A file is cut into pieces: whole lines of one file, redacted, that are searched and shown on their own. */
export type PieceKind = 'code' | 'config' | 'test';

export interface Piece {
  /** Position of the piece within its file, from 0. */
  ord: number;
  /** First and last line, 1-based and inclusive. */
  l0: number;
  l1: number;
  kind: PieceKind;
  /** The names of the symbols the lines belong to. */
  names: string[];
  /** What the piece stands in: the enclosing first lines, or the settings keys above it. */
  scope: string;
  text: string;
}

export interface StoredPiece extends Piece {
  id: number;
  rel: string;
  /** The hash of the text that is embedded: the key of the piece's vector. */
  hash: string;
}

const NAMES_CHARS = 200;
const EMBEDDED_CHARS = 1600;

/** What is embedded for a piece: path, names, scope and text, cut to what the model is given. */
export function pieceText(rel: string, p: Piece): string {
  return `${rel} ${p.names.join(' ').slice(0, NAMES_CHARS)} ${p.scope}\n${p.text}`.slice(0, EMBEDDED_CHARS);
}
