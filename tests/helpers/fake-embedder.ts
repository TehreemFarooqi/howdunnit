import { EMBED_DIM, type Embedder } from '../../src/main/brain/embed/embedder';

/** A unit vector with 1 at one position. */
export function basis(i: number): Float32Array {
  const v = new Float32Array(EMBED_DIM);
  v[i] = 1;
  return v;
}

/** Marker words mapped to basis positions: a text's vector is the normalised sum of the basis vectors of the markers it holds (zero when none). */
export const MARKERS: Record<string, number> = { alpha: 0, beta: 1, gamma: 2, delta: 3 };

export function vectorOf(text: string): Float32Array {
  const v = new Float32Array(EMBED_DIM);
  const lower = text.toLowerCase();
  for (const [word, i] of Object.entries(MARKERS)) if (lower.includes(word)) v[i] = 1;
  let sum = 0;
  for (const x of v) sum += x * x;
  if (sum > 0) for (let i = 0; i < v.length; i++) v[i] /= Math.sqrt(sum);
  return v;
}

export interface FakeEmbedder extends Embedder {
  calls: Array<{ text: string; kind: 'query' | 'passage' }>;
}

export function fakeEmbedder(opts: { model?: string; fail?: boolean } = {}): FakeEmbedder {
  const calls: FakeEmbedder['calls'] = [];
  return {
    model: opts.model ?? 'fake-model',
    calls,
    async embed(text, kind) {
      calls.push({ text, kind });
      if (opts.fail) throw new Error('embedding failed');
      return vectorOf(text);
    },
    async close() {},
  };
}
