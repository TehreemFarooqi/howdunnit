import { describe, expect, it } from 'vitest';
import type { Store } from '../../../../../src/main/brain/index/store';
import { anchorsOf, namedFiles, paragraphsOf } from '../../../../../src/main/brain/understand/guide/anchors';
import { checkText } from '../../../../../src/main/brain/understand/guide/check';
import { projectIndex } from '../../../../../src/main/brain/understand/guide/citations';
import type { Fact } from '../../../../../src/main/brain/model/fact';
import { indexedStore } from '../../../../helpers/guide';
import { REGEX_BACKTRACK_CEILING_MS } from '../../../../helpers/regex-ceiling';

const files = {
  'src/parcel/sorter.py': 'def sort_parcels(belt):\n    return belt.speed\n\nPARCEL_LIMIT = 40\n',
  'src/parcel/shipper.py': 'def ship_parcel(box):\n    return box\n',
  'src/other/shipper.py': 'def other():\n    return 1\n',
};
const check = async (store: Store, text: string, facts: Fact[] = [], incomplete: Fact['kind'][] = []) =>
  checkText(text, await projectIndex(store, [text]), facts, new Set(incomplete));

describe('checking what the guide cites', () => {
  it('takes a path or a name that does not exist out of the brackets and keeps the sentence', async () => {
    const store = await indexedStore(files);
    try {
      expect(await check(store, 'Parcels are sorted (`sort_parcels`, `drop_parcels`, `src/parcel/sorter.py`).')).toBe(
        'Parcels are sorted (`sort_parcels`, `src/parcel/sorter.py`).',
      );
      expect(await check(store, 'Parcels are flown (read in the code, `drone.py`).')).toBe(
        'Parcels are flown (read in the code).',
      );
      expect(await check(store, 'Parcels are flown (`FlightPlan`, `src/air/plan.py`) daily.')).toBe(
        'Parcels are flown daily.',
      );
      // What is not in brackets stays, and so do words that are no citation.
      expect(await check(store, 'The `FlightPlan` idea (drones and vans) stays.')).toBe(
        'The `FlightPlan` idea (drones and vans) stays.',
      );
    } finally {
      store.close();
    }
  });

  it('leaves a pattern, an example or a part of a name as it is written', async () => {
    const store = await indexedStore(files);
    const line =
      'Set them (`SORT_*`, `SHIP_<BELT>_SPEED`, `_FAST_`, `belt.foo,dock.bar`, `run --lane 9`, {`parcel_{n}`}).';
    try {
      expect(await check(store, line)).toBe(line);
    } finally {
      store.close();
    }
  });

  it('pairs code marks as they stand, also around a name of one letter', async () => {
    const store = await indexedStore(files);
    const line = 'With `n` belts (`sort_parcels`, `ship_parcel`) it runs `x` (`ship_parcel`).';
    try {
      expect(await check(store, line)).toBe(line);
    } finally {
      store.close();
    }
  });

  it('keeps "checked across all files" only where a complete list of facts says it', async () => {
    const store = await indexedStore(files);
    const fact: Fact = {
      kind: 'unused',
      text: 'The constant PARCEL_LIMIT is declared here and nothing uses it.',
      rel: 'src/parcel/sorter.py',
      line: 4,
      what: 'constant',
      name: 'PARCEL_LIMIT',
    };
    const line = 'Nothing reads `PARCEL_LIMIT` (checked across all files).';
    try {
      expect(await check(store, line, [fact])).toBe(line);
      // A file a fact names backs the line as a name does.
      const sed: Fact = {
        ...fact,
        kind: 'no-effect',
        text: 'The command on shipper.py matches no line.',
        name: undefined,
      };
      const byFile = 'The version step leaves `shipper.py` alone (checked across all files).';
      expect(await check(store, byFile, [sed])).toBe(byFile);
      expect(await check(store, line, [fact], ['unused'])).toBe('Nothing reads `PARCEL_LIMIT` (read in the code).');
      expect(await check(store, line, [])).toBe('Nothing reads `PARCEL_LIMIT` (read in the code).');
      expect(await check(store, 'Nobody can fly parcels (checked across all files).', [fact])).toBe(
        'Nobody can fly parcels (read in the code).',
      );
    } finally {
      store.close();
    }
  });

  const job: Fact = {
    kind: 'job',
    text: 'The job build starts on push and runs npm test.',
    rel: 'src/parcel/sorter.py',
    line: 1,
    name: 'build',
  };
  const flag: Fact = { ...job, kind: 'flag', text: 'The flag --lanes sets how many lanes there are.', name: 'lanes' };
  const LABEL = '(checked across all files)';
  const CHANGED = '(read in the code)';

  it('keeps the label only where facts of one kind hold every name the line cites', async () => {
    const store = await indexedStore(files);
    try {
      const judged = async (line: string) => check(store, line, [job, flag]);
      expect(await judged(`The \`npm test\` job deploys nothing ${LABEL}.`)).toContain(LABEL);
      // Several names of one kind of fact, each in a fact of its own: a program checked every one of them.
      const other: Fact = { ...flag, text: 'The flag --belts sets how many belts there are.', name: 'belts' };
      const both = `Nothing else reads \`--lanes\` or \`--belts\` ${LABEL}.`;
      expect(await check(store, both, [job, flag, other])).toBe(both);
      // One of the two lists is not complete, so it backs nothing.
      expect(await check(store, both, [job, flag, other], ['flag'])).toContain(CHANGED);
      // Nothing to judge it by: no name, or no fact for one of them.
      expect(await judged(`Traffic is never encrypted (\`-k\`) ${LABEL}.`)).toContain(CHANGED);
      expect(await judged(`No answer is ever \`!=\` checked ${LABEL}.`)).toContain(CHANGED);
      expect(await judged(`The \`build\` job never takes \`-k\` ${LABEL}.`)).toContain(CHANGED);
      expect(await judged(`Parcels are never insured ${LABEL}.`)).toContain(CHANGED);
      // The names stand in facts of two different kinds.
      expect(await judged(`The \`build\` job never reads \`--lanes\` ${LABEL}.`)).toContain(CHANGED);
    } finally {
      store.close();
    }
  });

  it('judges every label of a line, in any case and outside brackets too', async () => {
    const store = await indexedStore(files);
    try {
      expect(await check(store, 'Parcels are never insured, checked across all files.')).toBe(
        'Parcels are never insured, read in the code.',
      );
      expect(await check(store, 'Parcels are never insured (Checked across all files).')).toBe(
        'Parcels are never insured (Read in the code).',
      );
      expect(await check(store, `It stores nothing (checked across all files; checked across all files).`)).toBe(
        'It stores nothing (read in the code; read in the code).',
      );
    } finally {
      store.close();
    }
  });

  it('does not damage a sentence when a citation goes, and leaves what it cannot judge', async () => {
    const store = await indexedStore(files);
    try {
      expect(await check(store, 'The limit is fixed (set in `gone.py`).')).toBe('The limit is fixed.');
      expect(await check(store, 'The limit is fixed (see `gone.py` line 4).')).toBe('The limit is fixed.');
      expect(await check(store, 'The limit (a note (`gone.py`)) stays.')).toBe('The limit (a note) stays.');
      // A number says something; the number of a line in a file that does not exist does not.
      expect(await check(store, 'It listens on a port (8080 in `gone.py`).')).toBe('It listens on a port (8080).');
      expect(await check(store, 'It waits (30 seconds, as set in `gone.py`).')).toBe('It waits (30 seconds).');
      expect(await check(store, 'Run it now (e.g. `.env`).')).toBe('Run it now.');
      const unjudged = 'See the notes (`README.md`, docs/setup.rst, `notes.txt`) and the runtime (Node.js, `Vue.js`).';
      expect(await check(store, unjudged)).toBe(unjudged);
    } finally {
      store.close();
    }
  });

  it('cleans a long run of marks in bounded time', async () => {
    const store = await indexedStore(files);
    try {
      for (const text of [`(\`gone.py\`, ${':'.repeat(190_000)}x)`, `(\`gone.py\` ${' :'.repeat(90_000)}x)`]) {
        const index = await projectIndex(store, [text]);
        const t0 = performance.now();
        checkText(text, index, [], new Set());
        expect(performance.now() - t0).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
      }
    } finally {
      store.close();
    }
  });

  it('judges many paths of one bracket without reading the bracket again for each', async () => {
    const store = await indexedStore(files);
    const text = `Built (${'gone.py '.repeat(100_000)}).`;
    try {
      const index = await projectIndex(store, [text]);
      const t0 = performance.now();
      expect(checkText(text, index, [], new Set())).toBe('Built.');
      expect(performance.now() - t0).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
    } finally {
      store.close();
    }
  });

  it('checks a reply full of brackets and citations in bounded time', async () => {
    const store = await indexedStore(files);
    const text = `${'('.repeat(200_000)}\n${'(`nothing_here`) '.repeat(10_000)}\n${'a'.repeat(200_000)}`;
    try {
      const t0 = performance.now();
      await check(store, text);
      expect(performance.now() - t0).toBeLessThan(3000);
    } finally {
      store.close();
    }
  });
});

