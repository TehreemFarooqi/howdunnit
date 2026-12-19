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
const macArm64Vectors = [
  '0da5aa34629a57894c1341b9450424dcb71bf353372f07a6c43cfa6356518d33',
  'b61feb2120e3b6d60c7b69853e1f080a8f57a9c7b62ac6e5e8d52b38d97d5783',
  '2a8c9c5f380ea9bd11dfba2d3a43caa1aac3dbbcc4e37e20d7940fbfeea8a2cb',
  '8081feec445f6aec934779b7f7b75c27d78336436f2f1217576d7ed341835372',
  '31741702e2af397c3f122b92361d5ebc7fa5a51866be822518c488c5bfd5d628',
  '02196510cecf7e22542251e23f4e0dc59012264959cd0a039f2763a4f77f7165',
  '0d6e8bbc8c3cd9862931ce7c786300337deaf296fd88f014ea1fb397a048c0c2',
  '8b25835187ee3ffdacb72943a1fb95219c8de258f2316e440cbe7a9a60d471ba',
  '501fb65f7722fc7b893c11e9720995612521c45ed13d285c96c9e422a2e4a340',
  '7d89b5d0e294640e621ecd1cc20da835995300032054b8d6f43491c5224e07dc',
  '2433293eb16702ac7282c04e5383a6fa4cfa41f305ab66ec7ff50c9696070898',
  '6b68f3c0ada8986c453618f87a03a4ad5f109d81919b1156d4ec2993e5dc6fd2',
  'a8aa62558e78036667da7788d155d033245f25bd0cbe5b3eefc2d3282fbff41f',
  'd57ad4f26108431a6740ab96ac3f6e86f0eefe819cba7fe3dd988925097a0e22',
  '06c4627053c20d73a44243f6c35798853a5dc8437b9e8212a16cd53fa308c959',
  '39c200951e0ba8580050dffb3119066471b7cac4547726b6a69aecccb08561c6',
  'fff722d3be33e2f462dd9911725439b7dcc1ee29d5c3baa21c17e1324af5eef3',
  'e9ac1a1944471efacbb941e8af3f9e2fc16aecdb50cfb56bfca7c58589615f16',
  'a4d7bc3e0a494933de36f5fac46e60cc0de72d4baf8c08d2c05449a283268abc',
  'd47f765b560ea70173236776e93e24d7f7a748b19bfa0400d3614e31b1797818',
];
const linuxArm64Vectors = [
  '555d96a17feb099bb5751b95abbfba0ec4f3a510f261e3e3592e633506e9f7c1',
  '3e1fd966997bfee0a964e5ad9e99ae816fbe0ed37bfbcda699e1019b2caf7691',
  '4ceb303bf173a4bd5520cd6106b19102783ea527d19da03d76f8a811b3045c75',
  '82188abc2c452c4050e67194736169356331799e2e20b95ce5a2b1550f59db94',
  '7d39cabbd5f1ffc1fa056d50434f00cbe274062690daf7b1a3ad12a7679512b2',
  '0fadd100f2debd760a12ba04e0b5dc90fa2391e165d2f8cd54aa7a7bfd8fcf0e',
  'ebb670170795216ada70bdad51095be4f67a808a6cb8c45ed98d666dd8aa034e',
  '026956068399479eaa02592be2363363964a457eed8bf63cec81ac6f37d1b642',
  '1c1c85700d326068a0b9254d9aac50d28111a83c86c54cf793eacc271178418e',
  '14808b516fdabbce6c8a61e96eec96df0465b03ae841df9a20277751d169e406',
  'c81b35266c4a758d1f6f78a1f4168e7eb095dd5695e3630a3c31ac448c22a002',
  '5f3ff85e0d5e3a3ba7d139b7c3c6ce0d31da71812a3c6ae2a7843082d35b3fc9',
  'eade55d7abc8e8a5f282559e7a2da5e3de2a99479a78082b05eb6db52bff2d2c',
  '1920cd61a86d384c9de92dbc812c05c8784ad00014a04b778b7689f03113493a',
  'c59f5a79fe1940055186c84ee9a0b5b556c771614765c3e95959b92c744d381e',
  'a06bb2fc3f66f6bc4412605cdce9113a8fc999a4c649517ec1d343e838c325e9',
  '6e945e658bd392eeedc069901f0aff0f5c7f74f2ed2399b1a631d71e8b3d196c',
  'e3b5bbc0f4bb1dd84da3da4efb686b3f5c0224fe2c8d21863456f65f8a2fc485',
  '74c67677366e94414b7d455452989bc50ce61827ada1ac2ef49907e0555c38e3',
  'f8c02dcafe6b807f8cfdbfa48d8374d7d41593eb81d4b0936ff45536bbb344a0',
];
// One saved list per platform and architecture. Linux x64 matches the Windows x64 list; the three arm64 lists all differ.
// A platform missing from this map fails the test, which prints the hashes it computed, to copy from a CI log.
const savedVectorsByPlatform: Record<string, string[]> = {
  'win32-x64': windowsX64Vectors,
  'linux-x64': windowsX64Vectors,
  'win32-arm64': windowsArm64Vectors,
  'darwin-arm64': macArm64Vectors,
  'linux-arm64': linuxArm64Vectors,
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
