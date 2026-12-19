import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CLS_ID,
  EMBED_DIM,
  EMBED_MODEL,
  EMBED_MODEL_DIR,
  loadEmbedder,
  SEP_ID,
  type Embedder,
} from '../../../../src/main/brain/embed/embedder';
import { ROOT, fromRoot } from '../../../helpers/paths';

const modelDir = fromRoot('resources', 'models', 'snowflake-arctic-embed-s');
let embedder: Embedder;

const dot = (a: Float32Array, b: Float32Array): number => a.reduce((sum, x, i) => sum + x * b[i], 0);
const vectorSha = (v: Float32Array): string =>
  createHash('sha256')
    .update(Buffer.from(v.buffer, v.byteOffset, v.byteLength))
    .digest('hex');

// SHA-256 of the float bytes for twenty fixed passages, from v0.3.0 session options (default thread count).
// Linux x64 matches the Windows x64 list. Windows arm64 is stable and different, so it has its own list.
const windowsX64Vectors = [
  '557f52e0c55bc39e66a432215cd4bb9e04acc73c6dd84ef5881cd16aa2709cea',
  'f90944deb1524d9cf90151e7486a3b154ad4342bcec02f5cd8d8af79698fe1ee',
  'f57000cd1a3eec16378c6454fca90e2f400d974d937a1d407a9ee0c71b2df049',
  '1de7bb8153f806114567e99db45547ad6763c50a8f81f2e61bb48da42a518673',
  'ce0ca8625952a35fc83f1d9007ccc24d3c11a22c19ff532094b3c4bf22bb450c',
  'c9ae29a9d571308b1f7f8eb64b42fb0ab3a3e7d9c55170d46bcac38a8e46bad9',
  'f16460e3d0489b8d7d54f70afcfd1749ac661cfdb62d259991e4a23de86dbdc5',
  '67dc7bcd38e3013eabf53c144a3bdf59d740c9c61e5e64c8fec2e2a432b071e4',
  '8454afa2b0e4b251183f74df1a40f5929ed778f25d73d55c8b749412edb34f71',
  '8e5849dc74e66fb997c94520879119babf1f81163dacb5ac16aaaef9da8eef41',
  '9ff81e3abee1502ba62ba0964e094697a3f729ea0fc5e106b2119ec1bc6ba0be',
  '513a1fb270dc462f21d779b4100f8e95b58ba883381a59cb88bdc5a7154785f1',
  '85afab8ec6c6a7f7b89388e5bea1240f1e29b537fd84a2986ffbfca8c4b94110',
  '82c85234d3d270415348e1dcf799694e6bacf86399aa5413f75b4289ed776b6a',
  '50be403d48a57b7520c88655057d528f612de46472c46b45bbc45dae982a92e2',
  '28612f4665f622a074af2faf76193ab406615d90d8b4dc8fca91b575ad3a30f8',
  '88024ee689622ba9e32c8a6e0003a22a64c9353dffcd0bebaea88ea53fc31ad3',
  '29b0f1d000d1d39096e13798dc2fe76f10ba58eae35007b149d12085992d8c1b',
  '2dc1d04fc26c805477c2299d30ecb95217ee3168957be8e7f295ffee066d84eb',
  '60d38a9ed39088f85936c9b84fae968e71eb4f65ac55b8f3540b7f1e5ccf3788',
];
const windowsArm64Vectors = [
  '9111190ecef08c1941b2cf4b3290aa142747bd0efef309e0bb4612625688e5e3',
  '992771ea71e5b544555afe9a97fc2373e5d8dd74bac4124c00597be0019e3efa',
  'e0ba10eb1fa529026f02a957932273a390d5c479a52e07953daedc035a4488f3',
  '88b5d73085558513c2721f10030ce77bcf8eb1e5f1dd1ddc82a67098de01240d',
  '9537a9fb2a92bbff24a5608ec9d70fb8019d4c244b150788f24ec9ee638fbea7',
  '0ee7fba63500ec293d523a0566e561fb449dbfd399cb01dfa1ccd2fc3b737254',
  '4444df4651449ed7b2a7563e97c39a4c141e58c29673f8bca4857bd8f0d3542c',
  '45237cb004be26b683466781bc2cabc2b72ef6257eb04824a8a45294b16f73e5',
  'b54ac2fffa7a268a7ccc8c65febb035ed9b2138f8f4d775a1e4c20c4768d82c0',
  'cd2930564e2d0368360b53bc099d7f9c70d648c3f8836f0de8e47c5044a065b1',
  '3abddc94e9e239b6c3489f8a794ec2a2b95501dd95e88e2482a214e03ba64655',
  '0d9feb098fd711a9c1f214405da3fdb5910e2abb731c90c37a376522e67b9ee4',
  '6956f34ab1c846def8efbafe4597ca468f0e3ec3fbbf827c833033ba5cb0914a',
  '948036a4b20942812fadd41a3f2531c05d4cc7337b2082ce3aa3d6f2f2d325bb',
  '1766b828cd39f12ee0b9e93dcdeba721f92cd0ce1036dca0ed85f4221e27e416',
  '545690b97f1e075ae96cc0ac48d2ec515bdd45e6441d70b58f8846c69390bc0b',
  'f95f18af203ace1b51898633537c011f81e73ef9303fed54399a57d7edd959db',
  'ee0a26d74caba7c6d0a749d145d223bf83952bcdb367388c4a9cd0ef273aeab4',
  'e2ca89586e99881619718e0d3f1adc82f894d22401c2365eca5ba60cc7325de2',
  '80135137decc43e85d8eab52ddf49864ac94c964b993e31a1aff931300e9fa9c',
];
// One saved list per platform and architecture. Linux x64 matches the Windows x64 list; Windows arm64 differs.
// An empty list is a placeholder: the test fails and prints the hashes this platform computed, to copy from a CI log.
const savedVectorsByPlatform: Record<string, string[]> = {
  'win32-x64': windowsX64Vectors,
  'linux-x64': windowsX64Vectors,
  'win32-arm64': windowsArm64Vectors,
  'darwin-arm64': [],
  'linux-arm64': [],
};
const platformKey = `${process.platform}-${process.arch}`;
const savedVectors: string[] | undefined = savedVectorsByPlatform[platformKey];
const sha256 = (file: string): string =>
  createHash('sha256')
    .update(readFileSync(join(modelDir, file)))
    .digest('hex');