describe('what a paragraph rests on', () => {
  it('joins no list to a line across a heading, so a page has the paragraphs of its chapters', () => {
    const chapters = ['Set in two places:', '- the one\n- the other'];
    const page = `## What can be set\n\n${chapters[0]}\n\n## Easily mixed up\n\n${chapters[1]}`;
    expect(paragraphsOf(page)).toEqual(chapters.flatMap((c) => paragraphsOf(c)));
  });

  it('takes a list with its first line as one paragraph and leaves headings out', () => {
    expect(paragraphsOf('## Chapter\nFirst.\n\nThe kinds are:\n\n- one\n- two\n\n### Sub\n\nLast.')).toEqual([
      'First.',
      'The kinds are:\n- one\n- two',
      'Last.',
    ]);
  });

  it('rests on every file of a name held up to three times, and of a folder with at most twelve', async () => {
    const numbered = (folder: string, n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`${folder}/f${i}.py`, `x${i} = ${i}\n`]));
    const store = await indexedStore({
      ...numbered('app/small', 12),
      ...numbered('app/large', 13),
      'a/conf.py': 'a = 1\n',
      'b/conf.py': 'b = 1\n',
      'c/conf.py': 'c = 1\n',
      ...Object.fromEntries(['a', 'b', 'c', 'd'].map((d) => [`${d}/main.py`, `${d} = 2\n`])),
    });
    const paras = ['See conf.py.', 'See main.py.', 'All of `app/small/` does it.', 'All of app/large does it.'];
    try {
      const idx = await projectIndex(store, paras);
      const [twice, four, small, large] = anchorsOf(paras, idx, []);
      expect(twice).toEqual(['a/conf.py', 'b/conf.py', 'c/conf.py']);
      expect(four).toEqual([]);
      expect(small).toHaveLength(12);
      expect(large).toEqual([]);
      // What is shown under an answer goes on naming single files.
      expect(namedFiles(paras[0], idx)).toEqual([]);
      expect(namedFiles(paras[2], idx)).toEqual([]);
    } finally {
      store.close();
    }
  });

  it('finds files by path, suffix, base name and declared name, else the fallback', async () => {
    const store = await indexedStore(files);
    const paras = [
      'See `src/parcel/sorter.py`.',
      'See `parcel/shipper.py`.',
      'See sorter.py and `shipper.py`.',
      'The `ship_parcel` step.',
      'Nothing named.',
    ];
    try {
      const idx = await projectIndex(store, paras);
      expect(anchorsOf(paras, idx, ['src/other/shipper.py'])).toEqual([
        ['src/parcel/sorter.py'],
        ['src/parcel/shipper.py'],
        ['src/other/shipper.py', 'src/parcel/shipper.py', 'src/parcel/sorter.py'],
        ['src/parcel/shipper.py'],
        ['src/other/shipper.py'],
      ]);
    } finally {
      store.close();
    }
  });
});
