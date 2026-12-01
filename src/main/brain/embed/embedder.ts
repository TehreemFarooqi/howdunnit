import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Name stored beside every vector. Change it when the model file or the text preparation changes. */
export const EMBED_MODEL = 'snowflake-arctic-embed-s-q8';
export const EMBED_DIM = 384;
/** The model's folder name under resources/models. */
export const EMBED_MODEL_DIR = 'snowflake-arctic-embed-s';
/** The tokenizer's [CLS] and [SEP] ids, which open and close every input. */
export const CLS_ID = 101;
export const SEP_ID = 102;
/** What the model was trained to see in front of a search query. A passage gets no prefix. */
export const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

const MAX_TOKENS = 512;

export interface Embedder {
  readonly model: string;
  /** A unit-length vector of EMBED_DIM numbers. Never rejects for any string input (empty text included). */
  embed(text: string, kind: 'query' | 'passage'): Promise<Float32Array>;
  /** Frees the native session. Safe to call twice. */
  close(): Promise<void>;
}

/**
 * Cuts a token list (with its [CLS] first and [SEP] last) to the model's 512 positions.
 * A passage keeps its start; a query keeps its end, because in a meeting the newest words matter most.
 */
function fit(ids: number[], kind: 'query' | 'passage'): number[] {
  // The tokenizer always adds [CLS] and [SEP]; if it ever returned fewer than 2 ids, use them so the runtime never gets an empty tensor.
  if (ids.length < 2) return [CLS_ID, SEP_ID];
  if (ids.length <= MAX_TOKENS) return ids;
  if (kind === 'passage') return [...ids.slice(0, MAX_TOKENS - 1), ids[ids.length - 1]];
  return [ids[0], ...ids.slice(-(MAX_TOKENS - 1), -1), ids[ids.length - 1]];
}

/** CLS pooling: the first token's hidden state, scaled to length 1. A zero vector stays zero. */
function pool(hidden: Float32Array): Float32Array {
  const v = Float32Array.from(hidden.subarray(0, EMBED_DIM));
  let sum = 0;
  for (const x of v) sum += x * x;
  const norm = Math.sqrt(sum);
  if (norm > 0) for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

/** Loads the tokenizer and the model from a folder holding model_quantized.onnx, tokenizer.json and tokenizer_config.json. Rejects when a file is missing or the model cannot be loaded. */
export async function loadEmbedder(modelDir: string): Promise<Embedder> {
  // Dynamic imports: merely importing this module must not load the native library.
  const ort = await import('onnxruntime-node');
  const { Tokenizer } = await import('@huggingface/tokenizers');
  const [tokenizerJson, tokenizerConfig] = await Promise.all(
    ['tokenizer.json', 'tokenizer_config.json'].map(
      async (f) => JSON.parse(await readFile(join(modelDir, f), 'utf8')) as object,
    ),
  );
  const tokenizer = new Tokenizer(tokenizerJson, tokenizerConfig);
  const session = await ort.InferenceSession.create(join(modelDir, 'model_quantized.onnx'), {
    executionProviders: ['cpu'],
  });
  let closed = false;
  // The session runs one request at a time; queue calls so they never overlap.
  let tail: Promise<unknown> = Promise.resolve();

  const run = async (text: string, kind: 'query' | 'passage'): Promise<Float32Array> => {
    if (closed) throw new Error('The embedder is closed');
    const prepared = (kind === 'query' ? QUERY_PREFIX + text : text).toWellFormed();
    const ids = fit(tokenizer.encode(prepared).ids, kind);
    const n = ids.length;
    const input = (values: number[]) => new ort.Tensor('int64', BigInt64Array.from(values, BigInt), [1, n]);
    const out = await session.run({
      input_ids: input(ids),
      attention_mask: input(new Array<number>(n).fill(1)),
      token_type_ids: input(new Array<number>(n).fill(0)),
    });
    return pool(out.last_hidden_state.data as Float32Array);
  };

  return {
    model: EMBED_MODEL,
    embed(text, kind) {
      const result = tail.then(() => run(text, kind));
      tail = result.catch(() => undefined);
      return result;
    },
    async close() {
      if (closed) return;
      closed = true;
      await tail;
      await session.release();
    },
  };
}