beforeAll(async () => {
  embedder = await loadEmbedder(modelDir);
}, 60_000);

afterAll(async () => {
  await embedder?.close();
  await embedder?.close(); // safe to call twice
});

describe('model files', () => {
  it('have the pinned sha256 values', () => {
    expect(sha256('model_quantized.onnx')).toBe('f93ff225320628d2e88baf2a395cae791b0e3b27edf5c70bf7b312a4d3260c14');
    expect(sha256('tokenizer.json')).toBe('91f1def9b9391fdabe028cd3f3fcc4efd34e5d1f08c3bf2de513ebb5911a1854');
    expect(sha256('tokenizer_config.json')).toBe('9ca59277519f6e3692c8685e26b94d4afca2d5438deff66483db495e48735810');
  });
});

describe('embedder', () => {
  it('names the model', () => expect(embedder.model).toBe(EMBED_MODEL));

  it('returns a unit-length vector of 384 numbers', async () => {
    const v = await embedder.embed('The nightly export runs at two in the morning.', 'passage');
    expect(v).toBeInstanceOf(Float32Array);
    expect(v).toHaveLength(EMBED_DIM);
    expect(EMBED_DIM).toBe(384);
    expect(Math.abs(Math.sqrt(dot(v, v)) - 1)).toBeLessThan(1e-4);
  });

  it('gives the same vector for the same text twice', async () => {
    const a = await embedder.embed('retry the failed upload', 'query');
    const b = await embedder.embed('retry the failed upload', 'query');
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it('matches by meaning, not shared words', async () => {
    const q = await embedder.embed('how do we retry a job that failed', 'query');
    const related = await embedder.embed(
      'When a background task errors out it is attempted again up to three times with a growing wait.',
      'passage',
    );
    const unrelated = await embedder.embed(
      'The settings window lets the user pick a colour theme and a font size.',
      'passage',
    );
    expect(dot(q, related)).toBeGreaterThan(dot(q, unrelated));
  });

  it('applies the query prefix, so query and passage of one text differ', async () => {
    const q = await embedder.embed('how do we retry a job that failed', 'query');
    const p = await embedder.embed('how do we retry a job that failed', 'passage');
    expect(Array.from(q)).not.toEqual(Array.from(p));
  });

  it('embeds 20,000 characters of either kind, and a long query keeps its end, not its start', async () => {
    const filler = 'the scheduler hands work to a pool of workers. '.repeat(500);
    const long = filler.slice(0, 20_000);
    expect(long).toHaveLength(20_000);
    expect(await embedder.embed(long, 'passage')).toHaveLength(EMBED_DIM);
    expect(await embedder.embed(long, 'query')).toHaveLength(EMBED_DIM);

    const sameEndA = await embedder.embed(
      `alpha beta gamma opening words. ${filler}final question about billing`,
      'query',
    );
    const sameEndB = await embedder.embed(
      `totally different first sentence here. ${filler}final question about billing`,
      'query',
    );
    expect(Array.from(sameEndA)).toEqual(Array.from(sameEndB));
    const otherEnd = await embedder.embed(
      `alpha beta gamma opening words. ${filler}final question about holidays`,
      'query',
    );
    expect(Array.from(sameEndA)).not.toEqual(Array.from(otherEnd));
  }, 30_000);

  it('keeps the start of a long passage', async () => {
    const filler = 'the scheduler hands work to a pool of workers. '.repeat(500);
    const a = await embedder.embed(`opening about invoices. ${filler}`, 'passage');
    const b = await embedder.embed(`opening about holidays. ${filler}`, 'passage');
    expect(Array.from(a)).not.toEqual(Array.from(b));
  });

  it('drops the tail of a long passage', async () => {
    const filler = 'the scheduler hands work to a pool of workers. '.repeat(500);
    const a = await embedder.embed(`${filler}closing remark about invoices`, 'passage');
    const b = await embedder.embed(`${filler}closing remark about holidays`, 'passage');
    expect(Array.from(a)).toEqual(Array.from(b));
  }, 30_000);

  it('does not throw for empty text or a lone surrogate', async () => {
    expect(await embedder.embed('', 'query')).toHaveLength(EMBED_DIM);
    expect(await embedder.embed('', 'passage')).toHaveLength(EMBED_DIM);
    expect(await embedder.embed('a', 'passage')).toHaveLength(EMBED_DIM);
    expect(await embedder.embed('\ud800', 'passage')).toHaveLength(EMBED_DIM);
    expect(await embedder.embed('abc\udc00def', 'query')).toHaveLength(EMBED_DIM);
  });

  it('gives different vectors for different texts', async () => {
    const alpha = Array.from(await embedder.embed('alpha', 'passage'));
    const beta = Array.from(await embedder.embed('beta', 'passage'));
    expect(alpha).not.toEqual(beta);
  });

  // Twenty fixed passages. A second session must match the first byte for byte.
  const fixedPassages = [
    'The nightly export runs at two in the morning.',
    'retry the failed upload',
    'When a background task errors out it is attempted again up to three times with a growing wait.',
    'The settings window lets the user pick a colour theme and a font size.',
    'how do we retry a job that failed',
    'A queue worker writes one row and then acknowledges the message.',
    'The backup keeps seven daily copies and one monthly copy.',
    'Users sign in with a short code sent to their mailbox.',
    'The report groups invoices by the month they were issued.',
    'An empty folder is skipped and a warning is written to the log.',
    'The cache expires after fifteen minutes of no requests.',
    'A failed payment is recorded and the order stays unpaid.',
    'The editor stores a draft locally before it is sent.',
    'Search ranks a note by how close its vector is to the question.',
    'The installer copies the program files for the current user.',
    'A meeting can be paused and resumed without losing the transcript.',
    'The index rebuilds when the notes folder changes.',
    'Colours come from tokens so both themes stay in range.',
    'The clock on the bar shows the meeting length.',
    'A long passage keeps its opening sentence and drops the tail.',
  ];

  it('embeds the same text identically twenty times in one session', async () => {
    const long = `${'the scheduler hands work to a pool of workers. '.repeat(500)}closing remark about invoices`;
    const first = Array.from(await embedder.embed(long, 'passage'));
    for (let i = 0; i < 19; i++) {
      expect(Array.from(await embedder.embed(long, 'passage'))).toEqual(first);
    }
    const short = Array.from(await embedder.embed('retry the failed upload', 'query'));
    for (let i = 0; i < 19; i++) {
      expect(Array.from(await embedder.embed('retry the failed upload', 'query'))).toEqual(short);
    }
  }, 60_000);

  it('embeds the same text identically across sessions', async () => {
    const other = await loadEmbedder(modelDir);
    try {
      expect(fixedPassages).toHaveLength(20);
      for (const passage of fixedPassages) {
        expect(Array.from(await other.embed(passage, 'passage'))).toEqual(
          Array.from(await embedder.embed(passage, 'passage')),
        );
      }
      const long = 'a'.repeat(20_000);
      expect(Array.from(await other.embed(long, 'passage'))).toEqual(Array.from(await embedder.embed(long, 'passage')));
      expect(Array.from(await other.embed('', 'query'))).toEqual(Array.from(await embedder.embed('', 'query')));
      expect(Array.from(await other.embed('a', 'query'))).toEqual(Array.from(await embedder.embed('a', 'query')));
    } finally {
      await other.close();
    }
  }, 60_000);

  it('matches the saved v0.3.0 vectors for the twenty fixed passages', async () => {
    const hashes = [];
    for (const passage of fixedPassages) hashes.push(vectorSha(await embedder.embed(passage, 'passage')));
    if (!savedVectors || savedVectors.length === 0) {
      const lines = hashes.map((h) => `  '${h}',`).join('\n');
      expect.fail(
        `No saved vectors for ${platformKey}. Computed on this platform; save them as its list:\n[\n${lines}\n]`,
      );
    }
    expect(hashes).toEqual(savedVectors);
  }, 30_000);

  it('rejects when the model folder does not exist', async () => {
    await expect(loadEmbedder(join(modelDir, 'no-such-folder'))).rejects.toThrow();
  });
});

describe('a closed embedder', () => {
  it('rejects embed after close', async () => {
    const second = await loadEmbedder(modelDir);
    await second.close();
    await expect(second.embed('hello', 'query')).rejects.toThrow();
  }, 60_000);
});

describe('importing the module', () => {
  it('does not load onnxruntime-node until loadEmbedder is called', async () => {
    const { execFileSync } = await import('node:child_process');
    // A fresh Node process: import the module source through tsx and look at what got loaded.
    // (Checked by hand that the same probe sees 24 onnxruntime entries after loadEmbedder runs.)
    const code = [
      "import('./src/main/brain/embed/embedder.ts').then(() => {",
      '  const loaded = Object.keys(require.cache).filter((k) => /onnxruntime/i.test(k));',
      '  console.log(JSON.stringify({ loaded }));',
      '});',
    ].join('\n');
    const out = execFileSync(process.execPath, ['--import', 'tsx', '-e', code], { cwd: ROOT, encoding: 'utf8' });
    const result = JSON.parse(out.trim().split('\n').pop() ?? '{}') as { loaded: string[] };
    expect(result.loaded).toEqual([]);
  }, 60_000);

  it('names the model folder and the two special token ids', () => {
    expect(EMBED_MODEL_DIR).toBe('snowflake-arctic-embed-s');
    expect([CLS_ID, SEP_ID]).toEqual([101, 102]);
  });
});
