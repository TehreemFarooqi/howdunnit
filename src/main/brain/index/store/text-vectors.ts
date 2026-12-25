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
   * passages given (they are cut from the notes and not stored). Returns how many went. It pauses every few hundred
   * rows, so that a large project's can be swept in slices; whether a piece holds a text is asked as its vector goes, so
   * one that a reading of the files brought in during a pause keeps it.
   */
  *sweeping(passageHashes: readonly string[]): Generator<void, number> {
    const held = new Set(passageHashes);
    const said = this.core.st('SELECT id, says, asks FROM entries WHERE id > ? ORDER BY id LIMIT 500');
    for (let after = 0; ;) {
      const rows = said.all(after) as Array<{ id: number; says: string; asks: string }>;
      if (rows.length === 0) break;
      for (const r of rows) for (const text of [r.says, ...(JSON.parse(r.asks) as string[])]) held.add(textHash(text));
      after = Number(rows[rows.length - 1].id);
      yield;
    }
    const page = this.core.st('SELECT DISTINCT hash FROM text_vectors WHERE hash > ? ORDER BY hash LIMIT 500');
    const inPieces = this.core.st('SELECT 1 AS x FROM pieces WHERE hash = ? LIMIT 1');
    const del = this.core.st('DELETE FROM text_vectors WHERE hash = ?');
    let gone = 0;
    for (let after = ''; ;) {
      const rows = page.all(after) as Array<{ hash: string }>;
      if (rows.length === 0) return gone;
      this.core.tx(() => {
        let went = 0;
        for (const { hash } of rows)
          if (!held.has(hash) && inPieces.get(hash) === undefined) went += Number(del.run(hash).changes);
        if (went > 0) touchLookup(this.core);
        gone += went;
      });
      after = rows[rows.length - 1].hash;
      yield;
    }
  }

  /** `sweeping`, all at once. */
  sweep(passageHashes: readonly string[]): number {
    const steps = this.sweeping(passageHashes);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }
}
