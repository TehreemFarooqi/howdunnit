import type { StoreCore } from './core';
import { textHash } from './hash';
import { touchLookup } from './stamp';

const toBytes = (v: Float32Array): Uint8Array =>
  new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
const fromBytes = (b: Uint8Array): Float32Array =>
  new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

/**
 * One vector per embedded text and model, keyed by the text's hash (`textHash`): a piece, sentence or passage that did not
 * change keeps its vector.
 */
export class TextVectorRepo {
  constructor(private readonly core: StoreCore) {}

  /** The hashes of the list that have no vector of this model, each once, in the order given. */
  missing(model: string, hashes: readonly string[]): string[] {
    const has = this.core.st('SELECT 1 AS x FROM text_vectors WHERE hash = ? AND model = ?');
    return [...new Set(hashes)].filter((h) => has.get(h, model) === undefined);
  }

  put(model: string, rows: ReadonlyArray<{ hash: string; vec: Float32Array }>): void {
    if (rows.length === 0) return;
    this.core.tx(() => {
      const ins = this.core.st('INSERT OR REPLACE INTO text_vectors (hash, model, vec) VALUES (?, ?, ?)');
      for (const r of rows) ins.run(r.hash, model, toBytes(r.vec));
      touchLookup(this.core);
    });
  }

  /** The vectors of this model for the hashes that have one. */
  load(model: string, hashes: readonly string[]): Map<string, Float32Array> {
    const get = this.core.st('SELECT vec FROM text_vectors WHERE hash = ? AND model = ?');
    const out = new Map<string, Float32Array>();
    for (const hash of hashes) {
      const r = get.get(hash, model) as { vec: Uint8Array } | undefined;
      if (r) out.set(hash, fromBytes(r.vec));
    }
    return out;
  }

  /**
   * Deletes the vectors whose text nothing holds any more: no piece, no sentence or question, and none of the guide
   * passages given (they are cut from the notes and not stored). Returns how many went.
   */
  sweep(passageHashes: readonly string[]): number {
    let gone = 0;
    this.core.tx(() => {
      const held = new Set(passageHashes);
      for (const r of this.core.st('SELECT DISTINCT hash FROM pieces').all() as Array<{ hash: string }>)
        held.add(r.hash);
      for (const r of this.core.st('SELECT says, asks FROM entries').all() as Array<{ says: string; asks: string }>)
        for (const text of [r.says, ...(JSON.parse(r.asks) as string[])]) held.add(textHash(text));
      const del = this.core.st('DELETE FROM text_vectors WHERE hash = ?');
      for (const r of this.core.st('SELECT DISTINCT hash FROM text_vectors').all() as Array<{ hash: string }>)
        if (!held.has(r.hash)) gone += Number(del.run(r.hash).changes);
      if (gone > 0) touchLookup(this.core);
    });
    return gone;
  }
}
