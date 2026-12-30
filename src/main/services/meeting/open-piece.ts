import { OPEN_PIECE_MS } from './meeting-types';

// The words of turns of the other side that broke off before saying what they ask (the question call answered OPEN). They go in front
// of the next turn when that is said soon enough, so that the two are judged as one. Pure and in memory only: no clock of its own.

export interface OpenPiece {
  /** The pieces' own words, oldest first. */
  texts: string[];
  /** The turn numbers they were said in; the other side's numbers only rise, across reconnects too. */
  indexes: number[];
  /** When the last of them ended. */
  endedAt: number;
}

/** How many turns' first sights are kept: only the turns just after a piece matter. */
const SIGHTS = 8;

export class OpenPieces {
  private piece: OpenPiece | null = null;
  /** When each of the other side's latest turns was first seen (words, an early signal or its end), oldest first. */
  private readonly seenAt = new Map<number, number>();

  seen(index: number, now: number): void {
    if (this.seenAt.has(index)) return;
    this.seenAt.set(index, now);
    if (this.seenAt.size > SIGHTS) this.seenAt.delete(this.seenAt.keys().next().value!);
  }

  /**
   * The piece that goes in front of turn `index`, or null. Only the turn next after the piece takes it, and only when that was first
   * seen at most OPEN_PIECE_MS after the piece ended; it then has it at every call made for it.
   */
  before(index: number): OpenPiece | null {
    const piece = this.piece;
    if (!piece) return null;
    const last = piece.indexes[piece.indexes.length - 1];
    const at = this.seenAt.get(index);
    if (index <= last || at === undefined || at - piece.endedAt > OPEN_PIECE_MS) return null;
    for (const other of this.seenAt.keys()) if (other > last && other < index) return null;
    return piece;
  }

  /** Turn `index` ended unfinished: its words are kept, after those of the piece it had taken. */
  hold(index: number, text: string, endedAt: number): void {
    const taken = this.before(index);
    this.piece = {
      texts: [...(taken?.texts ?? []), text],
      indexes: [...(taken?.indexes ?? []), index],
      endedAt,
    };
  }

  /** Turn `index` ended and said something: the piece it had taken is used up. */
  drop(index: number): void {
    if (this.before(index)) this.piece = null;
  }

  clear(): void {
    this.piece = null;
    this.seenAt.clear();
  }
}
